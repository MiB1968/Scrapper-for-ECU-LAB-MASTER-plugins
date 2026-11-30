import { GoogleGenAI } from '@google/genai';
import type { AutomotiveRecord, DiagnosticQaResponse, RagChunk } from '../types/automotive';
import { getAllRagChunks, getOfflineMode, getRecordById } from './database';

const STOP_WORDS = new Set([
  'the', 'is', 'are', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'at', 'with', 'this',
  'that', 'what', 'how', 'do', 'i', 'should', 'my', 'me', 'be', 'it', 'and', 'or', 'using',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\-+._]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

interface RankedMatch {
  record: AutomotiveRecord;
  chunk: RagChunk;
  score: number;
}

/**
 * Vehicle-first local retrieval engine prioritizing OEM verified specs over generic guidance.
 */
export function retrieveVerifiedRecords(query: string, topK = 5): RankedMatch[] {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const chunks = getAllRagChunks();
  const scoredByRecord = new Map<string, RankedMatch>();

  for (const chunk of chunks) {
    const haystack = `${chunk.content} ${chunk.keywords.join(' ')} ${chunk.vehicle_key}`.toLowerCase();
    let score = 0;

    for (const token of queryTokens) {
      if (chunk.keywords.some((k) => k === token || k.includes(token))) {
        score += 3.5;
      } else if (haystack.includes(token)) {
        score += 1.6;
      }
    }

    if (score === 0) continue;

    // Prioritize vehicle-specific verified OEM data over generic references
    if (chunk.source_tier === 'oem_verified') score *= 1.35;
    else if (chunk.source_tier === 'aftermarket_reference') score *= 1.15;
    else if (chunk.source_tier === 'generic_guidance') score *= 0.95;

    if (chunk.verification_status === 'verified') score *= 1.2;
    if (!chunk.vehicle_key.toLowerCase().startsWith('generic')) {
      score *= 1.1;
    }

    const existing = scoredByRecord.get(chunk.record_id);
    if (!existing || score > existing.score) {
      const record = getRecordById(chunk.record_id);
      if (record) {
        scoredByRecord.set(chunk.record_id, { record, chunk, score });
      }
    }
  }

  return Array.from(scoredByRecord.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function buildDeterministicLocalAnswer(query: string, matches: RankedMatch[]): string {
  if (matches.length === 0) {
    return `No verified specification was found in the local automotive knowledge base for "${query}". Add an authorized OEM or public reference source in the Scraper Queue before making electrical measurements or condemning components.`;
  }

  const lines: string[] = [];
  const primary = matches[0].record;
  const vehLabel = [
    primary.vehicle.manufacturer,
    primary.vehicle.model,
    primary.vehicle.engine_code,
  ]
    .filter(Boolean)
    .join(' ') || 'Universal / Generic Reference';

  lines.push(
    `Verified Knowledge Base Match — ${primary.component.name ?? primary.record_id} (${vehLabel}) [${primary.record_id} · ${primary.source.source_tier}]`
  );

  const specs = primary.technical_specifications;
  const specBullets: string[] = [];
  if (specs.operating_voltage) specBullets.push(`• Operating Voltage: ${specs.operating_voltage}`);
  if (specs.reference_voltage) specBullets.push(`• Reference Voltage: ${specs.reference_voltage}`);
  if (specs.resistance) specBullets.push(`• Resistance: ${specs.resistance}`);
  if (specs.signal_voltage) specBullets.push(`• Signal Voltage: ${specs.signal_voltage}`);
  if (specs.frequency) specBullets.push(`• Frequency: ${specs.frequency}`);
  if (specs.duty_cycle) specBullets.push(`• Duty Cycle: ${specs.duty_cycle}`);
  if (specs.measurement_conditions) specBullets.push(`• Test Conditions: ${specs.measurement_conditions}`);

  if (specBullets.length > 0) {
    lines.push('\nKey Electrical Specifications:\n' + specBullets.join('\n'));
  }

  if (primary.waveform_profile) {
    const wp = primary.waveform_profile;
    lines.push(
      `\nOscilloscope Reference Settings:\n• Voltage Scale: ${wp.voltage_scale ?? 'Not specified'} | Time Base: ${wp.time_base ?? 'Not specified'} | Trigger: ${wp.trigger_edge ?? 'Standard'}\n• Expected Amplitude: ${wp.expected_amplitude ?? 'Not specified'}\n• Normal Signature: ${wp.normal_waveform_description}`
    );
  }

  if (primary.pin_configuration.length > 0) {
    const pinLines = primary.pin_configuration
      .slice(0, 6)
      .map(
        (p) =>
          `• ${p.connector_id ? `${p.connector_id}-` : ''}${p.pin_number ?? p.pin ?? '?'} (${p.terminal_id ?? p.terminal ?? 'Pin'}): ${p.function} — Expected: ${p.expected_voltage_koeo ?? p.expected_voltage ?? 'See OEM chart'}`
      );
    lines.push('\nRelevant Connector Pins:\n' + pinLines.join('\n'));
  }

  if (primary.dtc_details) {
    lines.push(
      `\nDTC ${primary.dtc_details.obd2_code} — ${primary.dtc_details.description}\nPossible Causes:\n` +
        primary.dtc_details.possible_causes.map((c) => `• ${c}`).join('\n')
    );
  }

  if (primary.diagnostic_procedure.length > 0) {
    lines.push(
      '\nVerified Diagnostic Procedure:\n' +
        primary.diagnostic_procedure.map((step, i) => `${i + 1}. ${step}`).join('\n')
    );
  }

  lines.push(
    `\nProvenance: ${primary.source.source_name ?? 'Local Knowledge Base'} (${primary.source.document_title ?? primary.record_id}).`
  );

  return lines.join('\n');
}

export async function answerDiagnosticQuestion(params: {
  question: string;
  mode: 'hybrid' | 'local';
}): Promise<DiagnosticQaResponse> {
  const question = params.question.trim();
  const matches = retrieveVerifiedRecords(question, 5);

  const citations = matches.map((m) => ({
    record_id: m.record.record_id,
    record_type: m.record.record_type,
    title: m.record.component.name ?? m.record.record_id,
    vehicle:
      [m.record.vehicle.manufacturer, m.record.vehicle.model, m.record.vehicle.engine_code]
        .filter(Boolean)
        .join(' ') || 'Generic Automotive Reference',
    source_name: m.record.source.source_name,
    source_tier: m.record.source.source_tier,
    verification_status: m.record.data_quality.verification_status,
    relevance_score: Number(m.score.toFixed(2)),
  }));

  // Strict zero-fabrication threshold: if nothing meaningfully matches, refuse to guess
  if (matches.length === 0 || matches[0].score < 3.0) {
    return {
      answer:
        'No verified automotive specification was found in the local knowledge base matching this query. To protect vehicle electronics, AutoElectric Lab Pro will not estimate pin voltages, resistance tolerances, or waveform timings. Please ingest an authorized technical reference via the Scraper Queue.',
      mode_used: 'local_deterministic',
      verified_spec_found: false,
      citations,
    };
  }

  const isOffline = getOfflineMode();
  if (params.mode === 'local' || isOffline) {
    return {
      answer: buildDeterministicLocalAnswer(question, matches),
      mode_used: 'local_deterministic',
      verified_spec_found: true,
      notice: isOffline
        ? 'Offline Mode is active — answered strictly from local SQLite RAG chunks.'
        : undefined,
      citations,
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      answer: buildDeterministicLocalAnswer(question, matches),
      mode_used: 'local_deterministic',
      verified_spec_found: true,
      notice:
        'Gemini synthesis is unavailable because GEMINI_API_KEY is not configured in server secrets. Showing deterministic local RAG retrieval instead.',
      citations,
    };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const contextPayload = matches.map((m) => ({
      record_id: m.record.record_id,
      record_type: m.record.record_type,
      source_tier: m.record.source.source_tier,
      verification_status: m.record.data_quality.verification_status,
      vehicle: m.record.vehicle,
      component: m.record.component,
      technical_specifications: m.record.technical_specifications,
      waveform_profile: m.record.waveform_profile ?? null,
      dtc_details: m.record.dtc_details ?? null,
      pin_configuration: m.record.pin_configuration.slice(0, 14),
      diagnostic_procedure: m.record.diagnostic_procedure,
      expected_measurements: m.record.expected_measurements,
      source: m.record.source,
    }));

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Technician Question: ${question}\n\nVerified Local Automotive Knowledge Base Records (JSON):\n${JSON.stringify(contextPayload, null, 2)}`,
      config: {
        systemInstruction:
          'You are the AutoElectric Lab Pro Grounded Diagnostic Assistant. Answer the technician strictly and exclusively using the provided JSON records from the local automotive knowledge base. Rules: (1) NEVER fabricate or guess any pin number, voltage, resistance, oscilloscope scale, or specification not explicitly present in the provided JSON. (2) Prioritize oem_verified vehicle-specific records over aftermarket_reference or generic_guidance, and clearly state the source tier. (3) Cite exact [record_id] tags for every specification quoted. (4) If the provided records do not contain the exact requested vehicle/engine spec, state explicitly that no verified specification was found for that specific vehicle before noting any generic guidance if present. (5) Keep formatting crisp, practical, and shop-floor ready with exact units and measurement conditions.',
      },
    });

    const synthesized = response.text?.trim();
    if (!synthesized) {
      throw new Error('Empty response received from Gemini.');
    }

    return {
      answer: synthesized,
      mode_used: 'hybrid_gemini',
      verified_spec_found: true,
      citations,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Gemini request failed';
    return {
      answer: buildDeterministicLocalAnswer(question, matches),
      mode_used: 'local_deterministic',
      verified_spec_found: true,
      notice: `Gemini synthesis returned an error (${errMsg}). Returned verified local SQLite RAG results instead.`,
      citations,
    };
  }
}
