import { useState } from 'react';
import { KeyRound, RefreshCw, ShieldCheck, X } from 'lucide-react';
import type { AppConfigStatus } from '../../shared/types';
import {
  fetchAvailableModels,
  loadStoredKeys,
  saveStoredKeys,
} from '../lib/api';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  configStatus: AppConfigStatus | null;
  onModelsUpdated: (models: string[]) => void;
}

export function SettingsModal({
  open,
  onClose,
  configStatus,
  onModelsUpdated,
}: SettingsModalProps) {
  const initial = loadStoredKeys();
  const [groqApiKey, setGroqApiKey] = useState(initial.groqApiKey ?? '');
  const [xaiApiKey, setXaiApiKey] = useState(initial.xaiApiKey ?? '');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  if (!open) return null;

  const handleSave = () => {
    saveStoredKeys({
      groqApiKey: groqApiKey.trim(),
      xaiApiKey: xaiApiKey.trim(),
    });
    setStatusMsg('Saved API key in browser storage.');
  };

  const handleVerifyKeys = async () => {
    handleSave();
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await fetchAvailableModels();
      onModelsUpdated(res.models);
      if (res.source === 'live') {
        setStatusMsg(`Connected to Groq Cloud (${res.models.length} models available).`);
      } else {
        setStatusMsg(res.error || 'Using curated Groq model list (no live key detected).');
      }
    } catch (err) {
      setStatusMsg((err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Groq API Key &amp; Models</h2>
              <p className="text-xs text-slate-400">
                Single Groq key powers live answers, vision screenshots, and Whisper audio
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-200">
                Groq Cloud API Key (`gsk_...`)
              </label>
              {configStatus?.hasServerGroqKey && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> Server .env active
                </span>
              )}
            </div>
            <input
              type="password"
              value={groqApiKey}
              onChange={(e) => setGroqApiKey(e.target.value)}
              placeholder={
                configStatus?.hasServerGroqKey
                  ? 'Using server .env key (enter here to override)'
                  : 'gsk_...'
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-slate-400">
              Get a free key at{' '}
              <span className="text-emerald-400">console.groq.com/keys</span>. Used for both Llama answers/vision and Whisper live transcription.
            </p>
          </div>

          <details className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
            <summary className="cursor-pointer text-xs font-medium text-slate-400 hover:text-slate-200">
              Optional: xAI Grok API Key (`xai-...`)
            </summary>
            <div className="mt-3">
              <input
                type="password"
                value={xaiApiKey}
                onChange={(e) => setXaiApiKey(e.target.value)}
                placeholder="xai-... (optional — leave blank to use Groq only)"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </details>

          {statusMsg && (
            <div className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-200">
              {statusMsg}
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-slate-800 pt-4">
          <button
            type="button"
            onClick={handleVerifyKeys}
            disabled={testing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
            Test &amp; Refresh Models
          </button>
          <button
            type="button"
            onClick={() => {
              handleSave();
              onClose();
            }}
            className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            Save &amp; Close
          </button>
        </div>
      </div>
    </div>
  );
}
