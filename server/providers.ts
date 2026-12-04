import type { AttachmentItem, SessionConfig } from '../shared/types.js';
import { buildSystemPrompt, type RetrievedChunk } from './prompts.js';

export const XAI_BASE_URL = 'https://api.x.ai/v1';
export const GROQ_TRANSCRIBE_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

export const DEFAULT_TEXT_MODEL = 'grok-3-mini';
export const DEFAULT_VISION_MODEL = 'grok-2-vision-1212';
export const DEFAULT_WHISPER_MODEL = 'whisper-large-v3-turbo';

export const CURATED_XAI_MODELS = [
  'grok-3-mini',
  'grok-3',
  'grok-3-fast',
  'grok-4',
  'grok-2-vision-1212',
];

export function resolveXaiKey(headerKey?: string): string {
  return (headerKey?.trim() || process.env.XAI_API_KEY?.trim() || '');
}

export function resolveGroqKey(headerKey?: string): string {
  return (headerKey?.trim() || process.env.GROQ_API_KEY?.trim() || '');
}

export function pickModelForRequest(
  session: SessionConfig,
  hasImages: boolean
): string {
  const chosen = (session.model || DEFAULT_TEXT_MODEL).trim();
  if (!hasImages) return chosen;

  const lower = chosen.toLowerCase();
  if (lower.includes('vision') || lower.startsWith('grok-4')) {
    return chosen;
  }
  return (session.visionModel || DEFAULT_VISION_MODEL).trim();
}

export async function fetchXaiModels(apiKey: string): Promise<string[]> {
  if (!apiKey) return CURATED_XAI_MODELS;

  const res = await fetch(`${XAI_BASE_URL}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`xAI models check failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { data?: Array<{ id: string }> };
  const ids = (data.data ?? [])
    .map((m) => m.id)
    .filter((id) => !id.toLowerCase().includes('image'));
  return ids.length ? ids : CURATED_XAI_MODELS;
}

export async function transcribeWithGroqWhisper(params: {
  apiKey: string;
  audioBuffer: Buffer;
  filename: string;
  mimeType: string;
  language?: string;
  promptHint?: string;
  model?: string;
}): Promise<{ text: string }> {
  const {
    apiKey,
    audioBuffer,
    filename,
    mimeType,
    language,
    promptHint,
    model = DEFAULT_WHISPER_MODEL,
  } = params;

  const form = new FormData();
  const blob = new Blob([new Uint8Array(audioBuffer)], {
    type: mimeType || 'audio/wav',
  });
  form.append('file', blob, filename || 'audio.wav');
  form.append('model', model);
  form.append('response_format', 'json');
  form.append('temperature', '0');

  if (language && language !== 'auto') {
    form.append('language', language);
  }
  if (promptHint?.trim()) {
    form.append('prompt', promptHint.slice(0, 600));
  }

  const res = await fetch(GROQ_TRANSCRIBE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq Whisper error (${res.status}): ${errText}`);
  }

  const json = (await res.json()) as { text?: string };
  return { text: (json.text ?? '').trim() };
}

type OpenAIMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

export interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant';
  content: OpenAIMessageContent;
}

export function buildGrokMessages(params: {
  session: SessionConfig;
  question: string;
  recentTranscript: string;
  retrievedChunks: RetrievedChunk[];
  attachments: AttachmentItem[];
}): { messages: ChatMessagePayload[]; model: string } {
  const { session, question, recentTranscript, retrievedChunks, attachments } = params;

  const imageAttachments = attachments.filter(
    (a) => a.kind === 'image' && a.dataUrl
  );
  const textAttachments = attachments.filter(
    (a) => (a.kind === 'text' || a.kind === 'pdf') && a.extractedText
  );

  const model = pickModelForRequest(session, imageAttachments.length > 0);
  const systemPrompt = buildSystemPrompt(session, retrievedChunks);

  const recentHistory = session.answers.slice(-3).flatMap((ans) => [
    { role: 'user' as const, content: ans.question },
    { role: 'assistant' as const, content: ans.response },
  ]);

  const contextParts: string[] = [];
  if (recentTranscript.trim()) {
    contextParts.push(
      `RECENT LIVE TRANSCRIPT CONTEXT:\n${recentTranscript.slice(-3500)}`
    );
  }
  if (textAttachments.length) {
    const attachedText = textAttachments
      .map((f) => `[Attached ${f.kind.toUpperCase()}: ${f.name}]\n${f.extractedText}`)
      .join('\n\n')
      .slice(0, 12000);
    contextParts.push(`ATTACHED FILES:\n${attachedText}`);
  }
  contextParts.push(`QUESTION / PROMPT TO ANSWER NOW:\n${question}`);

  const combinedText = contextParts.join('\n\n');

  const userContent: OpenAIMessageContent = imageAttachments.length
    ? [
        { type: 'text', text: combinedText },
        ...imageAttachments.slice(0, 8).map((img) => ({
          type: 'image_url' as const,
          image_url: { url: img.dataUrl! },
        })),
      ]
    : combinedText;

  return {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      ...recentHistory,
      { role: 'user', content: userContent },
    ],
  };
}

export async function streamGrokCompletion(params: {
  apiKey: string;
  model: string;
  messages: ChatMessagePayload[];
  onToken: (token: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const { apiKey, model, messages, onToken, signal } = params;

  const res = await fetch(`${XAI_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      temperature: 0.4,
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`xAI Grok error (${res.status}): ${errText}`);
  }

  if (!res.body) {
    throw new Error('xAI Grok returned an empty stream body.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;

      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullText += delta;
          onToken(delta);
        }
      } catch {
        // Ignore partial/keepalive SSE frames
      }
    }
  }

  return fullText;
}

export async function generatePostCallNotes(params: {
  apiKey: string;
  session: SessionConfig;
}): Promise<{
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  decisions: string[];
}> {
  const { apiKey, session } = params;
  const model = (session.model || DEFAULT_TEXT_MODEL).trim();

  const transcriptText = session.transcript
    .map((t) => `[${t.speaker.toUpperCase()}] ${t.text}`)
    .join('\n')
    .slice(-16000);

  const answersText = session.answers
    .map((a) => `Q: ${a.question}\nA: ${a.response}`)
    .join('\n---\n')
    .slice(-10000);

  const res = await fetch(`${XAI_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Summarize the call session into structured JSON with keys: "summary" (string), "keyPoints" (string[]), "actionItems" (string[]), "decisions" (string[]). Keep each item crisp and accurate to the transcript.',
        },
        {
          role: 'user',
          content: `Session Title: ${session.title}\nCompany: ${session.company}\nRole: ${session.role}\n\nTRANSCRIPT:\n${transcriptText || '(none)'}\n\nAI SUGGESTED ANSWERS:\n${answersText || '(none)'}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`xAI Notes error (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? '{}';
  const parsed = JSON.parse(content) as Partial<{
    summary: string;
    keyPoints: string[];
    actionItems: string[];
    decisions: string[];
  }>;

  return {
    summary: parsed.summary || 'Session completed.',
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
    actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : [],
    decisions: Array.isArray(parsed.decisions) ? parsed.decisions : [],
  };
}
