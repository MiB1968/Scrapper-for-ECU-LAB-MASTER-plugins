import type { Content } from '@google/genai';
import { createGeminiClient } from './geminiClient';

export const ALLOWED_CHAT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export type AllowedChatModel = (typeof ALLOWED_CHAT_MODELS)[number];

export const DEFAULT_CHAT_SYSTEM_INSTRUCTION =
  'You are the AutoElectric Lab Pro Master Automotive Electrical Diagnostic Specialist. Provide accurate, shop-floor-ready electrical troubleshooting guidance, oscilloscope testing workflows, sensor theory, and circuit testing procedures. Enforce a strict zero-fabrication discipline: never invent vehicle-specific pin numbers, wire colors, or factory resistance/voltage specs unless the user explicitly provides them—clearly note when OEM factory service data must be verified before condemning a module or component.';

export interface ChatHistoryTurn {
  role: 'user' | 'model';
  text: string;
}

export interface MultiTurnChatRequest {
  model: AllowedChatModel;
  message: string;
  history: ChatHistoryTurn[];
  systemInstruction?: string;
}

export interface MultiTurnChatResponse {
  reply: string;
  model: AllowedChatModel;
  timestamp: string;
}

export function isAllowedChatModel(value: unknown): value is AllowedChatModel {
  return typeof value === 'string' && (ALLOWED_CHAT_MODELS as readonly string[]).includes(value);
}

/**
 * Multi-turn Gemini chat preserving full conversation history and systemInstruction.
 * Uses free-tier Gemini models (gemini-4-hydrogen, gemini-3.1-flash-lite) via ai.chats.create.
 */
export async function runMultiTurnChat(
  params: MultiTurnChatRequest
): Promise<MultiTurnChatResponse> {
  const ai = createGeminiClient();

  const sanitizedHistory: Content[] = params.history
    .filter(
      (turn) =>
        (turn.role === 'user' || turn.role === 'model') &&
        typeof turn.text === 'string' &&
        turn.text.trim().length > 0
    )
    .slice(-40)
    .map((turn) => ({
      role: turn.role,
      parts: [{ text: turn.text.trim() }],
    }));

  const systemInstruction =
    params.systemInstruction && params.systemInstruction.trim().length > 0
      ? params.systemInstruction.trim().slice(0, 4000)
      : DEFAULT_CHAT_SYSTEM_INSTRUCTION;

  const chat = ai.chats.create({
    model: params.model,
    history: sanitizedHistory,
    config: {
      systemInstruction,
    },
  });

  const response = await chat.sendMessage({
    message: params.message.trim(),
  });

  const reply = response.text?.trim();
  if (!reply) {
    throw new Error('Gemini returned an empty response for this chat turn.');
  }

  return {
    reply,
    model: params.model,
    timestamp: new Date().toISOString(),
  };
}

const SUPPORTED_AUDIO_MIME_MAP: Record<string, string> = {
  'audio/webm': 'audio/webm',
  'audio/mp3': 'audio/mp3',
  'audio/mpeg': 'audio/mp3',
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/ogg': 'audio/ogg',
  'audio/mp4': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/aac': 'audio/aac',
  'audio/flac': 'audio/flac',
};

export function normalizeAudioMimeType(rawMime: string): string | null {
  const baseMime = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  return SUPPORTED_AUDIO_MIME_MAP[baseMime] ?? null;
}

export interface AudioTranscribeRequest {
  audioBase64: string;
  mimeType: string;
  promptHint?: string;
}

export interface AudioTranscribeResponse {
  transcript: string;
  model: 'gemini-3.5-transcribe';
  mimeType: string;
  timestamp: string;
}

/**
 * Transcribe pre-recorded microphone or uploaded audio using gemini-3.5-transcribe.
 */
export async function transcribeAudio(
  params: AudioTranscribeRequest
): Promise<AudioTranscribeResponse> {
  const normalizedMime = normalizeAudioMimeType(params.mimeType);
  if (!normalizedMime) {
    const err = new Error(
      `Unsupported audio MIME type "${params.mimeType}". Supported formats: webm, wav, mp3, ogg, mp4/m4a, aac, flac.`
    ) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const cleanedBase64 = params.audioBase64
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s+/g, '');

  if (!cleanedBase64 || cleanedBase64.length < 32) {
    const err = new Error('Recorded audio payload is empty or too short to transcribe.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const ai = createGeminiClient();
  const instructionText =
    params.promptHint && params.promptHint.trim().length > 0
      ? `Transcribe this audio accurately. Context hint: ${params.promptHint.trim().slice(0, 300)}. Preserve automotive technical terms, OBD-II DTC codes, engine codes, pin identifiers, and electrical units.`
      : 'Transcribe this audio accurately. Preserve automotive technical terms, OBD-II DTC codes (e.g., P0335), engine codes, ECU pin identifiers, and electrical units (V, mV, Ohm, kOhm, Hz, ms). Output only the clean transcript.';

  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: normalizedMime,
            data: cleanedBase64,
          },
        },
        {
          text: instructionText,
        },
      ],
    },
  });

  const transcript = response.text?.trim() ?? '';
  if (!transcript) {
    throw new Error('No speech could be transcribed from the provided audio recording.');
  }

  return {
    transcript,
    model: 'gemini-3.5-transcribe',
    mimeType: normalizedMime,
    timestamp: new Date().toISOString(),
  };
}
