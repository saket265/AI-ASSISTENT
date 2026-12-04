import { describe, expect, it } from 'vitest';
import type { DocumentItem, SessionConfig } from '../shared/types.js';
import {
  buildSystemPrompt,
  extractCustomVocabulary,
  isActionableQuestion,
  retrieveRelevantDocs,
} from '../server/prompts.js';
import { pickModelForRequest } from '../server/providers.js';

function makeSession(overrides: Partial<SessionConfig> = {}): SessionConfig {
  return {
    id: 'sess-1',
    title: 'Stripe Backend',
    mode: 'interview',
    company: 'Stripe',
    role: 'Senior Backend Engineer',
    jobDescription: 'Distributed payments with Kafka and PostgreSQL.',
    resumeText: 'Led payment ledger migration at AcmePay.',
    instructions: '',
    documentIds: [],
    model: 'grok-3-mini',
    visionModel: 'grok-2-vision-1212',
    language: 'en',
    answerFormat: 'script_bullets',
    answerLength: 'balanced',
    answerTone: 'confident',
    autoAnswer: true,
    saveTranscript: true,
    status: 'active',
    durationSeconds: 0,
    createdAt: '2026-12-04T00:00:00Z',
    updatedAt: '2026-12-04T00:00:00Z',
    transcript: [],
    answers: [],
    ...overrides,
  };
}

describe('isActionableQuestion', () => {
  it('detects direct questions and interview prompts', () => {
    expect(isActionableQuestion('How would you design a rate limiter?')).toBe(true);
    expect(isActionableQuestion('Tell me about a time you resolved an outage')).toBe(true);
    expect(isActionableQuestion('Walk me through your payment architecture')).toBe(true);
  });

  it('ignores short backchannels and acknowledgments', () => {
    expect(isActionableQuestion('Okay, got it.')).toBe(false);
    expect(isActionableQuestion('Yeah, sure.')).toBe(false);
    expect(isActionableQuestion('Uh-huh')).toBe(false);
  });
});

describe('extractCustomVocabulary', () => {
  it('extracts capitalized company and technical nouns', () => {
    const vocab = extractCustomVocabulary(makeSession());
    expect(vocab).toContain('Stripe');
    expect(vocab).toContain('Kafka');
    expect(vocab).toContain('PostgreSQL');
    expect(vocab).toContain('AcmePay');
  });
});

describe('retrieveRelevantDocs', () => {
  it('ranks matching document snippets higher', () => {
    const docs: DocumentItem[] = [
      {
        id: 'd1',
        title: 'Frontend Notes',
        sourceType: 'manual',
        content: 'React hooks and CSS grid layouts.',
        createdAt: '2026-12-04T00:00:00Z',
        updatedAt: '2026-12-04T00:00:00Z',
      },
      {
        id: 'd2',
        title: 'Ledger Outage STAR',
        sourceType: 'manual',
        content: 'Resolved Kafka consumer lag during Stripe webhook reconciliation.',
        createdAt: '2026-12-04T00:00:00Z',
        updatedAt: '2026-12-04T00:00:00Z',
      },
    ];

    const hits = retrieveRelevantDocs('How did you handle Kafka lag?', docs, 2);
    expect(hits[0]?.docTitle).toBe('Ledger Outage STAR');
  });
});

describe('buildSystemPrompt & pickModelForRequest', () => {
  it('includes resume in interview mode and excludes it in regular mode', () => {
    const interviewPrompt = buildSystemPrompt(makeSession({ mode: 'interview' }), []);
    expect(interviewPrompt).toContain('AcmePay');
    expect(interviewPrompt).toContain('mermaid');

    const regularPrompt = buildSystemPrompt(
      makeSession({ mode: 'regular', answerFormat: 'bullets' }),
      []
    );
    expect(regularPrompt).not.toContain('AcmePay');
    expect(regularPrompt).not.toContain('```mermaid');
  });

  it('routes image requests to visionModel unless model is already vision-capable', () => {
    expect(pickModelForRequest(makeSession({ model: 'grok-3-mini' }), false)).toBe(
      'grok-3-mini'
    );
    expect(pickModelForRequest(makeSession({ model: 'grok-3-mini' }), true)).toBe(
      'grok-2-vision-1212'
    );
    expect(pickModelForRequest(makeSession({ model: 'grok-4' }), true)).toBe('grok-4');
  });
});
