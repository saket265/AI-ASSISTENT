import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import { extractText as extractPdfText } from 'unpdf';
import type {
  AppConfigStatus,
  AttachmentItem,
  DocumentItem,
  SessionConfig,
} from '../shared/types.js';
import {
  deleteDocument,
  deleteSession,
  getSession,
  listDocuments,
  listSessions,
  saveDocument,
  saveSession,
} from './store.js';
import {
  extractCustomVocabulary,
  formatStructuredDbText,
  retrieveRelevantDocs,
} from './prompts.js';
import {
  buildChatMessages,
  CURATED_GROQ_MODELS,
  DEFAULT_TEXT_MODEL,
  DEFAULT_VISION_MODEL,
  DEFAULT_WHISPER_MODEL,
  fetchAvailableProviderModels,
  generatePostCallNotes,
  resolveChatTarget,
  resolveGroqKey,
  resolveXaiKey,
  streamChatCompletion,
  transcribeWithGroqWhisper,
} from './providers.js';

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 22 * 1024 * 1024 },
});

app.use(cors());
app.use(express.json({ limit: '15mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

app.get('/api/config', (_req, res) => {
  const status: AppConfigStatus = {
    hasServerGroqKey: Boolean(process.env.GROQ_API_KEY?.trim()),
    hasServerXaiKey: Boolean(process.env.XAI_API_KEY?.trim()),
    defaultTextModel: DEFAULT_TEXT_MODEL,
    defaultVisionModel: DEFAULT_VISION_MODEL,
    defaultWhisperModel: DEFAULT_WHISPER_MODEL,
  };
  res.json(status);
});

app.get('/api/models', async (req, res) => {
  const groqKey = resolveGroqKey(req.header('x-groq-api-key'));
  const xaiKey = resolveXaiKey(req.header('x-xai-api-key'));
  try {
    const result = await fetchAvailableProviderModels({ groqKey, xaiKey });
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: (err as Error).message,
      models: CURATED_GROQ_MODELS,
      source: 'curated',
    });
  }
});

// --- Sessions CRUD ---
app.get('/api/sessions', async (_req, res) => {
  const sessions = await listSessions();
  res.json({ sessions });
});

app.get('/api/sessions/:id', async (req, res) => {
  const session = await getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  res.json({ session });
});

app.post('/api/sessions', async (req, res) => {
  const body = req.body as SessionConfig;
  if (!body?.id) {
    res.status(400).json({ error: 'Session id is required' });
    return;
  }
  const saved = await saveSession(body);
  res.json({ session: saved });
});

app.delete('/api/sessions/:id', async (req, res) => {
  const deleted = await deleteSession(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  res.json({ ok: true });
});

// --- Documents Library CRUD ---
app.get('/api/documents', async (_req, res) => {
  const documents = await listDocuments();
  res.json({ documents });
});

app.post('/api/documents', async (req, res) => {
  const doc = req.body as DocumentItem;
  if (!doc?.id || !doc?.title) {
    res.status(400).json({ error: 'Document id and title are required' });
    return;
  }
  const saved = await saveDocument(doc);
  res.json({ document: saved });
});

app.delete('/api/documents/:id', async (req, res) => {
  const deleted = await deleteDocument(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Document not found' });
    return;
  }
  res.json({ ok: true });
});

// --- Parse uploaded file (PDF, text, code) ---
app.post('/api/parse-file', upload.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }

    const ext = path.extname(file.originalname).toLowerCase();
    const isPdf = file.mimetype === 'application/pdf' || ext === '.pdf';

    if (isPdf) {
      const result = await extractPdfText(new Uint8Array(file.buffer), {
        mergePages: true,
      });
      const text = Array.isArray(result.text)
        ? result.text.join('\n\n')
        : String(result.text ?? '');
      res.json({
        name: file.originalname,
        kind: 'pdf',
        mimeType: file.mimetype,
        extractedText: text.trim().slice(0, 250000),
        totalPages: result.totalPages ?? 1,
        sizeBytes: file.size,
      });
      return;
    }

    const rawText = file.buffer.toString('utf-8').slice(0, 250000);
    const formatted = formatStructuredDbText(rawText, file.originalname);
    res.json({
      name: file.originalname,
      kind: 'text',
      mimeType: file.mimetype || 'text/plain',
      extractedText: formatted.slice(0, 250000),
      sizeBytes: file.size,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- Groq Whisper Live Transcription ---
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  const groqKey = resolveGroqKey(req.header('x-groq-api-key'));
  if (!groqKey) {
    res.status(400).json({
      error:
        'Missing Groq API key (gsk_...). Add GROQ_API_KEY in .env or enter it in API Keys & Models.',
    });
    return;
  }

  const file = req.file;
  if (!file || file.size < 400) {
    res.json({ text: '' });
    return;
  }

  try {
    const language = typeof req.body.language === 'string' ? req.body.language : 'en';
    const sessionId = typeof req.body.sessionId === 'string' ? req.body.sessionId : '';
    const customHint = typeof req.body.promptHint === 'string' ? req.body.promptHint : '';

    let vocabHint = customHint;
    if (!vocabHint && sessionId) {
      const session = await getSession(sessionId);
      vocabHint = extractCustomVocabulary(session);
    }

    const result = await transcribeWithGroqWhisper({
      apiKey: groqKey,
      audioBuffer: file.buffer,
      filename: file.originalname || 'chunk.wav',
      mimeType: file.mimetype || 'audio/wav',
      language,
      promptHint: vocabHint,
    });

    res.json(result);
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// --- Streaming Live Answer (Groq primary, optional xAI fallback) ---
app.post('/api/answer', async (req, res) => {
  const groqKey = resolveGroqKey(req.header('x-groq-api-key'));
  const xaiKey = resolveXaiKey(req.header('x-xai-api-key'));

  const {
    session,
    question,
    recentTranscript = '',
    attachments = [],
  } = req.body as {
    session: SessionConfig;
    question: string;
    recentTranscript?: string;
    attachments?: AttachmentItem[];
  };

  if (!session || !question?.trim()) {
    res.status(400).json({ error: 'session and question are required' });
    return;
  }

  const allDocs = await listDocuments();
  const useAll =
    session.useAllDocuments === true ||
    (session.useAllDocuments !== false && session.documentIds.length === 0);
  const attachedDocs = useAll
    ? allDocs
    : allDocs.filter((d) => session.documentIds.includes(d.id));
  const retrievedChunks = retrieveRelevantDocs(
    `${question}\n${recentTranscript.slice(-400)}`,
    attachedDocs,
    5
  );

  const { messages, model } = buildChatMessages({
    session,
    question: question.trim(),
    recentTranscript,
    retrievedChunks,
    attachments,
    hasXaiKey: Boolean(xaiKey),
  });

  let target: { baseUrl: string; apiKey: string; providerLabel: string };
  try {
    target = resolveChatTarget({ model, groqKey, xaiKey });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const abortController = new AbortController();
  req.on('close', () => abortController.abort());

  try {
    sendEvent('meta', {
      model,
      retrievedDocTitles: Array.from(
        new Set(retrievedChunks.map((c) => c.docTitle))
      ),
    });

    const fullText = await streamChatCompletion({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      providerLabel: target.providerLabel,
      model,
      messages,
      onToken: (token) => sendEvent('token', { token }),
      signal: abortController.signal,
    });

    sendEvent('done', { text: fullText, model });
    res.end();
  } catch (err) {
    if (!abortController.signal.aborted) {
      sendEvent('error', { message: (err as Error).message });
      res.end();
    }
  }
});

// --- Post-Call AI Notes ---
app.post('/api/notes', async (req, res) => {
  const groqKey = resolveGroqKey(req.header('x-groq-api-key'));
  const xaiKey = resolveXaiKey(req.header('x-xai-api-key'));

  const { session } = req.body as { session: SessionConfig };
  if (!session) {
    res.status(400).json({ error: 'session is required' });
    return;
  }

  try {
    const notes = await generatePostCallNotes({ groqKey, xaiKey, session });
    const aiNotes = { ...notes, generatedAt: new Date().toISOString() };
    const updated = await saveSession({ ...session, aiNotes });
    res.json({ aiNotes, session: updated });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// Serve production Vite build when running `npm start`
if (process.env.NODE_ENV === 'production') {
  const distPath = path.resolve(process.cwd(), 'dist');
  app.use(express.static(distPath));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, () => {
  console.log(`Parakeet Copilot API running on http://localhost:${PORT}`);
});
