import type {
  AINotes,
  ApiKeysOverride,
  AppConfigStatus,
  AttachmentItem,
  DocumentItem,
  SessionConfig,
} from '../../shared/types';

const KEYS_STORAGE_KEY = 'parakeet_copilot_api_keys_v1';

export function loadStoredKeys(): ApiKeysOverride {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ApiKeysOverride) : {};
  } catch {
    return {};
  }
}

export function saveStoredKeys(keys: ApiKeysOverride): void {
  localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(keys));
}

function authHeaders(): Record<string, string> {
  const keys = loadStoredKeys();
  const headers: Record<string, string> = {};
  if (keys.xaiApiKey?.trim()) headers['x-xai-api-key'] = keys.xaiApiKey.trim();
  if (keys.groqApiKey?.trim()) headers['x-groq-api-key'] = keys.groqApiKey.trim();
  return headers;
}

export async function fetchConfigStatus(): Promise<AppConfigStatus> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error('Failed to load server config');
  return (await res.json()) as AppConfigStatus;
}

export async function fetchAvailableModels(): Promise<{
  models: string[];
  source: string;
  error?: string;
}> {
  const res = await fetch('/api/models', { headers: authHeaders() });
  return (await res.json()) as {
    models: string[];
    source: string;
    error?: string;
  };
}

export async function fetchSessions(): Promise<SessionConfig[]> {
  const res = await fetch('/api/sessions');
  const data = (await res.json()) as { sessions: SessionConfig[] };
  return data.sessions ?? [];
}

export async function upsertSession(session: SessionConfig): Promise<SessionConfig> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(session),
  });
  if (!res.ok) throw new Error('Failed to save session');
  const data = (await res.json()) as { session: SessionConfig };
  return data.session;
}

export async function removeSession(id: string): Promise<void> {
  await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchDocuments(): Promise<DocumentItem[]> {
  const res = await fetch('/api/documents');
  const data = (await res.json()) as { documents: DocumentItem[] };
  return data.documents ?? [];
}

export async function upsertDocument(doc: DocumentItem): Promise<DocumentItem> {
  const res = await fetch('/api/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  if (!res.ok) throw new Error('Failed to save document');
  const data = (await res.json()) as { document: DocumentItem };
  return data.document;
}

export async function removeDocument(id: string): Promise<void> {
  await fetch(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function parseUploadedFile(file: File): Promise<{
  name: string;
  kind: 'pdf' | 'text';
  mimeType: string;
  extractedText: string;
  sizeBytes: number;
}> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/parse-file', { method: 'POST', body: form });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Failed to parse file');
  }
  return (await res.json()) as {
    name: string;
    kind: 'pdf' | 'text';
    mimeType: string;
    extractedText: string;
    sizeBytes: number;
  };
}

export async function transcribeAudioBlob(params: {
  blob: Blob;
  language: string;
  sessionId: string;
}): Promise<string> {
  const form = new FormData();
  form.append('audio', params.blob, 'segment.wav');
  form.append('language', params.language);
  form.append('sessionId', params.sessionId);

  const res = await fetch('/api/transcribe', {
    method: 'POST',
    headers: authHeaders(),
    body: form,
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Transcription failed (${res.status})`);
  }

  const data = (await res.json()) as { text?: string };
  return data.text ?? '';
}

export async function streamGrokAnswer(params: {
  session: SessionConfig;
  question: string;
  recentTranscript: string;
  attachments: AttachmentItem[];
  signal?: AbortSignal;
  onMeta?: (meta: { model: string; retrievedDocTitles: string[] }) => void;
  onToken: (token: string) => void;
}): Promise<{ text: string; model: string }> {
  const res = await fetch('/api/answer', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify({
      session: params.session,
      question: params.question,
      recentTranscript: params.recentTranscript,
      attachments: params.attachments,
    }),
    signal: params.signal,
  });

  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Failed to generate answer (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';
  let finalText = '';
  let finalModel = params.session.model;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentEvent = 'message';
        continue;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        continue;
      }
      if (line.startsWith('data:')) {
        const payload = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
        if (currentEvent === 'meta') {
          const meta = payload as { model: string; retrievedDocTitles: string[] };
          finalModel = meta.model;
          params.onMeta?.(meta);
        } else if (currentEvent === 'token') {
          const token = String(payload.token ?? '');
          finalText += token;
          params.onToken(token);
        } else if (currentEvent === 'done') {
          finalText = String(payload.text ?? finalText);
          finalModel = String(payload.model ?? finalModel);
        } else if (currentEvent === 'error') {
          throw new Error(String(payload.message ?? 'Unknown streaming error'));
        }
      }
    }
  }

  return { text: finalText, model: finalModel };
}

export async function requestPostCallNotes(
  session: SessionConfig
): Promise<{ aiNotes: AINotes; session: SessionConfig }> {
  const res = await fetch('/api/notes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify({ session }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Failed to generate AI notes');
  }

  return (await res.json()) as { aiNotes: AINotes; session: SessionConfig };
}
