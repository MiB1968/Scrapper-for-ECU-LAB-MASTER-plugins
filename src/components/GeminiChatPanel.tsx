import { Check, Copy, Mic, RotateCcw, Send, Square, Trash2 } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

type ChatModelId = 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  model?: ChatModelId;
  timestamp: string;
}

interface PersonaPreset {
  id: string;
  label: string;
  summary: string;
  instruction: string;
}

const CHAT_MODELS: Array<{ id: ChatModelId; label: string; subtitle: string }> = [
  {
    id: 'gemini-4-hydrogen',
    label: 'gemini-4-hydrogen',
    subtitle: 'General diagnostic reasoning & circuit analysis',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'gemini-3.1-flash-lite',
    subtitle: 'Fast shop-floor lookups & rapid Q&A',
  },
];

const PERSONA_PRESETS: PersonaPreset[] = [
  {
    id: 'master_diag',
    label: 'Master Electrical Diagnostician',
    summary: 'Step-by-step circuit isolation & zero-fabrication discipline',
    instruction:
      'You are the AutoElectric Lab Pro Master Automotive Electrical Diagnostic Specialist. Provide accurate, shop-floor-ready electrical troubleshooting guidance, voltage-drop testing workflows, sensor theory, and circuit isolation procedures. Enforce strict zero-fabrication discipline: never invent vehicle-specific pin numbers, wire colors, or factory resistance/voltage specifications unless the user supplies them—explicitly note when factory OEM service data must be verified.',
  },
  {
    id: 'scope_analyst',
    label: 'Oscilloscope Waveform Analyst',
    summary: 'Time-base, trigger setup & signal integrity interpretation',
    instruction:
      'You are an automotive oscilloscope diagnostic engineer specializing in CKP/CMP inductive and Hall-effect patterns, CAN/LIN differential bus integrity, injector current ramping, and ignition primary/secondary waveforms. Recommend exact probe attenuation, coupling (AC/DC), trigger edge, and diagnostic checks to confirm signal anomalies without fabricating vehicle-specific OEM tolerance numbers.',
  },
  {
    id: 'ecu_pinout',
    label: 'ECU Pinout & Network Engineer',
    summary: 'Power/ground integrity, 5V reference rails & bus termination',
    instruction:
      'You are an automotive ECU hardware and multiplex network engineer. Help technicians verify ECU wake-up rails, loaded power/ground voltage drops, 5V sensor reference pull-downs, and 60-ohm CAN bus termination resistance safely without back-probing damage. Always highlight where OEM wiring diagrams are mandatory before probing specific pins.',
  },
  {
    id: 'spec_auditor',
    label: 'Zero-Fabrication Spec Auditor',
    summary: 'Strict provenance & measurement condition verification',
    instruction:
      'You are a strict automotive technical specification auditor. Challenge assumptions, verify test conditions (KOEO vs KOER, ambient temperature, disconnected vs loaded circuit), flag placeholder or unverified figures, and help technicians structure clean Draft 2020-12 evidence notes.',
  },
];

const STARTER_PROMPTS = [
  'Walk me through a loaded voltage-drop test on an ECU main ground circuit using a DMM.',
  'How do I tell a shorted 5V reference wire from a failed 3-wire Hall-effect sensor?',
  'What oscilloscope settings should I start with to capture a High-Speed CAN-H / CAN-L pair?',
  'Explain how to diagnose an intermittent P0335 crankshaft sensor dropout without throwing parts.',
];

