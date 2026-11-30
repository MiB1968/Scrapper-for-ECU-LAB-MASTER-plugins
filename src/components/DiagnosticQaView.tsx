import { BookOpen, MessageSquare, Mic, Send } from 'lucide-react';
import React, { useState } from 'react';
import type { DiagnosticQaResponse } from '../types/automotive';
import { AudioTranscribePanel } from './AudioTranscribePanel';
import { GeminiChatPanel } from './GeminiChatPanel';

type DiagnosticSubTab = 'rag_qa' | 'gemini_chat' | 'audio_transcribe';

interface DiagnosticQaViewProps {
  offlineMode: boolean;
  onJumpToRecord: (recordId: string) => void;
}

const DIAGNOSTIC_PRESETS = [
  'What is the normal CKP sensor waveform for Toyota 2ZR-FE?',
  'What voltage should I measure on Toyota 2ZR-FE ECU power and ground pins?',
  'What is the resistance specification of the 2ZR-FE fuel injector and CKP sensor?',
  'What are the expected oscilloscope settings for High-Speed CAN bus and injector flyback?',
  'What are the possible causes of DTC P0335 and P0171?',
  'How do I test ECU power and ground circuits using a digital multimeter?',
  'What is the correct ECU power and ground configuration for Honda Civic R18Z1?',
  'What is the CKP air gap spec for a 2026 Bugatti Tourbillon V16? (Zero-fabrication test)',
];

