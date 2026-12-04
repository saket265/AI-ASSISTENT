import type { DocumentItem, SessionConfig } from '../shared/types.js';
import { SUPPORTED_LANGUAGES } from '../shared/languages.js';
import { isActionableQuestion } from '../shared/questionDetect.js';

export { isActionableQuestion };

export interface RetrievedChunk {
  docId: string;
  docTitle: string;
  snippet: string;
  score: number;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by',
  'for', 'from', 'in', 'into', 'of', 'on', 'to', 'with', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
  'could', 'should', 'can', 'may', 'might', 'this', 'that', 'these', 'those', 'it',
  'its', 'they', 'them', 'their', 'we', 'our', 'you', 'your', 'i', 'me', 'my', 'as',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9+#._-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

/**
 * Extracts key terms (company, role, tech stack, capitalized proper nouns)
 * to prime Groq Whisper's prompt parameter for accurate spelling.
 */
export function extractCustomVocabulary(session?: Partial<SessionConfig>): string {
  if (!session) return '';
  const rawSources = [
    session.company ?? '',
    session.role ?? '',
    session.jobDescription ?? '',
    session.resumeText ?? '',
  ].join(' ');

  if (!rawSources.trim()) return '';

  // Prefer capitalized words, acronyms, and tech-like tokens (e.g., Next.js, Kubernetes, xAI)
  const matches = rawSources.match(/\b[A-Z][A-Za-z0-9.+#/-]{1,28}\b/g) ?? [];
  const unique: string[] = [];
  const seen = new Set<string>();

  for (const term of matches) {
    const cleaned = term.replace(/[.,;:!?)]+$/, '');
    const key = cleaned.toLowerCase();
    if (cleaned.length < 2 || STOP_WORDS.has(key) || seen.has(key)) continue;
    seen.add(key);
    unique.push(cleaned);
    if (unique.length >= 35) break;
  }

  return unique.join(', ');
}

/**
 * Splits attached documents into chunks and retrieves the most relevant snippets
 * using keyword overlap + exact phrase boosting.
 */
export function retrieveRelevantDocs(
  query: string,
  docs: DocumentItem[],
  topK = 3
): RetrievedChunk[] {
  if (!docs.length || !query.trim()) return [];

  const queryTokens = tokenize(query);
  const queryTokenSet = new Set(queryTokens);
  const normalizedQuery = query.toLowerCase().trim();
  const candidates: RetrievedChunk[] = [];

  for (const doc of docs) {
    const text = doc.content.trim();
    if (!text) continue;

    // Split into ~750-char chunks along paragraph/line boundaries
    const paragraphs = text.split(/\n{2,}/);
    const chunks: string[] = [];
    let buffer = '';

    for (const para of paragraphs) {
      if ((buffer + '\n\n' + para).length > 750 && buffer) {
        chunks.push(buffer.trim());
        buffer = para;
      } else {
        buffer = buffer ? `${buffer}\n\n${para}` : para;
      }
    }
    if (buffer.trim()) chunks.push(buffer.trim());

    for (const snippet of chunks) {
      const chunkTokens = tokenize(snippet);
      if (!chunkTokens.length) continue;

      let overlap = 0;
      const chunkSet = new Set(chunkTokens);
      for (const tok of queryTokenSet) {
        if (chunkSet.has(tok)) overlap += 1;
      }

      const lowerSnippet = snippet.toLowerCase();
      let phraseBonus = 0;
      if (normalizedQuery.length >= 6 && lowerSnippet.includes(normalizedQuery)) {
        phraseBonus = 3;
      }

      const score = overlap / Math.sqrt(chunkSet.size + 4) + phraseBonus;
      if (score > 0 || docs.length <= 2) {
        candidates.push({
          docId: doc.id,
          docTitle: doc.title,
          snippet: snippet.slice(0, 900),
          score,
        });
      }
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

export function buildSystemPrompt(
  session: SessionConfig,
  retrievedChunks: RetrievedChunk[]
): string {
  const langLabel =
    SUPPORTED_LANGUAGES.find((l) => l.code === session.language)?.label ??
    session.language;

  const formatGuide =
    session.answerFormat === 'bullets'
      ? 'Format: Concise scannable bullet points only. Do NOT include long paragraphs or Mermaid diagrams.'
      : session.answerFormat === 'script_bullets'
        ? 'Format: Start with a short 2–3 sentence natural spoken opening script, followed by crisp key talking-point bullets.'
        : 'Format: Full natural first-person spoken script that the user can read aloud smoothly in conversation.';

  const lengthGuide =
    session.answerLength === 'concise'
      ? 'Length: Very concise (around 60–110 words unless code is required).'
      : session.answerLength === 'balanced'
        ? 'Length: Balanced (around 120–200 words, easy to scan at a glance while speaking).'
        : 'Length: Detailed and thorough with concrete examples, metrics, and edge cases.';

  const toneGuide = `Tone: ${session.answerTone}. Write in natural, confident spoken language without robotic filler like "As an AI..." or "Great question!".`;

  const modeSection =
    session.mode === 'interview'
      ? [
          'MODE: Live Job Interview Assistant.',
          session.company ? `Target Company: ${session.company}` : '',
          session.role ? `Target Role: ${session.role}` : '',
          session.jobDescription
            ? `Job Description:\n${session.jobDescription.slice(0, 6000)}`
            : '',
          session.resumeText
            ? `Candidate Resume / Background (ground behavioral & experience answers in these real facts):\n${session.resumeText.slice(0, 8000)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n')
      : [
          'MODE: Regular Call / Meeting Assistant (do NOT assume a job interview or fabricate resume anecdotes).',
          session.company ? `Client / Organization: ${session.company}` : '',
          session.role ? `Meeting Topic / Context: ${session.role}` : '',
          session.jobDescription
            ? `Meeting Brief / Agenda:\n${session.jobDescription.slice(0, 6000)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');

  const docsSection = retrievedChunks.length
    ? `RELEVANT REFERENCE DOCUMENTS (use these facts accurately):\n${retrievedChunks
        .map((c, idx) => `[Doc ${idx + 1}: ${c.docTitle}]\n${c.snippet}`)
        .join('\n\n')}`
    : '';

  const diagramInstruction =
    session.answerFormat === 'bullets'
      ? ''
      : `\nSYSTEM DESIGN DIAGRAMS:\nIf the question asks to design a system, architecture, component layout, or data flow, append a clean Mermaid diagram at the very end using a \`\`\`mermaid fenced code block (use \`flowchart LR\` or \`flowchart TD\`, quote labels containing parentheses/brackets like \`id["API Gateway (Auth)"]\`, and avoid HTML tags).`;

  const codingInstruction =
    '\nCODING & TECHNICAL QUESTIONS:\nIf asked to write code or analyze a coding screenshot/problem, state the approach & time/space complexity briefly, provide clean well-structured code in a fenced code block, and add 2–3 short spoken walk-through bullets.';

  const customInstructions = session.instructions.trim()
    ? `\nCUSTOM USER INSTRUCTIONS (highest priority — if these conflict with Length, Format, or Tone above, follow these custom instructions):\n${session.instructions.slice(0, 20000)}`
    : '';

  const languageRule =
    session.language === 'auto'
      ? 'Respond in the same language as the question.'
      : `Respond in ${langLabel}.`;

  return [
    'You are a real-time AI live call & interview copilot helping the user answer questions while they are actively speaking on a call.',
    languageRule,
    formatGuide,
    lengthGuide,
    toneGuide,
    modeSection,
    docsSection,
    codingInstruction,
    diagramInstruction,
    customInstructions,
  ]
    .filter(Boolean)
    .join('\n\n');
}
