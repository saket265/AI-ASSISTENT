import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileText,
  Mic,
  Monitor,
  Paperclip,
  Send,
  Settings2,
  Sparkles,
  Square,
  StopCircle,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AnswerEntry,
  AttachmentItem,
  SessionConfig,
  TranscriptSegment,
} from '../../shared/types';
import { SUPPORTED_LANGUAGES } from '../../shared/languages';
import { isActionableQuestion } from '../../shared/questionDetect';
import {
  parseUploadedFile,
  requestPostCallNotes,
  streamGrokAnswer,
  transcribeAudioBlob,
} from '../lib/api';
import {
  captureVideoFrameAsDataUrl,
  VadAudioCapturer,
} from '../lib/audioCapture';
import { MarkdownWithMermaid } from './MarkdownWithMermaid';

interface LiveWorkspaceProps {
  session: SessionConfig;
  documentsCount: number;
  onSessionUpdate: (updated: SessionConfig) => void;
  onEditSession: () => void;
  onOpenDocuments: () => void;
}

type SpeechEngine = 'groq' | 'browser';

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function LiveWorkspace({
  session,
  documentsCount,
  onSessionUpdate,
  onEditSession,
  onOpenDocuments,
}: LiveWorkspaceProps) {
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const [speechEngine, setSpeechEngine] = useState<SpeechEngine>('groq');
  const [capturing, setCapturing] = useState<'none' | 'tab_mic' | 'mic'>('none');
  const [tabLevel, setTabLevel] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');

  const [chatInput, setChatInput] = useState('');
  const [manualSpeakerText, setManualSpeakerText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentItem[]>([]);

  const [streamingQuestion, setStreamingQuestion] = useState<string | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState('');
  const [streamingMeta, setStreamingMeta] = useState<{
    model: string;
    retrievedDocTitles: string[];
  } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isGeneratingNotes, setIsGeneratingNotes] = useState(false);
  const [showNotesPanel, setShowNotesPanel] = useState(false);
  const [autoAnswerScope, setAutoAnswerScope] = useState<'both' | 'interviewer'>('both');

  const tabStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const tabCapturerRef = useRef<VadAudioCapturer | null>(null);
  const micCapturerRef = useRef<VadAudioCapturer | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isGeneratingRef = useRef(false);
  const autoAnswerScopeRef = useRef<'both' | 'interviewer'>('both');
  const lastAutoQuestionRef = useRef<string>('');
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const answersTopRef = useRef<HTMLDivElement | null>(null);

  isGeneratingRef.current = isGenerating;
  autoAnswerScopeRef.current = autoAnswerScope;

  // Elapsed timer when live capturing is active
  useEffect(() => {
    if (capturing === 'none') return;
    const id = window.setInterval(() => {
      const curr = sessionRef.current;
      onSessionUpdate({
        ...curr,
        durationSeconds: (curr.durationSeconds ?? 0) + 1,
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [capturing, onSessionUpdate]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [session.transcript.length, interimText]);

  // Cleanup audio streams on unmount or session switch
  useEffect(() => {
    return () => {
      stopAllCapture();
    };
  }, [session.id]);

  const stopAllCapture = () => {
    tabCapturerRef.current?.stop();
    tabCapturerRef.current = null;
    micCapturerRef.current?.stop();
    micCapturerRef.current = null;

    tabStreamRef.current?.getTracks().forEach((t) => t.stop());
    tabStreamRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;

    if (recognitionRef.current) {
      recognitionRef.current.onend = null;
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }

    setTabLevel(0);
    setMicLevel(0);
    setInterimText('');
    setCapturing('none');
  };

  const buildStitchedSpeakerTurn = (
    transcript: TranscriptSegment[],
    speaker: 'interviewer' | 'candidate'
  ): string => {
    const nowMs = Date.now();
    const collected: string[] = [];
    for (let i = transcript.length - 1; i >= 0 && collected.length < 3; i--) {
      const item = transcript[i];
      if (item.speaker !== speaker) break;
      const ageMs = nowMs - new Date(item.timestamp).getTime();
      if (Number.isFinite(ageMs) && ageMs > 25000 && collected.length > 0) break;
      collected.unshift(item.text);
    }
    return collected.join(' ').trim();
  };

  const appendTranscriptSegment = (
    speaker: 'interviewer' | 'candidate',
    rawText: string
  ) => {
    const text = rawText.trim();
    if (!text) return;

    const curr = sessionRef.current;
    const tentativeTranscript: TranscriptSegment[] = [
      ...curr.transcript,
      {
        id: crypto.randomUUID(),
        speaker,
        text,
        timestamp: new Date().toISOString(),
        isQuestion: false,
      },
    ];

    const allowSpeaker =
      speaker === 'interviewer' || autoAnswerScopeRef.current === 'both';
    const stitched = allowSpeaker
      ? buildStitchedSpeakerTurn(tentativeTranscript, speaker)
      : '';
    const isQuestion =
      allowSpeaker &&
      (isActionableQuestion(text) || isActionableQuestion(stitched));

    tentativeTranscript[tentativeTranscript.length - 1].isQuestion = isQuestion;

    const nextSession: SessionConfig = {
      ...curr,
      status: curr.status === 'draft' ? 'active' : curr.status,
      transcript: tentativeTranscript,
    };
    sessionRef.current = nextSession;
    onSessionUpdate(nextSession);

    const questionCandidate = isActionableQuestion(stitched) ? stitched : text;

    if (
      curr.autoAnswer &&
      isQuestion &&
      !isGeneratingRef.current &&
      lastAutoQuestionRef.current !== questionCandidate
    ) {
      lastAutoQuestionRef.current = questionCandidate;
      void handleAskGrok(questionCandidate, 'auto', [], nextSession);
    }
  };

  const handleAudioBlob = async (
    speaker: 'interviewer' | 'candidate',
    blob: Blob
  ) => {
    try {
      const curr = sessionRef.current;
      const text = await transcribeAudioBlob({
        blob,
        language: curr.language,
        sessionId: curr.id,
      });
      if (text) {
        setStatusError(null);
        appendTranscriptSegment(speaker, text);
      }
    } catch (err) {
      setStatusError((err as Error).message);
    }
  };

  const startBrowserSpeech = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Rec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Rec) {
      setStatusError(
        'Browser SpeechRecognition is unavailable here. Use Chrome or switch to Groq Whisper.'
      );
      return;
    }

    const rec = new Rec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = sessionRef.current.language === 'auto' ? 'en-US' : sessionRef.current.language;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0].transcript;
        if (res.isFinal) {
          setInterimText('');
          appendTranscriptSegment('interviewer', transcript);
        } else {
          interim += transcript;
        }
      }
      if (interim) setInterimText(interim);
    };

    rec.onerror = (ev) => {
      setStatusError(`Browser speech error: ${ev.error}`);
    };

    rec.onend = () => {
      // Restart automatically while capturing in browser speech mode
      if (recognitionRef.current === rec) {
        try {
          rec.start();
        } catch {
          // Ignore restart race
        }
      }
    };

    recognitionRef.current = rec;
    rec.start();
    setCapturing('mic');
  };

  const formatMediaError = (err: unknown, fallback: string): string => {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    const name = err instanceof Error ? err.name : '';
    if (
      name === 'NotSupportedError' ||
      /not supported/i.test(msg) ||
      !navigator.mediaDevices?.getDisplayMedia
    ) {
      return 'Audio/tab capture is blocked in embedded IDE browsers (like VS Code Simple Browser). Open http://localhost:5173 in Google Chrome to capture your Meet tab + mic.';
    }
    return msg || fallback;
  };

  const startTabPlusMicCapture = async () => {
    setStatusError(null);
    stopAllCapture();

    if (speechEngine === 'browser') {
      startBrowserSpeech();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setStatusError(formatMediaError(new Error('Not supported'), ''));
      return;
    }

    try {
      const tabStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      tabStreamRef.current = tabStream;

      const tabAudioTracks = tabStream.getAudioTracks();
      if (!tabAudioTracks.length) {
        setStatusError(
          'No tab audio detected! Re-share and check "Also share tab audio" in Chrome.'
        );
        stopAllCapture();
        return;
      }

      tabAudioTracks[0].onended = () => stopAllCapture();

      tabCapturerRef.current = new VadAudioCapturer({
        stream: tabStream,
        onLevel: setTabLevel,
        onChunk: (blob) => void handleAudioBlob('interviewer', blob),
      });

      // Microphone is optional (just like ParakeetAI: tab audio still works if mic denied)
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        });
        micStreamRef.current = micStream;
        micCapturerRef.current = new VadAudioCapturer({
          stream: micStream,
          onLevel: setMicLevel,
          onChunk: (blob) => void handleAudioBlob('candidate', blob),
        });
      } catch {
        setStatusError('Microphone denied — capturing Interviewer tab audio only.');
      }

      setCapturing('tab_mic');
    } catch (err) {
      setStatusError(formatMediaError(err, 'Screen/Tab sharing cancelled.'));
      stopAllCapture();
    }
  };

  const startMicOnlyCapture = async () => {
    setStatusError(null);
    stopAllCapture();

    if (speechEngine === 'browser') {
      startBrowserSpeech();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatusError(formatMediaError(new Error('Not supported'), ''));
      return;
    }

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      micStreamRef.current = micStream;
      micCapturerRef.current = new VadAudioCapturer({
        stream: micStream,
        onLevel: setMicLevel,
        // In mic-only mode, treat speaker input as interviewer/prompt for easy testing & speakerphone calls
        onChunk: (blob) => void handleAudioBlob('interviewer', blob),
      });
      setCapturing('mic');
    } catch (err) {
      setStatusError(formatMediaError(err, 'Microphone permission denied.'));
      stopAllCapture();
    }
  };

  const handleAskGrok = async (
    questionText: string,
    triggeredBy: 'auto' | 'manual' | 'chat',
    attachmentsOverride?: AttachmentItem[],
    sessionOverride?: SessionConfig
  ) => {
    const q = questionText.trim();
    if (!q && !(attachmentsOverride?.length || pendingAttachments.length)) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const activeSession = sessionOverride ?? sessionRef.current;
    const attachmentsToSend = attachmentsOverride ?? pendingAttachments;
    if (!attachmentsOverride) {
      setPendingAttachments([]);
    }

    const effectiveQuestion =
      q || 'Please analyze the attached screenshot/files and draft the best response.';

    const recentTranscript = activeSession.transcript
      .slice(-14)
      .map((t) => `[${t.speaker === 'interviewer' ? 'Interviewer' : 'You'}] ${t.text}`)
      .join('\n');

    isGeneratingRef.current = true;
    setIsGenerating(true);
    setStatusError(null);
    setStreamingQuestion(effectiveQuestion);
    setStreamingAnswer('');
    setStreamingMeta(null);
    answersTopRef.current?.scrollIntoView({ behavior: 'smooth' });

    let accumulated = '';
    let retrievedTitles: string[] = [];
    try {
      const result = await streamGrokAnswer({
        session: activeSession,
        question: effectiveQuestion,
        recentTranscript,
        attachments: attachmentsToSend,
        signal: controller.signal,
        onMeta: (meta) => {
          retrievedTitles = meta.retrievedDocTitles ?? [];
          setStreamingMeta(meta);
        },
        onToken: (tok) => {
          accumulated += tok;
          setStreamingAnswer(accumulated);
        },
      });

      const entry: AnswerEntry = {
        id: crypto.randomUUID(),
        question: effectiveQuestion,
        triggeredBy,
        response: result.text || accumulated,
        model: result.model,
        createdAt: new Date().toISOString(),
        attachments: attachmentsToSend.length ? attachmentsToSend : undefined,
        retrievedDocTitles: retrievedTitles.length ? retrievedTitles : undefined,
      };

      const latest = sessionRef.current;
      onSessionUpdate({
        ...latest,
        answers: [entry, ...latest.answers],
      });
      setStreamingQuestion(null);
      setStreamingAnswer('');
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setStatusError((err as Error).message);
      }
    } finally {
      isGeneratingRef.current = false;
      setIsGenerating(false);
    }
  };

  const handleCaptureTabScreenshot = async () => {
    if (!tabStreamRef.current) {
      setStatusError('Start "Tab Audio + Mic" first to capture a screenshot from the shared call tab.');
      return;
    }
    const dataUrl = await captureVideoFrameAsDataUrl(tabStreamRef.current);
    if (!dataUrl) {
      setStatusError('Could not read video frame from the shared tab.');
      return;
    }
    setPendingAttachments((prev) => [
      ...prev.slice(-9),
      {
        id: crypto.randomUUID(),
        name: `tab-screenshot-${new Date().toLocaleTimeString()}.jpg`,
        kind: 'image',
        mimeType: 'image/jpeg',
        dataUrl,
        sizeBytes: dataUrl.length,
      },
    ]);
  };

  const addFileAttachment = async (file: File) => {
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '');
        setPendingAttachments((prev) => [
          ...prev.slice(-9),
          {
            id: crypto.randomUUID(),
            name: file.name,
            kind: 'image',
            mimeType: file.type,
            dataUrl,
            sizeBytes: file.size,
          },
        ]);
      };
      reader.readAsDataURL(file);
      return;
    }

    try {
      const parsed = await parseUploadedFile(file);
      setPendingAttachments((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          name: parsed.name,
          kind: parsed.kind,
          mimeType: parsed.mimeType,
          extractedText: parsed.extractedText.slice(0, 8000),
          sizeBytes: parsed.sizeBytes,
        },
      ]);
    } catch (err) {
      setStatusError((err as Error).message);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items);
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) void addFileAttachment(file);
      }
    }
  };

  const handleEndSessionAndNotes = async () => {
    stopAllCapture();
    const ended: SessionConfig = { ...sessionRef.current, status: 'ended' };
    onSessionUpdate(ended);
    setShowNotesPanel(true);

    if (!ended.transcript.length && !ended.answers.length) return;
    setIsGeneratingNotes(true);
    try {
      const { session: savedWithNotes } = await requestPostCallNotes(ended);
      onSessionUpdate(savedWithNotes);
    } catch (err) {
      setStatusError((err as Error).message);
    } finally {
      setIsGeneratingNotes(false);
    }
  };

  const exportMarkdown = () => {
    const lines: string[] = [
      `# ${session.title}`,
      `- Mode: ${session.mode}`,
      `- Company: ${session.company || 'N/A'} | Role: ${session.role || 'N/A'}`,
      `- Duration: ${formatDuration(session.durationSeconds)}`,
      '',
    ];
    if (session.aiNotes) {
      lines.push('## AI Notes', session.aiNotes.summary, '');
      if (session.aiNotes.keyPoints.length) {
        lines.push('### Key Points', ...session.aiNotes.keyPoints.map((k) => `- ${k}`), '');
      }
      if (session.aiNotes.actionItems.length) {
        lines.push('### Action Items', ...session.aiNotes.actionItems.map((a) => `- [ ] ${a}`), '');
      }
      if (session.aiNotes.decisions.length) {
        lines.push('### Decisions', ...session.aiNotes.decisions.map((d) => `- ${d}`), '');
      }
    }
    if (session.answers.length) {
      lines.push('## AI Answers');
      for (const a of session.answers) {
        lines.push(`### Q: ${a.question}`, a.response, '');
      }
    }
    if (session.transcript.length) {
      lines.push('## Transcript');
      for (const t of session.transcript) {
        lines.push(`- **${t.speaker === 'interviewer' ? 'Interviewer' : 'You'}**: ${t.text}`);
      }
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${session.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const stitchedInterviewer = buildStitchedSpeakerTurn(
    session.transcript,
    'interviewer'
  );
  const stitchedCandidate = buildStitchedSpeakerTurn(
    session.transcript,
    'candidate'
  );
  const lastInterviewerLine =
    stitchedInterviewer ||
    stitchedCandidate ||
    [...session.transcript].reverse().find((t) => t.speaker === 'interviewer')?.text ||
    session.transcript[session.transcript.length - 1]?.text;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Top Session Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/70 px-5 py-3">
        <div className="flex items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold text-white">{session.title}</h1>
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
                {session.mode}
              </span>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                {session.model}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" /> {formatDuration(session.durationSeconds)}
              </span>
              <span>
                {SUPPORTED_LANGUAGES.find((l) => l.code === session.language)?.label ??
                  session.language}
              </span>
              <button
                type="button"
                onClick={onEditSession}
                className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
              >
                <Settings2 className="h-3 w-3" /> Edit Prompt / Context
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Speech Engine Selector */}
          <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setSpeechEngine('groq')}
              disabled={capturing !== 'none'}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                speechEngine === 'groq'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              } disabled:opacity-60`}
            >
              Groq Whisper
            </button>
            <button
              type="button"
              onClick={() => setSpeechEngine('browser')}
              disabled={capturing !== 'none'}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                speechEngine === 'browser'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              } disabled:opacity-60`}
            >
              Browser Speech
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onSessionUpdate({ ...session, autoAnswer: !session.autoAnswer })
            }
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              session.autoAnswer
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            Auto Answer: {session.autoAnswer ? 'ON' : 'OFF'}
          </button>

          {session.autoAnswer && (
            <button
              type="button"
              onClick={() =>
                setAutoAnswerScope((s) => (s === 'both' ? 'interviewer' : 'both'))
              }
              title="Choose whether Auto Answer triggers on both Tab + Mic or only Tab (Interviewer)"
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Trigger: {autoAnswerScope === 'both' ? 'Tab + Mic' : 'Tab Only'}
            </button>
          )}

          {capturing === 'none' ? (
            <>
              <button
                type="button"
                onClick={startTabPlusMicCapture}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                <Monitor className="h-3.5 w-3.5" />
                Capture Call Tab + Mic
              </button>
              <button
                type="button"
                onClick={startMicOnlyCapture}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <Mic className="h-3.5 w-3.5" />
                Mic Only
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={stopAllCapture}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-300 ring-1 ring-rose-500/40 hover:bg-rose-500/30"
            >
              <StopCircle className="h-3.5 w-3.5 animate-pulse" />
              Stop Audio
            </button>
          )}

          <button
            type="button"
            onClick={onOpenDocuments}
            title="Upload or manage Reference DB & Documents"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
          >
            <Database className="h-3.5 w-3.5" />
            Ref DB ({documentsCount})
          </button>

          <button
            type="button"
            onClick={() => setShowNotesPanel((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <FileText className="h-3.5 w-3.5" />
            AI Notes
          </button>

          <button
            type="button"
            onClick={handleEndSessionAndNotes}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            End &amp; Summarize
          </button>
        </div>
      </div>

      {statusError && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-200">
          <span>{statusError}</span>
          <button
            type="button"
            onClick={() => setStatusError(null)}
            className="text-rose-300 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(190px,40%)_1fr] overflow-hidden lg:grid-cols-12 lg:grid-rows-1">
        {/* Left: Live Transcript */}
        <div className="flex min-h-0 flex-col border-b border-slate-800 bg-slate-950/60 lg:col-span-5 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Live Transcript
            </span>
            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <span className="flex items-center gap-1.5">
                Tab
                <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-800">
                  <span
                    className="block h-full bg-emerald-400 transition-all duration-75"
                    style={{ width: `${Math.round(tabLevel * 100)}%` }}
                  />
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                Mic
                <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-800">
                  <span
                    className="block h-full bg-sky-400 transition-all duration-75"
                    style={{ width: `${Math.round(micLevel * 100)}%` }}
                  />
                </span>
              </span>
              {session.transcript.length > 0 && (
                <button
                  type="button"
                  onClick={() => onSessionUpdate({ ...session, transcript: [] })}
                  title="Clear transcript"
                  className="text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
            {session.transcript.length === 0 && !interimText ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                Click <strong className="text-slate-300">Capture Call Tab + Mic</strong> (and check{' '}
                <em>&ldquo;Also share tab audio&rdquo;</em> in Chrome) or{' '}
                <strong className="text-slate-300">Mic Only</strong> to transcribe live speech.
                <br />
                You can also type a test interviewer question below.
              </div>
            ) : (
              session.transcript.map((seg) => (
                <div
                  key={seg.id}
                  className={`group rounded-xl border p-3 text-xs ${
                    seg.speaker === 'interviewer'
                      ? 'border-slate-800 bg-slate-900/80'
                      : 'border-sky-500/20 bg-sky-500/5'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-semibold ${
                          seg.speaker === 'interviewer'
                            ? 'text-emerald-400'
                            : 'text-sky-300'
                        }`}
                      >
                        {seg.speaker === 'interviewer' ? 'Interviewer' : 'You'}
                      </span>
                      {seg.isQuestion && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          Question detected
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAskGrok(seg.text, 'manual')}
                      className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 opacity-85 hover:bg-emerald-500 hover:text-slate-950 group-hover:opacity-100"
                    >
                      Answer
                    </button>
                  </div>
                  <p className="leading-relaxed text-slate-200">{seg.text}</p>
                </div>
              ))
            )}
            {interimText && (
              <div className="rounded-xl border border-dashed border-emerald-500/30 bg-emerald-500/5 p-3 text-xs italic text-emerald-200/80">
                Listening: {interimText}
              </div>
            )}
            <div ref={transcriptEndRef} />
          </div>

          {/* Quick interviewer prompt simulator / manual transcript input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!manualSpeakerText.trim()) return;
              const txt = manualSpeakerText.trim();
              setManualSpeakerText('');
              appendTranscriptSegment('interviewer', txt);
            }}
            className="flex items-center gap-2 border-t border-slate-800 bg-slate-900/50 p-3"
          >
            <input
              type="text"
              value={manualSpeakerText}
              onChange={(e) => setManualSpeakerText(e.target.value)}
              placeholder="Simulate or add interviewer question to transcript..."
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Add Line
            </button>
          </form>
        </div>

        {/* Right: AI Answers + Notes */}
        <div className="flex min-h-0 flex-col overflow-hidden bg-slate-950 lg:col-span-7">
          {showNotesPanel && (
            <div className="border-b border-slate-800 bg-slate-900/90 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  Post-Call AI Notes
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={exportMarkdown}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                  >
                    <Download className="h-3 w-3" /> Export .md
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowNotesPanel(false)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    Hide
                  </button>
                </div>
              </div>
              {isGeneratingNotes ? (
                <p className="mt-2 text-xs text-slate-400">
                  Generating AI Notes with Groq...
                </p>
              ) : session.aiNotes ? (
                <div className="mt-2 grid gap-3 text-xs text-slate-200 md:grid-cols-2">
                  <div className="md:col-span-2 rounded-lg bg-slate-950 p-2.5 text-slate-300">
                    {session.aiNotes.summary}
                  </div>
                  {session.aiNotes.keyPoints.length > 0 && (
                    <div>
                      <div className="mb-1 font-semibold text-slate-300">Key Points</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-slate-400">
                        {session.aiNotes.keyPoints.map((p, i) => (
                          <li key={i}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {session.aiNotes.actionItems.length > 0 && (
                    <div>
                      <div className="mb-1 font-semibold text-slate-300">Action Items</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-slate-400">
                        {session.aiNotes.actionItems.map((a, i) => (
                          <li key={i}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-400">
                  Click &ldquo;End &amp; Summarize&rdquo; after some transcript/answers to generate structured AI Notes.
                </p>
              )}
            </div>
          )}

          {/* Answers Feed */}
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            <div ref={answersTopRef} />
            {streamingQuestion && (
              <div className="rounded-2xl border border-emerald-500/40 bg-slate-900/90 p-5 shadow-lg">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                    <Sparkles className="h-4 w-4 animate-pulse" />
                    Drafting Answer ({streamingMeta?.model || session.model})
                  </div>
                  <button
                    type="button"
                    onClick={() => abortControllerRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30"
                  >
                    <Square className="h-3 w-3" /> Stop
                  </button>
                </div>
                <div className="mb-3 rounded-lg bg-slate-950/80 px-3 py-2 text-xs text-slate-300">
                  {streamingQuestion}
                </div>
                {streamingMeta?.retrievedDocTitles?.length ? (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {streamingMeta.retrievedDocTitles.map((t) => (
                      <span
                        key={t}
                        className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300"
                      >
                        Doc: {t}
                      </span>
                    ))}
                  </div>
                ) : null}
                <MarkdownWithMermaid
                  content={streamingAnswer || '_Thinking with Groq..._'}
                />
              </div>
            )}

            {session.answers.length === 0 && !streamingQuestion ? (
              <div className="flex h-full min-h-[240px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 p-8 text-center">
                <Sparkles className="mb-3 h-8 w-8 text-emerald-400/70" />
                <h3 className="text-sm font-semibold text-slate-200">
                  Ready for Real-Time Groq Answers
                </h3>
                <p className="mt-1 max-w-md text-xs text-slate-400">
                  Questions from the live transcript trigger automatically when Auto Answer is ON, or ask follow-ups, paste coding screenshots (<kbd className="rounded bg-slate-800 px-1">Ctrl+V</kbd>), and upload PDFs below.
                </p>
              </div>
            ) : (
              session.answers.map((ans) => (
                <div
                  key={ans.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                    <div className="text-xs font-semibold text-white">
                      {ans.question}
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-400">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 uppercase">
                        {ans.triggeredBy}
                      </span>
                      <span className="font-mono text-emerald-300">{ans.model}</span>
                      <span>{new Date(ans.createdAt).toLocaleTimeString()}</span>
                    </div>
                  </div>
                  {ans.retrievedDocTitles?.length ? (
                    <div className="mb-2.5 flex flex-wrap gap-1.5">
                      {ans.retrievedDocTitles.map((t) => (
                        <span
                          key={t}
                          className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300"
                        >
                          Ref: {t}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {ans.attachments?.length ? (
                    <div className="mb-3 flex flex-wrap gap-2">
                      {ans.attachments.map((att) =>
                        att.kind === 'image' && att.dataUrl ? (
                          <img
                            key={att.id}
                            src={att.dataUrl}
                            alt={att.name}
                            className="h-16 rounded-lg border border-slate-700 object-cover"
                          />
                        ) : (
                          <span
                            key={att.id}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-300"
                          >
                            {att.name}
                          </span>
                        )
                      )}
                    </div>
                  ) : null}
                  <MarkdownWithMermaid content={ans.response} />
                </div>
              ))
            )}
          </div>

          {/* Bottom Multimodal Prompt & Quick Actions Bar */}
          <div
            onPaste={handlePaste}
            className="border-t border-slate-800 bg-slate-900/70 p-3.5"
          >
            {pendingAttachments.length > 0 && (
              <div className="mb-2.5 flex flex-wrap gap-2">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                  >
                    {att.kind === 'image' && att.dataUrl && (
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="h-6 w-6 rounded object-cover"
                      />
                    )}
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((p) => p.filter((x) => x.id !== att.id))
                      }
                      className="text-slate-400 hover:text-rose-400"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!lastInterviewerLine || isGenerating}
                onClick={() =>
                  lastInterviewerLine &&
                  void handleAskGrok(lastInterviewerLine, 'manual')
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500 hover:text-slate-950 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Answer Now
              </button>

              <button
                type="button"
                onClick={handleCaptureTabScreenshot}
                title="Grab screenshot from shared Chrome call tab"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                <Camera className="h-3.5 w-3.5" />
                Tab Screenshot
              </button>

              <label
                title="Attach image, PDF, or code file"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                <Paperclip className="h-3.5 w-3.5" />
                Attach
                <input
                  type="file"
                  multiple
                  accept="image/*,.pdf,.txt,.md,.js,.ts,.tsx,.py,.java,.go,.rs,.cpp,.c,.json,.sql"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    files.forEach((f) => void addFileAttachment(f));
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const q = chatInput;
                  setChatInput('');
                  void handleAskGrok(q, 'chat');
                }}
                className="flex flex-1 items-center gap-2"
              >
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Ask a follow-up or paste a screenshot (Ctrl+V)..."
                  className="min-w-[200px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={
                    isGenerating ||
                    (!chatInput.trim() && pendingAttachments.length === 0)
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Ask
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