export const DiagnosticQaView: React.FC<DiagnosticQaViewProps> = ({
  offlineMode,
  onJumpToRecord,
}) => {
  const [activeTab, setActiveTab] = useState<DiagnosticSubTab>('rag_qa');
  const [chatDraft, setChatDraft] = useState<string | null>(null);

  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'local'>('hybrid');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<DiagnosticQaResponse | null>(null);
  const [lastAsked, setLastAsked] = useState<string | null>(null);

  const askQuestion = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    setLastAsked(trimmed);
    try {
      const res = await fetch('/api/qa/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: trimmed,
          mode: offlineMode ? 'local' : mode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Diagnostic query failed.');
      }
      setResponse(data as DiagnosticQaResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process diagnostic query.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    askQuestion(question);
  };

  const handleSendTranscriptToChat = (transcript: string) => {
    setChatDraft(transcript);
    setActiveTab('gemini_chat');
  };

  const handleSendTranscriptToRagQa = (transcript: string) => {
    setQuestion(transcript);
    setActiveTab('rag_qa');
  };

  return (
    <div className="space-y-5">
      {/* Sub-workspace Navigation Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#1E293B] pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('rag_qa')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors ${
            activeTab === 'rag_qa'
              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
              : 'bg-[#111827] border-[#1E293B] text-slate-400 hover:text-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          Grounded RAG Q&A
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('gemini_chat')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors ${
            activeTab === 'gemini_chat'
              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
              : 'bg-[#111827] border-[#1E293B] text-slate-400 hover:text-slate-200'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          Gemini Diagnostic Chat
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('audio_transcribe')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors ${
            activeTab === 'audio_transcribe'
              ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
              : 'bg-[#111827] border-[#1E293B] text-slate-400 hover:text-slate-200'
          }`}
        >
          <Mic className="w-3.5 h-3.5" />
          Audio Transcription
        </button>
      </div>

      {/* Tab 1: Grounded RAG Q&A */}
      {activeTab === 'rag_qa' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Query & Presets Column */}
          <div className="lg:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg p-5 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-100">
                Grounded Diagnostic Assistant (Local RAG + Gemini)
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Prioritizes vehicle-specific OEM verified records over generic references. Refuses to fabricate missing measurements when no verified specification exists.
              </p>
            </div>

            {/* Retrieval Mode Toggle */}
            <div className="flex items-center justify-between gap-2 border border-[#1E293B] bg-[#0B0E17] rounded-md p-1">
              <button
                type="button"
                disabled={offlineMode}
                onClick={() => setMode('hybrid')}
                className={`flex-1 py-1.5 px-2.5 text-xs font-medium rounded transition-colors ${
                  !offlineMode && mode === 'hybrid'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200 disabled:opacity-40'
                }`}
              >
                Hybrid (Local RAG + Gemini)
              </button>
              <button
                type="button"
                onClick={() => setMode('local')}
                className={`flex-1 py-1.5 px-2.5 text-xs font-medium rounded transition-colors ${
                  offlineMode || mode === 'local'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Strict Offline Local RAG
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={3}
                placeholder="Ask a technical question (e.g., What voltage should I measure on 2ZR-FE pin A24-20 and B31-68?)"
                className="w-full p-3 text-sm bg-[#0B0E17] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={loading || question.trim().length < 3}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                {loading ? 'Searching Verified Records...' : 'Ask Diagnostic Assistant'}
              </button>
            </form>

            <div className="pt-3 border-t border-[#1E293B] space-y-2">
              <h3 className="text-xs font-semibold text-slate-300">Shop-Floor Benchmark Questions</h3>
              <div className="space-y-1.5">
                {DIAGNOSTIC_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setQuestion(preset);
                      askQuestion(preset);
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 hover:text-cyan-200 transition-colors"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right Grounded Response & Provenance Column */}
          <div className="lg:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">Verified Diagnostic Output</h3>
              {response && (
                <div className="text-xs font-mono text-slate-400">
                  <span>
                    {response.mode_used === 'hybrid_gemini' ? 'Hybrid Gemini 4 Hydrogen' : 'Local Deterministic RAG'}
                  </span>
                  <span className="mx-2 text-slate-600">·</span>
                  <span className={response.verified_spec_found ? 'text-emerald-400' : 'text-amber-400'}>
                    {response.verified_spec_found ? 'Spec Verified' : 'No Verified Spec Found'}
                  </span>
                </div>
              )}
            </div>

            <div className="p-5 space-y-5">
              {error && (
                <div className="text-xs px-3.5 py-2.5 rounded-md bg-rose-950/30 border border-rose-800/60 text-rose-200">
                  {error}
                </div>
              )}

              {loading ? (
                <div className="space-y-3 py-4">
                  <div className="h-4 bg-[#151D2E] rounded w-3/4 animate-pulse" />
                  <div className="h-4 bg-[#151D2E] rounded w-full animate-pulse" />
                  <div className="h-4 bg-[#151D2E] rounded w-5/6 animate-pulse" />
                </div>
              ) : !response ? (
                <div className="py-12 text-center space-y-2">
                  <p className="text-sm text-slate-300">
                    Select a benchmark question on the left or ask about any ECU pinout, sensor resistance, waveform, or DTC.
                  </p>
                  <p className="text-xs text-slate-500">
                    All answers cite exact SQLite record IDs and preserve OEM vs. generic provenance.
                  </p>
                </div>
              ) : (
                <>
                  {lastAsked && (
                    <div className="text-xs text-slate-400 pb-3 border-b border-[#1E293B]">
                      <span className="text-slate-500">Query: </span>
                      <span className="text-slate-200 font-medium">{lastAsked}</span>
                    </div>
                  )}

                  {response.notice && (
                    <div className="text-xs px-3.5 py-2 rounded-md bg-amber-950/30 border border-amber-800/60 text-amber-200">
                      {response.notice}
                    </div>
                  )}

                  <div className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed font-sans">
                    {response.answer}
                  </div>

                  {/* Cited Source Records */}
                  {response.citations.length > 0 && (
                    <div className="pt-4 border-t border-[#1E293B] space-y-2.5">
                      <h4 className="text-xs font-semibold text-slate-300">
                        Retrieved Provenance Records ({response.citations.length})
                      </h4>
                      <div className="divide-y divide-[#1E293B] border border-[#1E293B] bg-[#0B0E17] rounded-md">
                        {response.citations.map((cit) => (
                          <button
                            key={cit.record_id}
                            type="button"
                            onClick={() => onJumpToRecord(cit.record_id)}
                            className="w-full text-left px-3.5 py-2.5 hover:bg-[#151D2E] transition-colors flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <div className="text-xs font-medium text-cyan-300">{cit.title}</div>
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {cit.record_id} · {cit.vehicle} · {cit.source_tier} · {cit.verification_status}
                              </div>
                            </div>
                            <span className="text-xs font-mono tabular-nums text-slate-400">
                              score {cit.relevance_score}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Multi-Turn Gemini Diagnostic Chat */}
      {activeTab === 'gemini_chat' && (
        <GeminiChatPanel
          offlineMode={offlineMode}
          incomingDraft={chatDraft}
          onDraftConsumed={() => setChatDraft(null)}
        />
      )}

      {/* Tab 3: Audio Transcription (gemini-3.5-transcribe) */}
      {activeTab === 'audio_transcribe' && (
        <AudioTranscribePanel
          offlineMode={offlineMode}
          onSendToChat={handleSendTranscriptToChat}
          onSendToRagQa={handleSendTranscriptToRagQa}
        />
      )}
    </div>
  );
};