interface GeminiChatPanelProps {
  offlineMode: boolean;
  incomingDraft?: string | null;
  onDraftConsumed?: () => void;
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
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

export const GeminiChatPanel: React.FC<GeminiChatPanelProps> = ({
  offlineMode,
  incomingDraft,
  onDraftConsumed,
}) => {
  const [model, setModel] = useState<ChatModelId>('gemini-4-hydrogen');
  const [personaId, setPersonaId] = useState<string>(PERSONA_PRESETS[0].id);
  const [systemInstruction, setSystemInstruction] = useState<string>(PERSONA_PRESETS[0].instruction);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Inline voice dictation state
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (incomingDraft && incomingDraft.trim()) {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${incomingDraft.trim()}` : incomingDraft.trim()));
      onDraftConsumed?.();
    }
  }, [incomingDraft, onDraftConsumed]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const handleSelectPersona = (preset: PersonaPreset) => {
    setPersonaId(preset.id);
    setSystemInstruction(preset.instruction);
  };

  const sendMessage = async (overrideText?: string) => {
    const trimmed = (overrideText ?? input).trim();
    if (!trimmed || sending || offlineMode) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
    };

    const historyPayload = messages.map((m) => ({ role: m.role, text: m.text }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSending(true);
    setError(null);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          message: trimmed,
          history: historyPayload,
          systemInstruction,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gemini chat request failed.');
      }

      const modelMsg: ChatMessage = {
        id: `model-${Date.now()}`,
        role: 'model',
        text: data.reply,
        model: data.model,
        timestamp: data.timestamp || new Date().toISOString(),
      };
      setMessages((prev) => [...prev, modelMsg]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send chat message.');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const toggleVoiceDictation = async () => {
    if (offlineMode) return;
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    setError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone recording is not supported in this browser.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = pickSupportedRecorderMime();
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 100) return;

        setIsTranscribing(true);
        try {
          const audioBase64 = await blobToBase64(blob);
          const res = await fetch('/api/ai/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64, mimeType }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'Voice transcription failed.');
          }
          if (data.transcript) {
            setInput((prev) =>
              prev.trim() ? `${prev.trim()} ${data.transcript.trim()}` : data.transcript.trim()
            );
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to transcribe audio.');
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Microphone access denied. Allow microphone permissions and try again.'
      );
      setIsRecording(false);
    }
  };

  const resetInstruction = () => {
    const active = PERSONA_PRESETS.find((p) => p.id === personaId) ?? PERSONA_PRESETS[0];
    setSystemInstruction(active.instruction);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left Configuration Column */}
      <div className="lg:col-span-4 border border-[#1E293B] bg-[#111827] rounded-lg p-5 space-y-5">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">Gemini Diagnostic Chat</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Multi-turn conversation thread with persistent context history and customizable automotive diagnostic system instructions.
          </p>
        </div>

        {/* Model Selector */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-slate-300">Gemini Model</label>
          <div className="space-y-1.5">
            {CHAT_MODELS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setModel(m.id)}
                className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors ${
                  model === m.id
                    ? 'bg-cyan-500/15 border-cyan-500/60 text-cyan-200'
                    : 'bg-[#0B0E17] border-[#1E293B] text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-mono font-semibold">{m.label}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">{m.subtitle}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Persona / System Instruction */}
        <div className="space-y-2 pt-3 border-t border-[#1E293B]">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-300">Diagnostic Role Preset</label>
            <button
              type="button"
              onClick={resetInstruction}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-cyan-300 transition-colors"
              title="Reset system instruction to selected preset"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {PERSONA_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPersona(preset)}
                className={`w-full text-left px-3 py-2 rounded-md border transition-colors ${
                  personaId === preset.id
                    ? 'bg-cyan-500/10 border-cyan-500/50 text-cyan-200'
                    : 'bg-[#0B0E17] border-[#1E293B] text-slate-300 hover:border-slate-600'
                }`}
              >
                <div className="text-xs font-medium">{preset.label}</div>
                <div className="text-[11px] text-slate-500">{preset.summary}</div>
              </button>
            ))}
          </div>

          <div className="pt-2 space-y-1.5">
            <label htmlFor="chat-system-instruction" className="block text-[11px] font-mono text-slate-400">
              systemInstruction
            </label>
            <textarea
              id="chat-system-instruction"
              value={systemInstruction}
              onChange={(e) => setSystemInstruction(e.target.value)}
              rows={4}
              className="w-full p-2.5 text-xs bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 leading-relaxed"
            />
          </div>
        </div>
      </div>

      {/* Right Scrollable Multi-Turn Thread Column */}
      <div className="lg:col-span-8 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden flex flex-col">
        <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-100">Conversation Thread</h3>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {model} · {messages.length} {messages.length === 1 ? 'message' : 'messages'}
            </span>
          </div>
          <button
            type="button"
            disabled={messages.length === 0 || sending}
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-400 hover:text-rose-300 disabled:opacity-40 border border-[#1E293B] hover:border-rose-800/60 rounded transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Thread
          </button>
        </div>

        {offlineMode && (
          <div className="mx-5 mt-4 text-xs px-3.5 py-2.5 rounded-md bg-amber-950/30 border border-amber-800/60 text-amber-200">
            Offline Mode is enabled. Disable Offline Mode in the top bar to use live Gemini Chat.
          </div>
        )}

        {error && (
          <div className="mx-5 mt-4 text-xs px-3.5 py-2.5 rounded-md bg-rose-950/30 border border-rose-800/60 text-rose-200">
            {error}
          </div>
        )}

        {/* Scrollable Message List */}
        <div className="h-[460px] overflow-y-auto p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col justify-center items-center text-center max-w-lg mx-auto space-y-4">
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-slate-200">
                  Start a multi-turn automotive diagnostic session
                </p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Ask follow-up questions across turns—the assistant remembers earlier symptoms, measurements, and test results in this thread.
                </p>
              </div>
              <div className="w-full grid grid-cols-1 gap-1.5 text-left">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={offlineMode || sending}
                    onClick={() => sendMessage(prompt)}
                    className="w-full px-3 py-2 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 hover:text-cyan-200 disabled:opacity-40 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-lg px-4 py-3 border ${
                        isUser
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-slate-100'
                          : 'bg-[#0B0E17] border-[#1E293B] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-4 mb-1.5 text-[11px] font-mono text-slate-400">
                        <span>{isUser ? 'Technician' : msg.model ?? model}</span>
                        <div className="flex items-center gap-2">
                          <span className="tabular-nums">
                            {new Date(msg.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.text)}
                            className="text-slate-500 hover:text-cyan-300 transition-colors"
                            title="Copy message"
                          >
                            {copiedId === msg.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                      <div className="text-sm whitespace-pre-wrap leading-relaxed font-sans">
                        {msg.text}
                      </div>
                    </div>
                  </div>
                );
              })}

              {sending && (
                <div className="flex items-start">
                  <div className="max-w-[80%] rounded-lg px-4 py-3 border border-[#1E293B] bg-[#0B0E17] space-y-2 w-72">
                    <div className="text-[11px] font-mono text-cyan-400">
                      {model} · generating response...
                    </div>
                    <div className="h-3 bg-[#151D2E] rounded w-full animate-pulse" />
                    <div className="h-3 bg-[#151D2E] rounded w-4/5 animate-pulse" />
                  </div>
                </div>
              )}
              <div ref={threadEndRef} />
            </>
          )}
        </div>

        {/* Composer */}
        <div className="p-4 border-t border-[#1E293B] bg-[#0B0E17]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="flex items-end gap-2.5"
          >
            <button
              type="button"
              disabled={offlineMode || sending || isTranscribing}
              onClick={toggleVoiceDictation}
              className={`shrink-0 h-10 px-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium rounded-md border transition-colors ${
                isRecording
                  ? 'bg-rose-500/20 border-rose-500 text-rose-200'
                  : 'bg-[#111827] border-[#1E293B] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-40'
              }`}
              title={isRecording ? 'Stop recording and transcribe' : 'Dictate message via microphone'}
            >
              {isRecording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">
                {isRecording ? 'Stop' : isTranscribing ? 'Transcribing...' : 'Dictate'}
              </span>
            </button>

            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
              disabled={offlineMode}
              placeholder={
                offlineMode
                  ? 'Offline Mode active — disable to chat with Gemini'
                  : 'Ask a follow-up question or describe test readings... (Enter to send, Shift+Enter for new line)'
              }
              className="flex-1 p-2.5 text-sm bg-[#111827] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 resize-none disabled:opacity-50"
            />

            <button
              type="submit"
              disabled={offlineMode || sending || !input.trim()}
              className="shrink-0 h-10 px-4 inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
