import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileText,
  KeyRound,
  MessageSquarePlus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AppConfigStatus,
  DocumentItem,
  SessionConfig,
} from '../shared/types';
import {
  fetchAvailableModels,
  fetchConfigStatus,
  fetchDocuments,
  fetchSessions,
  removeSession,
  upsertSession,
} from './lib/api';
import { DocumentsModal } from './components/DocumentsModal';
import { LiveWorkspace } from './components/LiveWorkspace';
import { SessionSetupModal } from './components/SessionSetupModal';
import { SettingsModal } from './components/SettingsModal';

export function App() {
  const [configStatus, setConfigStatus] = useState<AppConfigStatus | null>(null);
  const [models, setModels] = useState<string[]>([
    'llama-3.3-70b-versatile',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'llama-3.1-8b-instant',
  ]);
  const [sessions, setSessions] = useState<SessionConfig[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<SessionConfig | null>(null);

  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void (async () => {
      const [cfg, modelRes, loadedSessions, loadedDocs] = await Promise.all([
        fetchConfigStatus().catch(() => null),
        fetchAvailableModels().catch(() => ({ models: [], source: 'curated' })),
        fetchSessions().catch(() => []),
        fetchDocuments().catch(() => []),
      ]);
      if (cfg) setConfigStatus(cfg);
      if (modelRes.models.length) setModels(modelRes.models);
      setSessions(loadedSessions);
      setDocuments(loadedDocs);
      if (loadedSessions.length) {
        setActiveSessionId(loadedSessions[0].id);
      }
    })();
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  const handleSaveSessionFromModal = async (session: SessionConfig) => {
    const saved = await upsertSession(session);
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === saved.id);
      return exists ? prev.map((s) => (s.id === saved.id ? saved : s)) : [saved, ...prev];
    });
    setActiveSessionId(saved.id);
  };

  const handleLiveSessionUpdate = useCallback((updated: SessionConfig) => {
    setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    if (!updated.saveTranscript && updated.status !== 'ended') return;

    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void upsertSession(updated);
    }, 600);
  }, []);

  const handleDeleteSession = async (id: string) => {
    await removeSession(id);
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  return (
    <div className="flex h-screen overflow-hidden bg-slate-950 text-slate-100">
      {/* Left Sidebar: Sessions & Tools */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/60">
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500 text-slate-950">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">
              Parakeet Copilot
            </div>
            <div className="text-[10px] text-emerald-400">
              Powered by Groq Cloud
            </div>
          </div>
        </div>

        <div className="p-3">
          <button
            type="button"
            onClick={() => {
              setEditingSession(null);
              setSessionModalOpen(true);
            }}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-3 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            <MessageSquarePlus className="h-4 w-4" />
            New Call Session
          </button>
        </div>

        <div className="px-4 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          Sessions ({sessions.length})
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2.5 py-1.5">
          {sessions.length === 0 ? (
            <div className="px-2 py-4 text-xs text-slate-500">
              No sessions yet. Click &ldquo;New Call Session&rdquo; to begin.
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => setActiveSessionId(s.id)}
                className={`group flex cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                  s.id === activeSessionId
                    ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-500/30'
                    : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{s.title}</div>
                  <div className="text-[10px] text-slate-500">
                    {s.mode} · {s.answers.length} answers
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteSession(s.id);
                  }}
                  className="hidden rounded p-1 text-slate-500 hover:text-rose-400 group-hover:block"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="space-y-1.5 border-t border-slate-800 p-3">
          <button
            type="button"
            onClick={() => setDocsOpen(true)}
            className="flex w-full items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <FileText className="h-4 w-4 text-emerald-400" />
            Reference DB ({documents.length})
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <KeyRound className="h-4 w-4 text-emerald-400" />
            API Keys &amp; Models
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {activeSession ? (
          <LiveWorkspace
            session={activeSession}
            documentsCount={documents.length}
            onSessionUpdate={handleLiveSessionUpdate}
            onEditSession={() => {
              setEditingSession(activeSession);
              setSessionModalOpen(true);
            }}
            onOpenDocuments={() => setDocsOpen(true)}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
              <Sparkles className="h-7 w-7" />
            </div>
            <h1 className="text-2xl font-bold text-white">
              Real-Time AI Interview &amp; Call Assistant
            </h1>
            <p className="mt-2 max-w-lg text-sm text-slate-400">
              Capture live Chrome call tab audio + mic, transcribe instantly with Groq Whisper, and stream tailored answers powered by your Groq API key.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setEditingSession(null);
                  setSessionModalOpen(true);
                }}
                className="rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Create First Call Session
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="rounded-xl border border-slate-700 bg-slate-900 px-5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800"
              >
                Configure Groq API Key
              </button>
            </div>
          </div>
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        configStatus={configStatus}
        onModelsUpdated={setModels}
      />

      <DocumentsModal
        open={docsOpen}
        onClose={() => setDocsOpen(false)}
        documents={documents}
        onDocumentsChange={setDocuments}
      />

      <SessionSetupModal
        key={editingSession?.id ?? (sessionModalOpen ? 'new' : 'closed')}
        open={sessionModalOpen}
        onClose={() => setSessionModalOpen(false)}
        initialSession={editingSession}
        documents={documents}
        availableModels={models}
        defaultTextModel={configStatus?.defaultTextModel ?? 'llama-3.3-70b-versatile'}
        defaultVisionModel={
          configStatus?.defaultVisionModel ?? 'meta-llama/llama-4-scout-17b-16e-instruct'
        }
        onSave={handleSaveSessionFromModal}
      />
    </div>
  );
}

export default App;
