/**
 * Downsamples Float32 PCM audio to 16 kHz mono 16-bit PCM WAV.
 * Every emitted Blob has a complete WAV header so Groq Whisper can transcribe
 * arbitrary speech segments reliably.
 */
export function encodeWav16kMono(
  samples: Float32Array,
  inputSampleRate: number
): Blob {
  const targetRate = 16000;
  const ratio = inputSampleRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const pcm16 = new Int16Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcIdx = Math.min(samples.length - 1, Math.floor(i * ratio));
    const clamped = Math.max(-1, Math.min(1, samples[srcIdx]));
    pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }

  const buffer = new ArrayBuffer(44 + pcm16.byteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm16.byteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, pcm16.byteLength, true);

  new Int16Array(buffer, 44).set(pcm16);
  return new Blob([buffer], { type: 'audio/wav' });
}

export interface VadStreamOptions {
  stream: MediaStream;
  onLevel: (rms: number) => void;
  onChunk: (wavBlob: Blob) => void;
  silenceThreshold?: number;
  silenceFlushMs?: number;
  maxChunkMs?: number;
}

/**
 * Captures a MediaStream's audio track with lightweight RMS voice activity
 * detection and emits self-contained 16 kHz WAV chunks on speech pauses.
 */
export class VadAudioCapturer {
  private audioCtx: AudioContext;
  private source: MediaStreamAudioSourceNode;
  private processor: ScriptProcessorNode;
  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private activeFrames = 0;
  private speechFrameCount = 0;
  private lastActiveChunkIndex = -1;
  private peakRms = 0;
  private noiseFloor = 0.005;
  private prevFrame: Float32Array | null = null;
  private hasSpeech = false;
  private speechStartedAt = 0;
  private lastSpeechAt = 0;
  private stopped = false;

  constructor(private readonly opts: VadStreamOptions) {
    const audioOnly = new MediaStream(opts.stream.getAudioTracks());
    this.audioCtx = new AudioContext();
    this.source = this.audioCtx.createMediaStreamSource(audioOnly);
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);

    const baseThreshold = opts.silenceThreshold ?? 0.016;
    const silenceFlushMs = opts.silenceFlushMs ?? 1000;
    const maxChunkMs = opts.maxChunkMs ?? 7500;

    this.processor.onaudioprocess = (event) => {
      if (this.stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      let sumSquares = 0;
      for (let i = 0; i < input.length; i++) {
        sumSquares += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSquares / input.length);
      this.opts.onLevel(Math.min(1, rms * 6));

      const adaptiveThreshold = Math.max(baseThreshold, this.noiseFloor * 2.3);
      const now = performance.now();

      if (rms >= adaptiveThreshold) {
        this.activeFrames += 1;
        this.peakRms = Math.max(this.peakRms, rms);
        if (!this.hasSpeech && this.activeFrames >= 2) {
          this.hasSpeech = true;
          this.speechStartedAt = now;
          if (this.prevFrame) {
            this.chunks.push(this.prevFrame);
            this.totalSamples += this.prevFrame.length;
          }
        }
        this.lastSpeechAt = now;
      } else {
        if (!this.hasSpeech) {
          this.activeFrames = 0;
          this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
        }
      }

      if (this.hasSpeech) {
        this.chunks.push(new Float32Array(input));
        this.totalSamples += input.length;
        if (rms >= adaptiveThreshold) {
          this.speechFrameCount += 1;
          this.lastActiveChunkIndex = this.chunks.length - 1;
        }

        const elapsedSpeech = now - this.speechStartedAt;
        const elapsedSilence = now - this.lastSpeechAt;

        if (elapsedSilence >= silenceFlushMs || elapsedSpeech >= maxChunkMs) {
          this.flush();
        }
      } else {
        this.prevFrame = new Float32Array(input);
      }
    };

    this.source.connect(this.processor);
    // ScriptProcessor requires connecting to destination in Chrome, keep volume silent
    const gain = this.audioCtx.createGain();
    gain.gain.value = 0;
    this.processor.connect(gain);
    gain.connect(this.audioCtx.destination);
  }

  private resetBuffer(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.activeFrames = 0;
    this.speechFrameCount = 0;
    this.lastActiveChunkIndex = -1;
    this.peakRms = 0;
    this.prevFrame = null;
    this.hasSpeech = false;
  }

  private flush(): void {
    // Drop pure clicks or silence-heavy chunks before hitting Groq Whisper
    const minPeak = Math.max(0.024, this.noiseFloor * 2.5);
    if (
      !this.chunks.length ||
      this.speechFrameCount < 3 ||
      this.peakRms < minPeak ||
      this.totalSamples < this.audioCtx.sampleRate * 0.45
    ) {
      this.resetBuffer();
      return;
    }

    // Trim long trailing silence (keep ~250ms tail after last active speech frame)
    const maxEndIndex =
      this.lastActiveChunkIndex >= 0
        ? Math.min(this.chunks.length, this.lastActiveChunkIndex + 3)
        : this.chunks.length;
    const trimmedChunks = this.chunks.slice(0, maxEndIndex);
    const trimmedSamples = trimmedChunks.reduce((acc, c) => acc + c.length, 0);

    const merged = new Float32Array(trimmedSamples);
    let offset = 0;
    for (const c of trimmedChunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    this.resetBuffer();

    const wav = encodeWav16kMono(merged, this.audioCtx.sampleRate);
    this.opts.onChunk(wav);
  }

  public stop(): void {
    if (this.stopped) return;
    this.flush();
    this.stopped = true;
    this.processor.disconnect();
    this.source.disconnect();
    void this.audioCtx.close();
  }
}

/**
 * Grabs a single frame from an active tab/screen video track as a JPEG data URL
 * so users can attach coding questions or slides with one click.
 */
export async function captureVideoFrameAsDataUrl(
  stream: MediaStream
): Promise<string | null> {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack || videoTrack.readyState !== 'live') return null;

  const video = document.createElement('video');
  video.srcObject = new MediaStream([videoTrack]);
  video.muted = true;
  await video.play();

  const width = video.videoWidth || 1280;
  const height = video.videoHeight || 720;
  const maxWidth = 1440;
  const scale = width > maxWidth ? maxWidth / width : 1;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  video.pause();
  video.srcObject = null;
  return canvas.toDataURL('image/jpeg', 0.85);
}
