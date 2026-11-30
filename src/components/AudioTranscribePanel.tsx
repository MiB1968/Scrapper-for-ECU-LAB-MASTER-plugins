import { ArrowRight, Check, Copy, Mic, RotateCw, Square, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

interface TranscriptEntry {
  id: string;
  transcript: string;
  sourceLabel: string;
  mimeType: string;
  durationSec: number | null;
  timestamp: string;
}

interface AudioTranscribePanelProps {
  offlineMode: boolean;
  onSendToChat: (transcript: string) => void;
  onSendToRagQa: (transcript: string) => void;
}

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'audio/webm';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] ?? '' : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to encode audio clip.'));
    reader.readAsDataURL(blob);
  });
}

function formatDuration(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export const AudioTranscribePanel: React.FC<AudioTranscribePanelProps> = ({
  offlineMode,
  onSendToChat,
  onSendToRagQa,
}) => {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [promptHint, setPromptHint] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [lastBlob, setLastBlob] = useState<{ blob: Blob; mimeType: string; label: string; duration: number | null } | null>(null);

  const [activeTranscript, setActiveTranscript] = useState('');
  const [history, setHistory] = useState<TranscriptEntry[]>([]);
  const [copied, setCopied] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopMetering = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
  };

  useEffect(() => {
    return () => {
      stopMetering();
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (audioPreviewUrl) {
        URL.revokeObjectURL(audioPreviewUrl);
      }
    };
  }, [audioPreviewUrl]);

  const runTranscription = async (blob: Blob, mimeType: string, label: string, durationSec: number | null) => {
    if (offlineMode) {
      setError('Offline Mode is enabled. Disable Offline Mode to transcribe audio with Gemini.');
      return;
    }

    setTranscribing(true);
    setError(null);
    try {
      const audioBase64 = await blobToBase64(blob);
      const res = await fetch('/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType,
          promptHint: promptHint.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Audio transcription failed.');
      }

      const transcriptText = String(data.transcript ?? '').trim();
      setActiveTranscript(transcriptText);
      const entry: TranscriptEntry = {
        id: `tr-${Date.now()}`,
        transcript: transcriptText,
        sourceLabel: label,
        mimeType: data.mimeType || mimeType,
        durationSec,
        timestamp: data.timestamp || new Date().toISOString(),
      };
      setHistory((prev) => [entry, ...prev].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to transcribe audio clip.');
    } finally {
      setTranscribing(false);
    }
  };

  const startRecording = async () => {
    if (offlineMode || transcribing) return;
    setError(null);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Browser microphone API (getUserMedia) is unavailable.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      // Live Web Audio API RMS input meter
      try {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const updateMeter = () => {
          analyser.getByteTimeDomainData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const norm = (dataArray[i] - 128) / 128;
            sum += norm * norm;
          }
          const rms = Math.sqrt(sum / dataArray.length);
          setAudioLevel(Math.min(100, Math.round(rms * 280)));
          rafRef.current = window.requestAnimationFrame(updateMeter);
        };
        updateMeter();
      } catch {
        // Metering is optional; recording still proceeds
      }

      const mimeType = pickSupportedRecorderMime();
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      startTimeRef.current = performance.now();
      setElapsedSec(0);

      timerRef.current = window.setInterval(() => {
        setElapsedSec((performance.now() - startTimeRef.current) / 1000);
      }, 100);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const finalDuration = (performance.now() - startTimeRef.current) / 1000;
        stopMetering();
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;

        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 100) {
          setError('Recording was too short. Hold for at least 1 second and try again.');
          return;
        }

        if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
        const url = URL.createObjectURL(blob);
        setAudioPreviewUrl(url);
        const clipMeta = {
          blob,
          mimeType,
          label: `Microphone Clip (${formatDuration(finalDuration)})`,
          duration: finalDuration,
        };
        setLastBlob(clipMeta);
        runTranscription(clipMeta.blob, clipMeta.mimeType, clipMeta.label, clipMeta.duration);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch (err) {
      stopMetering();
      setError(
        err instanceof Error
          ? err.message
          : 'Microphone access was denied. Enable microphone permissions and try again.'
      );
      setIsRecording(false);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      setError('Audio file exceeds the 15 MB limit. Trim or compress the clip and try again.');
      return;
    }

    const mimeType = file.type || 'audio/mp3';
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioPreviewUrl(URL.createObjectURL(file));

    const clipMeta = {
      blob: file,
      mimeType,
      label: file.name,
      duration: null,
    };
    setLastBlob(clipMeta);
    runTranscription(clipMeta.blob, clipMeta.mimeType, clipMeta.label, null);
  };

  const handleCopy = async () => {
    if (!activeTranscript.trim()) return;
    try {
      await navigator.clipboard.writeText(activeTranscript);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left Microphone & Upload Column */}
      <div className="lg:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg p-5 space-y-5">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Hands-Free Audio Transcription
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Record shop-floor diagnostic notes from your microphone or upload a voice memo. Transcribed server-side via <span className="font-mono text-cyan-300">gemini-3.5-transcribe</span>.
          </p>
        </div>

        {offlineMode && (
          <div className="text-xs px-3.5 py-2.5 rounded-md bg-amber-950/30 border border-amber-800/60 text-amber-200">
            Offline Mode is active. Disable Offline Mode to run Gemini audio transcription.
          </div>
        )}

        {/* Optional Automotive Vocabulary Context Hint */}
        <div className="space-y-1.5">
          <label htmlFor="transcribe-hint" className="block text-xs font-semibold text-slate-300">
            Technical Context Hint (Optional)
          </label>
          <input
            id="transcribe-hint"
            type="text"
            value={promptHint}
            onChange={(e) => setPromptHint(e.target.value)}
            placeholder="e.g., 2015 Toyota Corolla 2ZR-FE, DTC P0335, CKP waveform"
            className="w-full px-3 py-2 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          />
        </div>

        {/* Live Recording Controls */}
        <div className="p-4 border border-[#1E293B] bg-[#0B0E17] rounded-lg space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">Microphone Input</span>
            <span className="text-sm font-mono tabular-nums text-cyan-300">
              {formatDuration(elapsedSec)}
            </span>
          </div>

          {/* Live Signal Level Bar */}
          <div className="space-y-1">
            <div className="h-2 w-full bg-[#151D2E] rounded overflow-hidden">
              <div
                className={`h-full transition-all duration-75 ${
                  isRecording ? 'bg-cyan-400' : 'bg-slate-700'
                }`}
                style={{ width: `${isRecording ? Math.max(4, audioLevel) : 0}%` }}
              />
            </div>
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>{isRecording ? 'RECORDING LIVE' : 'STANDBY'}</span>
              <span className="tabular-nums">{isRecording ? `LEVEL ${audioLevel}%` : 'IDLE'}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {!isRecording ? (
              <button
                type="button"
                disabled={offlineMode || transcribing}
                onClick={startRecording}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
              >
                <Mic className="w-4 h-4" />
                Start Recording
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-rose-50 bg-rose-600 hover:bg-rose-500 rounded-md transition-colors"
              >
                <Square className="w-3.5 h-3.5" />
                Stop & Transcribe
              </button>
            )}

            <button
              type="button"
              disabled={offlineMode || isRecording || transcribing}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium text-slate-200 bg-[#111827] border border-[#1E293B] hover:border-cyan-500/60 disabled:opacity-40 rounded-md transition-colors"
              title="Upload pre-recorded audio file"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,.webm,.wav,.mp3,.m4a,.ogg,.flac"
              onChange={handleFileUpload}
              className="hidden"
            />
          </div>
        </div>

        {/* Playback Preview & Re-Transcribe */}
        {audioPreviewUrl && lastBlob && (
          <div className="p-3.5 border border-[#1E293B] bg-[#0B0E17] rounded-md space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-mono text-slate-300 truncate">{lastBlob.label}</span>
              <button
                type="button"
                disabled={offlineMode || transcribing}
                onClick={() =>
                  runTranscription(lastBlob.blob, lastBlob.mimeType, lastBlob.label, lastBlob.duration)
                }
                className="shrink-0 inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 disabled:opacity-40"
              >
                <RotateCw className="w-3 h-3" />
                Re-transcribe
              </button>
            </div>
            <audio controls src={audioPreviewUrl} className="w-full h-9" />
          </div>
        )}
      </div>

      {/* Right Transcript Output & History Column */}
      <div className="lg:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-100">Transcript Output</h3>
            <span className="text-xs font-mono text-slate-400">gemini-3.5-transcribe</span>
          </div>
          {activeTranscript && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-300 hover:text-cyan-200 border border-[#1E293B] rounded transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div className="text-xs px-3.5 py-2.5 rounded-md bg-rose-950/30 border border-rose-800/60 text-rose-200">
              {error}
            </div>
          )}

          {transcribing ? (
            <div className="space-y-3 py-6">
              <div className="text-xs font-mono text-cyan-400">
                Transcribing audio with gemini-3.5-transcribe...
              </div>
              <div className="h-4 bg-[#151D2E] rounded w-3/4 animate-pulse" />
              <div className="h-4 bg-[#151D2E] rounded w-full animate-pulse" />
              <div className="h-4 bg-[#151D2E] rounded w-2/3 animate-pulse" />
            </div>
          ) : (
            <div className="space-y-3">
              <textarea
                value={activeTranscript}
                onChange={(e) => setActiveTranscript(e.target.value)}
                rows={6}
                placeholder="Record a voice note or upload an audio file to inspect and edit the transcript here..."
                className="w-full p-3.5 text-sm bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 leading-relaxed"
              />

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!activeTranscript.trim()}
                  onClick={() => onSendToChat(activeTranscript.trim())}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
                >
                  Send to Gemini Chat
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={!activeTranscript.trim()}
                  onClick={() => onSendToRagQa(activeTranscript.trim())}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-40 rounded-md transition-colors"
                >
                  Ask in Grounded RAG Q&A
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                {activeTranscript && (
                  <button
                    type="button"
                    onClick={() => setActiveTranscript('')}
                    className="ml-auto inline-flex items-center gap-1 text-xs text-slate-400 hover:text-rose-300 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Session Transcript History */}
          {history.length > 0 && (
            <div className="pt-4 border-t border-[#1E293B] space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-300">
                Session Transcripts ({history.length})
              </h4>
              <div className="divide-y divide-[#1E293B] border border-[#1E293B] bg-[#0B0E17] rounded-md max-h-60 overflow-y-auto">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTranscript(item.transcript)}
                    className="w-full text-left px-3.5 py-2.5 hover:bg-[#151D2E] transition-colors space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                      <span className="truncate text-cyan-300">{item.sourceLabel}</span>
                      <span className="shrink-0 tabular-nums">
                        {new Date(item.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 line-clamp-2">{item.transcript}</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
