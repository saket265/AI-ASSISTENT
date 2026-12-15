import { describe, expect, it } from 'vitest';
import type { DocumentItem, SessionConfig } from '../shared/types.js';
import {
  buildSystemPrompt,
  extractCustomVocabulary,
  formatStructuredDbText,
  isActionableQuestion,
  retrieveRelevantDocs,
} from '../server/prompts.js';
import {
  filterWhisperResponse,
  pickModelForRequest,
} from '../server/providers.js';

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
    model: 'llama-3.3-70b-versatile',
    visionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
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

  it('routes image requests to Groq visionModel and falls back from legacy grok-* models', () => {
    expect(pickModelForRequest(makeSession({ model: 'llama-3.3-70b-versatile' }), false)).toBe(
      'llama-3.3-70b-versatile'
    );
    expect(pickModelForRequest(makeSession({ model: 'llama-3.3-70b-versatile' }), true)).toBe(
      'meta-llama/llama-4-scout-17b-16e-instruct'
    );
    expect(
      pickModelForRequest(
        makeSession({ model: 'meta-llama/llama-4-scout-17b-16e-instruct' }),
        true
      )
    ).toBe('meta-llama/llama-4-scout-17b-16e-instruct');
    expect(pickModelForRequest(makeSession({ model: 'grok-3-mini' }), false, false)).toBe(
      'llama-3.3-70b-versatile'
    );
  });
});

describe('filterWhisperResponse', () => {
  it('drops silence hallucinations, repeated thank yous, and high no_speech_prob segments', () => {
    expect(filterWhisperResponse({ text: 'I love you.' })).toBe('');
    expect(filterWhisperResponse({ text: 'Thank you. Thank you.' })).toBe('');
    expect(filterWhisperResponse({ text: 'Thank you thanku' })).toBe('');
    expect(filterWhisperResponse({ text: 'Thank you very much. Thanks for watching!' })).toBe('');
    expect(filterWhisperResponse({ text: 'and' })).toBe('');
    expect(
      filterWhisperResponse({
        text: 'Thank you.',
        segments: [{ text: 'Thank you.', no_speech_prob: 0.55, avg_logprob: -0.5 }],
      })
    ).toBe('');
    expect(
      filterWhisperResponse({
        text: 'Okay.',
        segments: [{ text: 'Some loop', no_speech_prob: 0.1, avg_logprob: -0.4, compression_ratio: 2.8 }],
      })
    ).toBe('');
    expect(
      filterWhisperResponse({
        text: 'What is cloud computing?',
        segments: [
          {
            text: 'What is cloud computing?',
            no_speech_prob: 0.08,
            avg_logprob: -0.25,
          },
        ],
      })
    ).toBe('What is cloud computing?');
  });
});

describe('formatStructuredDbText & reference retrieval', () => {
  it('formats JSON and CSV databases into searchable records', () => {
    const jsonFormatted = formatStructuredDbText(
      JSON.stringify([
        { question: 'What is our SLA?', answer: '99.99% uptime across multi-AZ clusters.' },
      ]),
      'faq-db.json'
    );
    expect(jsonFormatted).toContain('[Record 1]');
    expect(jsonFormatted).toContain('99.99% uptime');

    const csvFormatted = formatStructuredDbText(
      'topic,details\n"Billing","Net-30 invoicing with Stripe"\n',
      'accounts.csv'
    );
    expect(csvFormatted).toContain('[Row 1]');
    expect(csvFormatted).toContain('topic: Billing');
  });

  it('retrieves relevant entries using stem matching and marks reference prompt', () => {
    const docs: DocumentItem[] = [
      {
        id: 'db1',
        title: 'cloud-kb.json',
        sourceType: 'uploaded',
        content: formatStructuredDbText(
          JSON.stringify([
            {
              topic: 'Deployment pipeline',
              details: 'Zero-downtime blue/green deployments on Kubernetes.',
            },
          ]),
          'cloud-kb.json'
        ),
        createdAt: '2026-12-15T00:00:00Z',
        updatedAt: '2026-12-15T00:00:00Z',
      },
    ];

    const hits = retrieveRelevantDocs('How do you deploy updates?', docs, 3);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.docTitle).toBe('cloud-kb.json');

    const prompt = buildSystemPrompt(makeSession(), hits);
    expect(prompt).toContain('PRIMARY SOURCE OF TRUTH');
    expect(prompt).toContain('cloud-kb.json');
  });
});
