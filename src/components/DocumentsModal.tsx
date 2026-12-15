import { useState } from 'react';
import { Database, Plus, Trash2, Upload, X } from 'lucide-react';
import type { DocumentItem } from '../../shared/types';
import { parseUploadedFile, removeDocument, upsertDocument } from '../lib/api';

interface DocumentsModalProps {
  open: boolean;
  onClose: () => void;
  documents: DocumentItem[];
  onDocumentsChange: (docs: DocumentItem[]) => void;
}

export function DocumentsModal({
  open,
  onClose,
  documents,
  onDocumentsChange,
}: DocumentsModalProps) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const now = new Date().toISOString();
      const saved = await upsertDocument({
        id: crypto.randomUUID(),
        title: title.trim(),
        sourceType: 'manual',
        content: content.trim(),
        createdAt: now,
        updatedAt: now,
      });
      onDocumentsChange([saved, ...documents]);
      setTitle('');
      setContent('');
      setStatusMsg(`Saved "${saved.title}" to Reference DB.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    setBusy(true);
    setError(null);
    setStatusMsg(null);
    try {
      const added: DocumentItem[] = [];
      for (const file of files) {
        const parsed = await parseUploadedFile(file);
        const now = new Date().toISOString();
        const saved = await upsertDocument({
          id: crypto.randomUUID(),
          title: parsed.name,
          sourceType: 'uploaded',
          content: parsed.extractedText,
          createdAt: now,
          updatedAt: now,
        });
        added.push(saved);
      }
      onDocumentsChange([...added, ...documents]);
      setStatusMsg(
        `Uploaded ${added.length} file${added.length > 1 ? 's' : ''} to Reference DB (active immediately in calls).`
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleDelete = async (id: string) => {
    await removeDocument(id);
    onDocumentsChange(documents.filter((d) => d.id !== id));
  };

  const filteredDocs = search.trim()
    ? documents.filter(
        (d) =>
          d.title.toLowerCase().includes(search.toLowerCase()) ||
          d.content.toLowerCase().includes(search.toLowerCase())
      )
    : documents;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Reference DB &amp; Documents
              </h2>
              <p className="text-xs text-slate-400">
                Upload JSON, CSV, PDF, Markdown, or text databases — automatically searched &amp; cited in live answers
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

        <div className="grid flex-1 gap-6 overflow-y-auto p-6 md:grid-cols-2">
          <div className="space-y-4">
            <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/5 px-4 py-4 text-center text-xs font-medium text-emerald-300 hover:bg-emerald-500/10">
              <div className="flex items-center gap-2">
                <Upload className="h-4 w-4" />
                {busy ? 'Uploading & Indexing...' : 'Upload Reference DB / Files'}
              </div>
              <span className="text-[11px] font-normal text-slate-400">
                Supports .json, .csv, .tsv, .pdf, .md, .txt, .sql (multi-file)
              </span>
              <input
                type="file"
                multiple
                accept=".pdf,.txt,.md,.json,.csv,.tsv,.sql"
                onChange={handleFileUpload}
                className="hidden"
                disabled={busy}
              />
            </label>

            {statusMsg && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                {statusMsg}
              </div>
            )}

            <form
              onSubmit={handleCreateManual}
              className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4"
            >
              <div className="text-xs font-semibold text-slate-200">
                Or Paste Q&amp;A / Knowledge Entry
              </div>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Product FAQ or Cloud Architecture Notes"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
              <textarea
                rows={6}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Paste facts, Q&A pairs, metrics, or schema definitions..."
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
              {error && <p className="text-xs text-rose-400">{error}</p>}
              <button
                type="submit"
                disabled={busy || !title.trim() || !content.trim()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Save to Reference DB
              </button>
            </form>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Indexed Sources ({documents.length})
              </div>
              {documents.length > 0 && (
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter..."
                  className="w-36 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              )}
            </div>
            {filteredDocs.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-500">
                {documents.length === 0
                  ? 'No reference DB files yet. Upload a JSON/CSV/PDF or paste notes on the left.'
                  : 'No documents match your filter.'}
              </div>
            ) : (
              filteredDocs.map((doc) => (
                <div
                  key={doc.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-white">{doc.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 capitalize">
                          {doc.sourceType}
                        </span>
                        <span>{doc.content.length.toLocaleString()} chars</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(doc.id)}
                      className="rounded-lg p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-2 line-clamp-2 text-[11px] text-slate-400">
                    {doc.content}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
