import { GoogleGenAI } from '@google/genai';

export interface FormattedGeminiError {
  status: number;
  message: string;
  code?: string;
}

/**
 * Shared server-side Gemini client configured with required User-Agent telemetry header.
 * Never import or instantiate GoogleGenAI in client/browser code.
 */
export function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server. Add or select an API key in Settings > Secrets.'
    ) as Error & { status?: number; code?: string };
    err.status = 503;
    err.code = 'MISSING_API_KEY';
    throw err;
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

/**
 * Normalize upstream @google/genai errors into clear, actionable HTTP responses.
 * Never masks errors with simulated or fallback outputs.
 */
export function formatGeminiError(err: unknown): FormattedGeminiError {
  if (err && typeof err === 'object') {
    const e = err as {
      status?: number;
      statusCode?: number;
      code?: string | number;
      message?: string;
    };
    const rawMsg = typeof e.message === 'string' ? e.message : 'Gemini API request failed.';
    const upper = rawMsg.toUpperCase();
    const numericStatus =
      typeof e.status === 'number'
        ? e.status
        : typeof e.statusCode === 'number'
          ? e.statusCode
          : typeof e.code === 'number'
            ? e.code
            : undefined;

    if (e.code === 'MISSING_API_KEY') {
      return { status: 503, message: rawMsg, code: 'MISSING_API_KEY' };
    }

    if (
      numericStatus === 403 ||
      upper.includes('PERMISSION_DENIED') ||
      upper.includes('API_KEY_INVALID') ||
      upper.includes('API KEY NOT VALID')
    ) {
      return {
        status: numericStatus === 403 ? 403 : 400,
        code: 'API_KEY_ERROR',
        message:
          'Gemini API rejected the configured key. Please verify or select a valid API key in Settings > Secrets.',
      };
    }

    if (numericStatus === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
      return {
        status: 429,
        code: 'RESOURCE_EXHAUSTED',
        message:
          'Gemini API rate limit or quota exceeded. Wait a moment and retry, or select a billing-enabled API key in Settings > Secrets for higher quota.',
      };
    }

    if (numericStatus === 404 || upper.includes('NOT_FOUND')) {
      return {
        status: 404,
        code: 'MODEL_NOT_FOUND',
        message: `Requested Gemini model is unavailable or unsupported (${rawMsg}).`,
      };
    }

    if (numericStatus && numericStatus >= 400 && numericStatus < 600) {
      return {
        status: numericStatus,
        message: rawMsg,
      };
    }

    return {
      status: 502,
      message: rawMsg,
    };
  }

  return {
    status: 500,
    message: 'Unexpected error while communicating with Gemini API.',
  };
}
