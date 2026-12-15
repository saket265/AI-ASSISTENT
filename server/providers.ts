import dotenv from 'dotenv';
import type { AttachmentItem, SessionConfig } from '../shared/types.js';
import { buildSystemPrompt, type RetrievedChunk } from './prompts.js';

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_TRANSCRIBE_URL = `${GROQ_BASE_URL}/audio/transcriptions`;
export const XAI_BASE_URL = 'https://api.x.ai/v1';

export const DEFAULT_TEXT_MODEL = 'llama-3.3-70b-versatile';
export const DEFAULT_VISION_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
export const DEFAULT_WHISPER_MODEL = 'whisper-large-v3-turbo';

export const CURATED_GROQ_MODELS = [
  'llama-3.3-70b-versatile',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'llama-3.1-8b-instant',
];

export function resolveGroqKey(headerKey?: string): string {
  if (!headerKey?.trim() && !process.env.GROQ_API_KEY?.trim()) {
    dotenv.config({ override: true });
  }
  return headerKey?.trim() || process.env.GROQ_API_KEY?.trim() || '';
}

export function resolveXaiKey(headerKey?: string): string {
  if (!headerKey?.trim() && !process.env.XAI_API_KEY?.trim()) {
    dotenv.config({ override: true });
  }
  return headerKey?.trim() || process.env.XAI_API_KEY?.trim() || '';
}

function isVisionCapableModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes('llama-4') ||
    lower.includes('vision') ||
    lower.startsWith('grok-4')
  );
}

export function pickModelForRequest(
  session: SessionConfig,
  hasImages: boolean,
  hasXaiKey = false
): string {
  let chosen = (session.model || DEFAULT_TEXT_MODEL).trim();

  // If a saved session still references a grok-* model without an xAI key, use Groq default
  if (chosen.toLowerCase().startsWith('grok-') && !hasXaiKey) {
    chosen = DEFAULT_TEXT_MODEL;
  }

  if (!hasImages) return chosen;
  if (isVisionCapableModel(chosen)) return chosen;

  let visionModel = (session.visionModel || DEFAULT_VISION_MODEL).trim();
  if (visionModel.toLowerCase().startsWith('grok-') && !hasXaiKey) {
    visionModel = DEFAULT_VISION_MODEL;
  }
  return visionModel;
}

export function resolveChatTarget(params: {
  model: string;
  groqKey: string;
  xaiKey?: string;
}): { baseUrl: string; apiKey: string; providerLabel: string } {
  const { model, groqKey, xaiKey = '' } = params;
  if (model.toLowerCase().startsWith('grok-') && xaiKey) {
    return { baseUrl: XAI_BASE_URL, apiKey: xaiKey, providerLabel: 'xAI Grok' };
  }
  if (!groqKey) {
    throw new Error(
      'Missing Groq API key (gsk_...). Add GROQ_API_KEY in .env or enter it in API Keys & Models.'
    );
  }
  return { baseUrl: GROQ_BASE_URL, apiKey: groqKey, providerLabel: 'Groq' };
}

export async function fetchAvailableProviderModels(params: {
  groqKey: string;
  xaiKey?: string;
}): Promise<{ models: string[]; source: 'live' | 'curated' }> {
  const { groqKey, xaiKey = '' } = params;
  if (!groqKey && !xaiKey) {
    return { models: CURATED_GROQ_MODELS, source: 'curated' };
  }

  const collected: string[] = [];

  if (groqKey) {
    const res = await fetch(`${GROQ_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${groqKey}` },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Groq models check failed (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const chatIds = (data.data ?? [])
      .map((m) => m.id)
      .filter((id) => {
        const lower = id.toLowerCase();
        return (
          !lower.includes('whisper') &&
          !lower.includes('guard') &&
          !lower.includes('tts') &&
          !lower.includes('orpheus')
        );
      });
    collected.push(...chatIds);
  }

  if (xaiKey) {
    const res = await fetch(`${XAI_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${xaiKey}` },
    });
    if (res.ok) {
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const xaiIds = (data.data ?? [])
        .map((m) => m.id)
        .filter((id) => !id.toLowerCase().includes('image'));
      collected.push(...xaiIds);
    }
  }

  const unique = Array.from(new Set(collected));
  return unique.length
    ? { models: unique, source: 'live' }
    : { models: CURATED_GROQ_MODELS, source: 'curated' };
}

