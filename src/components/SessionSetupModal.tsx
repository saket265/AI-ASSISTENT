import { useState } from 'react';
import { Briefcase, PhoneCall, Upload, X } from 'lucide-react';
import type {
  AnswerFormat,
  AnswerLength,
  AnswerTone,
  DocumentItem,
  SessionConfig,
  SessionMode,
} from '../../shared/types';
import { SUPPORTED_LANGUAGES } from '../../shared/languages';
import { parseUploadedFile } from '../lib/api';

interface SessionSetupModalProps {
  open: boolean;
  onClose: () => void;
  initialSession?: SessionConfig | null;
  documents: DocumentItem[];
  availableModels: string[];
  defaultTextModel: string;
  defaultVisionModel: string;
  onSave: (session: SessionConfig) => Promise<void>;
}

export function SessionSetupModal({
  open,
  onClose,
  initialSession,
  documents,
  availableModels,
  defaultTextModel,
  defaultVisionModel,
  onSave,
}: SessionSetupModalProps) {
  const [title, setTitle] = useState(initialSession?.title ?? '');
  const [mode, setMode] = useState<SessionMode>(initialSession?.mode ?? 'interview');
  const [company, setCompany] = useState(initialSession?.company ?? '');
  const [role, setRole] = useState(initialSession?.role ?? '');
  const [jobDescription, setJobDescription] = useState(initialSession?.jobDescription ?? '');
  const [resumeText, setResumeText] = useState(initialSession?.resumeText ?? '');
  const [instructions, setInstructions] = useState(initialSession?.instructions ?? '');
  const [documentIds, setDocumentIds] = useState<string[]>(
    initialSession?.documentIds ?? []
  );
  const [useAllDocuments, setUseAllDocuments] = useState<boolean>(
    initialSession?.useAllDocuments ?? true
  );
  const [model, setModel] = useState(initialSession?.model ?? defaultTextModel);
  const [visionModel, setVisionModel] = useState(
    initialSession?.visionModel ?? defaultVisionModel
  );
  const [language, setLanguage] = useState(initialSession?.language ?? 'en');
  const [answerFormat, setAnswerFormat] = useState<AnswerFormat>(
    initialSession?.answerFormat ?? 'script_bullets'
  );
  const [answerLength, setAnswerLength] = useState<AnswerLength>(
    initialSession?.answerLength ?? 'balanced'
  );
  const [answerTone, setAnswerTone] = useState<AnswerTone>(
    initialSession?.answerTone ?? 'confident'
  );
  const [autoAnswer, setAutoAnswer] = useState(initialSession?.autoAnswer ?? true);
  const [saveTranscript, setSaveTranscript] = useState(
    initialSession?.saveTranscript ?? true
  );
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleResumeUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await parseUploadedFile(file);
      setResumeText(parsed.extractedText);
    } finally {
      e.target.value = '';
    }
  };

  const toggleDoc = (id: string) => {
    setDocumentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const computedTitle =
        title.trim() ||
        [company.trim(), role.trim()].filter(Boolean).join(' — ') ||
        (mode === 'interview' ? 'Live Interview Session' : 'Live Call Session');

      const session: SessionConfig = {
        id: initialSession?.id ?? crypto.randomUUID(),
        title: computedTitle,
        mode,
        company: company.trim(),
        role: role.trim(),
        jobDescription: jobDescription.trim(),
        resumeText: resumeText.trim(),
        instructions: instructions.slice(0, 20000),
        documentIds,
        useAllDocuments,
        model: model.trim() || defaultTextModel,
        visionModel: visionModel.trim() || defaultVisionModel,
        language,
        answerFormat,
        answerLength,
        answerTone,
        autoAnswer,
        saveTranscript,
        status: initialSession?.status ?? 'active',
        durationSeconds: initialSession?.durationSeconds ?? 0,
        createdAt: initialSession?.createdAt ?? now,
        updatedAt: now,
        transcript: initialSession?.transcript ?? [],
        answers: initialSession?.answers ?? [],
        aiNotes: initialSession?.aiNotes,
      };
      await onSave(session);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const modelChoices = Array.from(
    new Set([model, ...availableModels, defaultTextModel, defaultVisionModel].filter(Boolean))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              {initialSession ? 'Edit Call Session' : 'New Live Assistant Session'}
            </h2>
            <p className="text-xs text-slate-400">
              Configure context, Groq model, language, and answer style before or during your call
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid flex-1 gap-5 overflow-y-auto p-6 md:grid-cols-2">
          {/* Left column: Session context */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setMode('interview')}
                className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-left text-xs font-medium transition ${
                  mode === 'interview'
                    ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                }`}
              >
                <Briefcase className="h-4 w-4 shrink-0" />
                <div>
                  <div>Interview Mode</div>
                  <div className="text-[10px] opacity-75">Uses Resume &amp; JD</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setMode('regular')}
                className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-left text-xs font-medium transition ${
                  mode === 'regular'
                    ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                }`}
              >
                <PhoneCall className="h-4 w-4 shrink-0" />
                <div>
                  <div>Regular Call</div>
                  <div className="text-[10px] opacity-75">No resume bias</div>
                </div>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {mode === 'interview' ? 'Company' : 'Client / Organization'}
                </label>
                <input
                  type="text"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  placeholder="e.g., Stripe"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {mode === 'interview' ? 'Role / Position' : 'Meeting Topic'}
                </label>
                <input
                  type="text"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  placeholder="e.g., Senior Backend Engineer"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Session Title (optional)
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Auto-generated from Company + Role if blank"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {mode === 'interview' ? 'Job Description' : 'Meeting Agenda / Brief'}
              </label>
              <textarea
                rows={4}
                value={jobDescription}
                onChange={(e) => setJobDescription(e.target.value)}
                placeholder="Paste role requirements, tech stack, or meeting agenda..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {mode === 'interview' && (
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">
                    Resume / Background
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-slate-700">
                    <Upload className="h-3 w-3" /> Upload PDF/TXT
                    <input
                      type="file"
                      accept=".pdf,.txt,.md"
                      onChange={handleResumeUpload}
                      className="hidden"
                    />
                  </label>
                </div>
                <textarea
                  rows={5}
                  value={resumeText}
                  onChange={(e) => setResumeText(e.target.value)}
                  placeholder="Paste your resume or upload PDF above..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Right column: Grok model, style, instructions, docs */}
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Groq LLM Model
                </label>
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {modelChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Vision Model (Screenshots)
                </label>
                <select
                  value={visionModel}
                  onChange={(e) => setVisionModel(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {modelChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Language (50+ supported)
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  {SUPPORTED_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Answer Format
                </label>
                <select
                  value={answerFormat}
                  onChange={(e) => setAnswerFormat(e.target.value as AnswerFormat)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="script_bullets">Script + Bullets</option>
                  <option value="bullets">Bullet Points Only</option>
                  <option value="full_script">Full Spoken Script</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Answer Length
                </label>
                <select
                  value={answerLength}
                  onChange={(e) => setAnswerLength(e.target.value as AnswerLength)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="concise">Concise (Fast Scan)</option>
                  <option value="balanced">Balanced</option>
                  <option value="detailed">Detailed</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Tone
                </label>
                <select
                  value={answerTone}
                  onChange={(e) => setAnswerTone(e.target.value as AnswerTone)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="confident">Confident</option>
                  <option value="conversational">Conversational</option>
                  <option value="technical">Technical</option>
                  <option value="executive">Executive</option>
                </select>
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">
                  Custom Instructions (overrides style settings)
                </label>
                <span className="text-[11px] text-slate-500">
                  {instructions.length.toLocaleString()} / 20,000
                </span>
              </div>
              <textarea
                rows={4}
                maxLength={20000}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="e.g., Always use STAR method for behavioral questions. Prefer Python for coding."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {documents.length > 0 && (
              <div className="space-y-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-emerald-300">
                  <input
                    type="checkbox"
                    checked={useAllDocuments}
                    onChange={(e) => setUseAllDocuments(e.target.checked)}
                    className="rounded border-slate-700 bg-slate-900 text-emerald-500"
                  />
                  Auto-reference all Reference DB files ({documents.length})
                </label>
                {!useAllDocuments && (
                  <div className="max-h-28 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-2.5">
                    {documents.map((doc) => (
                      <label
                        key={doc.id}
                        className="flex cursor-pointer items-center gap-2 text-xs text-slate-300"
                      >
                        <input
                          type="checkbox"
                          checked={documentIds.includes(doc.id)}
                          onChange={() => toggleDoc(doc.id)}
                          className="rounded border-slate-700 bg-slate-900 text-emerald-500"
                        />
                        <span className="truncate">{doc.title}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-5 pt-1 text-xs text-slate-300">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={autoAnswer}
                  onChange={(e) => setAutoAnswer(e.target.checked)}
                  className="rounded border-slate-700 text-emerald-500"
                />
                Auto Answer questions
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={saveTranscript}
                  onChange={(e) => setSaveTranscript(e.target.checked)}
                  className="rounded border-slate-700 text-emerald-500"
                />
                Save Transcript &amp; Notes
              </label>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-800 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-emerald-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {saving ? 'Saving...' : initialSession ? 'Update Session' : 'Launch Live Session'}
          </button>
        </div>
      </form>
    </div>
  );
}
