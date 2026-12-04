import fs from 'node:fs/promises';
import path from 'node:path';
import type { DocumentItem, SessionConfig } from '../shared/types.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const DOCS_FILE = path.join(DATA_DIR, 'documents.json');

async function ensureDataDir(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  await ensureDataDir();
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      await fs.writeFile(filePath, JSON.stringify(fallback, null, 2), 'utf-8');
      return fallback;
    }
    throw err;
  }
}

async function writeJsonFile<T>(filePath: string, data: T): Promise<void> {
  await ensureDataDir();
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

export async function listSessions(): Promise<SessionConfig[]> {
  const sessions = await readJsonFile<SessionConfig[]>(SESSIONS_FILE, []);
  return sessions.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export async function getSession(id: string): Promise<SessionConfig | undefined> {
  const sessions = await listSessions();
  return sessions.find((s) => s.id === id);
}

export async function saveSession(session: SessionConfig): Promise<SessionConfig> {
  const sessions = await readJsonFile<SessionConfig[]>(SESSIONS_FILE, []);
  const idx = sessions.findIndex((s) => s.id === session.id);
  const updated: SessionConfig = {
    ...session,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) {
    sessions[idx] = updated;
  } else {
    sessions.unshift(updated);
  }
  await writeJsonFile(SESSIONS_FILE, sessions);
  return updated;
}

export async function deleteSession(id: string): Promise<boolean> {
  const sessions = await readJsonFile<SessionConfig[]>(SESSIONS_FILE, []);
  const next = sessions.filter((s) => s.id !== id);
  if (next.length === sessions.length) return false;
  await writeJsonFile(SESSIONS_FILE, next);
  return true;
}

export async function listDocuments(): Promise<DocumentItem[]> {
  const docs = await readJsonFile<DocumentItem[]>(DOCS_FILE, []);
  return docs.sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
}

export async function saveDocument(doc: DocumentItem): Promise<DocumentItem> {
  const docs = await readJsonFile<DocumentItem[]>(DOCS_FILE, []);
  const idx = docs.findIndex((d) => d.id === doc.id);
  const updated: DocumentItem = {
    ...doc,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) {
    docs[idx] = updated;
  } else {
    docs.unshift(updated);
  }
  await writeJsonFile(DOCS_FILE, docs);
  return updated;
}

export async function deleteDocument(id: string): Promise<boolean> {
  const docs = await readJsonFile<DocumentItem[]>(DOCS_FILE, []);
  const next = docs.filter((d) => d.id !== id);
  if (next.length === docs.length) return false;
  await writeJsonFile(DOCS_FILE, next);
  return true;
}