const WHISPER_HALLUCINATION_PHRASE =
  '(?:thank\\s*y?o?u(?:\\s+(?:very\\s+much|so\\s+much|for\\s+watching|all|everyone))?|thanks(?:\\s+(?:a\\s+lot|for\\s+watching|so\\s+much))?|you\'?re\\s+welcome|i\\s+love\\s+you|love\\s+you|bye(?:\\s+bye)?|see\\s+you|subtitles\\s+by\\b[^.!?]*|transcribed\\s+by\\b[^.!?]*|amara\\.org[^.!?]*|okay|yeah|yes|no|you|and|so|the|um+|uh+|hmm+)';

const WHISPER_HALLUCINATION_REGEX = new RegExp(
  `^(?:${WHISPER_HALLUCINATION_PHRASE}[\\s.,!?]*)+$`,
  'i'
);

export interface WhisperVerboseSegment {
  text?: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  compression_ratio?: number;
}

export function filterWhisperResponse(payload: {
  text?: string;
  segments?: WhisperVerboseSegment[];
}): string {
  let candidate = '';

  if (Array.isArray(payload.segments) && payload.segments.length > 0) {
    const kept = payload.segments
      .filter((seg) => {
        const noSpeech = seg.no_speech_prob ?? 0;
        const avgLogProb = seg.avg_logprob ?? 0;
        const compression = seg.compression_ratio ?? 1;
        const segText = (seg.text ?? '').trim();
        if (!segText || WHISPER_HALLUCINATION_REGEX.test(segText)) return false;
        return noSpeech <= 0.45 && avgLogProb >= -0.85 && compression <= 2.2;
      })
      .map((seg) => (seg.text ?? '').trim())
      .filter(Boolean);
    candidate = kept.join(' ').trim();
  } else {
    candidate = (payload.text ?? '').trim();
  }

  if (!candidate || candidate.length < 3) return '';
  if (WHISPER_HALLUCINATION_REGEX.test(candidate)) return '';
  return candidate;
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
  form.append('response_format', 'verbose_json');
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

  const json = (await res.json()) as {
    text?: string;
    segments?: WhisperVerboseSegment[];
  };
  return { text: filterWhisperResponse(json) };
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

export function buildChatMessages(params: {
  session: SessionConfig;
  question: string;
  recentTranscript: string;
  retrievedChunks: RetrievedChunk[];
  attachments: AttachmentItem[];
  hasXaiKey?: boolean;
}): { messages: ChatMessagePayload[]; model: string } {
  const {
    session,
    question,
    recentTranscript,
    retrievedChunks,
    attachments,
    hasXaiKey = false,
  } = params;

  const imageAttachments = attachments.filter(
    (a) => a.kind === 'image' && a.dataUrl
  );
  const textAttachments = attachments.filter(
    (a) => (a.kind === 'text' || a.kind === 'pdf') && a.extractedText
  );

  const model = pickModelForRequest(session, imageAttachments.length > 0, hasXaiKey);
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
        ...imageAttachments.slice(0, 5).map((img) => ({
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

export async function streamChatCompletion(params: {
  baseUrl: string;
  apiKey: string;
  providerLabel: string;
  model: string;
  messages: ChatMessagePayload[];
  onToken: (token: string) => void;
  signal?: AbortSignal;
}): Promise<string> {
  const { baseUrl, apiKey, providerLabel, model, messages, onToken, signal } = params;

  const res = await fetch(`${baseUrl}/chat/completions`, {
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
    throw new Error(`${providerLabel} error (${res.status}): ${errText}`);
  }

  if (!res.body) {
    throw new Error(`${providerLabel} returned an empty stream body.`);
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
  groqKey: string;
  xaiKey?: string;
  session: SessionConfig;
}): Promise<{
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  decisions: string[];
}> {
  const { groqKey, xaiKey = '', session } = params;
  const model = pickModelForRequest(session, false, Boolean(xaiKey));
  const target = resolveChatTarget({ model, groqKey, xaiKey });

  const transcriptText = session.transcript
    .map((t) => `[${t.speaker.toUpperCase()}] ${t.text}`)
    .join('\n')
    .slice(-16000);

  const answersText = session.answers
    .map((a) => `Q: ${a.question}\nA: ${a.response}`)
    .join('\n---\n')
    .slice(-10000);

  const res = await fetch(`${target.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.apiKey}`,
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
    throw new Error(`${target.providerLabel} Notes error (${res.status}): ${errText}`);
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
