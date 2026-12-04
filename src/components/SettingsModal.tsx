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
  const [xaiApiKey, setXaiApiKey] = useState(initial.xaiApiKey ?? '');
  const [groqApiKey, setGroqApiKey] = useState(initial.groqApiKey ?? '');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  if (!open) return null;

  const handleSave = () => {
    saveStoredKeys({
      xaiApiKey: xaiApiKey.trim(),
      groqApiKey: groqApiKey.trim(),
    });
    setStatusMsg('Saved API keys in browser storage.');
  };

  const handleVerifyXai = async () => {
    handleSave();
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await fetchAvailableModels();
      onModelsUpdated(res.models);
      if (res.source === 'live') {
        setStatusMsg(`Connected to xAI Grok (${res.models.length} models available).`);
      } else {
        setStatusMsg(res.error || 'Using default curated model list (no live xAI key detected).');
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
              <h2 className="text-base font-semibold text-white">API Keys & Providers</h2>
              <p className="text-xs text-slate-400">
                xAI Grok for live answers & vision · Groq Whisper for live audio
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
                xAI Grok API Key (`xai-...`)
              </label>
              {configStatus?.hasServerXaiKey && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                  <ShieldCheck className="h-3 w-3" /> Server .env active
                </span>
              )}
            </div>
            <input
              type="password"
              value={xaiApiKey}
              onChange={(e) => setXaiApiKey(e.target.value)}
              placeholder={
                configStatus?.hasServerXaiKey
                  ? 'Using server .env key (enter here to override)'
                  : 'xai-...'
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-200">
                Groq Cloud API Key (`gsk_...`) for Whisper Transcription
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
              Don&apos;t have a Groq Whisper key yet? You can toggle &ldquo;Browser Speech&rdquo; in the live bar for free Chrome mic transcription while using your xAI Grok key for answers.
            </p>
          </div>

          {statusMsg && (
            <div className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-slate-200">
              {statusMsg}
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-slate-800 pt-4">
          <button
            type="button"
            onClick={handleVerifyXai}
            disabled={testing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
            Test &amp; Refresh Grok Models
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
