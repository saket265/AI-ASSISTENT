export type SessionMode = 'interview' | 'regular';
export type AnswerFormat = 'bullets' | 'script_bullets' | 'full_script';
export type AnswerLength = 'concise' | 'balanced' | 'detailed';
export type AnswerTone = 'confident' | 'conversational' | 'technical' | 'executive';

export interface DocumentItem {
  id: string;
  title: string;
  sourceType: 'uploaded' | 'manual';
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface TranscriptSegment {
  id: string;
  speaker: 'interviewer' | 'candidate';
  text: string;
  timestamp: string;
  isQuestion?: boolean;
}

export interface AttachmentItem {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'text';
  mimeType: string;
  dataUrl?: string;
  extractedText?: string;
  sizeBytes: number;
}

export interface AnswerEntry {
  id: string;
  question: string;
  triggeredBy: 'auto' | 'manual' | 'chat';
  response: string;
  model: string;
  createdAt: string;
  attachments?: AttachmentItem[];
  retrievedDocTitles?: string[];
}

export interface AINotes {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  decisions: string[];
  generatedAt: string;
}

export interface SessionConfig {
  id: string;
  title: string;
  mode: SessionMode;
  company: string;
  role: string;
  jobDescription: string;
  resumeText: string;
  instructions: string;
  documentIds: string[];
  useAllDocuments?: boolean;
  model: string;
  visionModel: string;
  language: string;
  answerFormat: AnswerFormat;
  answerLength: AnswerLength;
  answerTone: AnswerTone;
  autoAnswer: boolean;
  saveTranscript: boolean;
  status: 'draft' | 'active' | 'ended';
  durationSeconds: number;
  createdAt: string;
  updatedAt: string;
  transcript: TranscriptSegment[];
  answers: AnswerEntry[];
  aiNotes?: AINotes;
}

export interface AppConfigStatus {
  hasServerGroqKey: boolean;
  hasServerXaiKey: boolean;
  defaultTextModel: string;
  defaultVisionModel: string;
  defaultWhisperModel: string;
}

export interface ApiKeysOverride {
  xaiApiKey?: string;
  groqApiKey?: string;
}
