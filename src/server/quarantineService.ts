import type {
  AutomotiveRecord,
  CrawlDocumentType,
  FieldProvenanceEntry,
  QuarantineItem,
  QuarantineReason,
} from '../types/automotive';
import { rebuildCsvDatabaseFromSqlite } from './csvStorageManager';
import { db, upsertRecord } from './database';
import { validateAutomotiveRecord } from './schemaValidator';

export interface PlaceholderViolation {
  field_path: string;
  value: string;
  reason: string;
}

const EXACT_PLACEHOLDER_RE =
  /^(?:tbd|tba|n\/a|na|none|null|undefined|unknown|todo|fixme|placeholder|sample|example|dummy|test|xxx+|---+|insert\s+.+|enter\s+.+|your\s+.+|coming\s+soon|lorem\s+ipsum)$/i;

const INLINE_PLACEHOLDER_RE =
  /\b(?:lorem\s+ipsum|placeholder\s+value|dummy\s+data|fake\s+spec|todo:|fixme:|insert\s+value\s+here|sample\s+only|example\.com)\b/i;

const STUB_NUMBER_RE = /^(?:0\.00+|12345|99999|00000)(?:\s*[a-z%Ω°]+)?$/i;

function inspectValueForPlaceholder(
  fieldPath: string,
  val: unknown,
  violations: PlaceholderViolation[]
): void {
  if (typeof val !== 'string') return;
  const trimmed = val.trim();
  if (!trimmed) return;

  if (EXACT_PLACEHOLDER_RE.test(trimmed)) {
    violations.push({
      field_path: fieldPath,
      value: trimmed,
      reason: `Rejected boilerplate placeholder "${trimmed}" — unknown automotive measurements must be null.`,
    });
    return;
  }
  if (INLINE_PLACEHOLDER_RE.test(trimmed)) {
    violations.push({
      field_path: fieldPath,
      value: trimmed.slice(0, 120),
      reason: `Detected placeholder/fabricated marker text in "${fieldPath}".`,
    });
    return;
  }
  if (fieldPath.startsWith('technical_specifications.') && STUB_NUMBER_RE.test(trimmed)) {
    violations.push({
      field_path: fieldPath,
      value: trimmed,
      reason: `Suspected fabricated stub number "${trimmed}" in technical specification.`,
    });
  }
}

/**
 * Scans an automotive record candidate for banned placeholders or fabricated boilerplate.
 * Enforces the Zero-Fabrication Policy: unknown values must be null, never guessed or filled with placeholders.
 */
export function detectPlaceholdersAndFabrication(payload: unknown): PlaceholderViolation[] {
  const violations: PlaceholderViolation[] = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return violations;
  }
  const rec = payload as Partial<AutomotiveRecord>;

  // Vehicle fields
  if (rec.vehicle && typeof rec.vehicle === 'object') {
    for (const [k, v] of Object.entries(rec.vehicle)) {
      inspectValueForPlaceholder(`vehicle.${k}`, v, violations);
    }
  }

  // Component fields
  if (rec.component && typeof rec.component === 'object') {
    for (const [k, v] of Object.entries(rec.component)) {
      inspectValueForPlaceholder(`component.${k}`, v, violations);
    }
  }

  // Technical specifications
  if (rec.technical_specifications && typeof rec.technical_specifications === 'object') {
    for (const [k, v] of Object.entries(rec.technical_specifications)) {
      if (k === 'normalized_units' || k === 'communication_buses') continue;
      inspectValueForPlaceholder(`technical_specifications.${k}`, v, violations);
    }
  }

  // Pin configuration
  if (Array.isArray(rec.pin_configuration)) {
    rec.pin_configuration.forEach((pin, idx) => {
      if (!pin || typeof pin !== 'object') return;
      inspectValueForPlaceholder(`pin_configuration[${idx}].pin_number`, pin.pin_number ?? pin.pin, violations);
      inspectValueForPlaceholder(`pin_configuration[${idx}].terminal_id`, pin.terminal_id ?? pin.terminal, violations);
      inspectValueForPlaceholder(`pin_configuration[${idx}].function`, pin.function, violations);
      inspectValueForPlaceholder(
        `pin_configuration[${idx}].expected_voltage_koeo`,
        pin.expected_voltage_koeo ?? pin.expected_voltage,
        violations
      );
    });
  }

  // DTC details
  if (rec.dtc_details && typeof rec.dtc_details === 'object') {
    if (rec.dtc_details.obd2_code === 'P0000') {
      violations.push({
        field_path: 'dtc_details.obd2_code',
        value: 'P0000',
        reason: 'Placeholder DTC code "P0000" is rejected — real OBD-II code required.',
      });
    }
    inspectValueForPlaceholder('dtc_details.description', rec.dtc_details.description, violations);
  }

  // Waveform profile
  if (rec.waveform_profile && typeof rec.waveform_profile === 'object') {
    inspectValueForPlaceholder(
      'waveform_profile.normal_waveform_description',
      rec.waveform_profile.normal_waveform_description,
      violations
    );
    inspectValueForPlaceholder('waveform_profile.expected_amplitude', rec.waveform_profile.expected_amplitude, violations);
  }

  // Diagnostic procedures
  if (Array.isArray(rec.diagnostic_procedure)) {
    rec.diagnostic_procedure.forEach((step, idx) => {
      inspectValueForPlaceholder(`diagnostic_procedure[${idx}]`, step, violations);
    });
  }

  return violations;
}

function findSourceExcerpt(sourceText: string | undefined, needle: string): string | null {
  if (!sourceText || !needle) return null;
  const cleanNeedle = needle.trim();
  if (cleanNeedle.length < 2) return null;

  const lowerSrc = sourceText.toLowerCase();
  const idx = lowerSrc.indexOf(cleanNeedle.toLowerCase());
  if (idx !== -1) {
    const start = Math.max(0, idx - 60);
    const end = Math.min(sourceText.length, idx + cleanNeedle.length + 80);
    return sourceText.slice(start, end).replace(/\s+/g, ' ').trim();
  }

  // Fallback: match the first numeric token with unit from needle
  const numToken = cleanNeedle.match(/\d+(?:\.\d+)?\s*(?:v|mv|vpp|kω|ω|ohm|kpa|psi|hz|khz|ms|%|°c|°f)/i)?.[0];
  if (numToken) {
    const nIdx = lowerSrc.indexOf(numToken.toLowerCase());
    if (nIdx !== -1) {
      const start = Math.max(0, nIdx - 60);
      const end = Math.min(sourceText.length, nIdx + numToken.length + 80);
      return sourceText.slice(start, end).replace(/\s+/g, ' ').trim();
    }
  }
  return null;
}

/**
 * Generates traceable field-level provenance for every populated field on an AutomotiveRecord.
 */
export function buildFieldLevelProvenance(
  record: AutomotiveRecord,
  context: {
    sourceUrl?: string | null;
    documentTitle?: string | null;
    documentType?: CrawlDocumentType;
    extractionMethod: FieldProvenanceEntry['extraction_method'];
    sourceText?: string;
    extractedAt?: string;
  }
): Record<string, FieldProvenanceEntry> {
  const provenance: Record<string, FieldProvenanceEntry> = {};
  const extractedAt = context.extractedAt ?? record.source.extracted_at ?? new Date().toISOString();
  const sourceUrl = context.sourceUrl ?? record.source.source_url ?? null;
  const documentTitle = context.documentTitle ?? record.source.document_title ?? null;
  const documentType: CrawlDocumentType = context.documentType ?? 'html';

  const addEntry = (fieldPath: string, rawVal: unknown) => {
    if (rawVal === null || rawVal === undefined) return;
    const str = typeof rawVal === 'string' ? rawVal.trim() : String(rawVal);
    if (!str) return;
    provenance[fieldPath] = {
      field_path: fieldPath,
      value_preview: str.slice(0, 180),
      source_url: sourceUrl,
      document_title: documentTitle,
      document_type: documentType,
      extraction_method: context.extractionMethod,
      extracted_at: extractedAt,
      raw_excerpt: findSourceExcerpt(context.sourceText, str),
    };
  };

  // Vehicle fields
  for (const key of [
    'manufacturer',
    'brand',
    'model',
    'year_start',
    'year_end',
    'engine_code',
    'engine_displacement',
    'fuel_type',
    'ecu_manufacturer',
    'ecu_model',
    'ecu_part_number',
  ] as const) {
    addEntry(`vehicle.${key}`, record.vehicle[key]);
  }

  // Component fields
  for (const key of ['name', 'manufacturer', 'part_number', 'component_type'] as const) {
    addEntry(`component.${key}`, record.component[key]);
  }

  // Technical specifications
  for (const [k, v] of Object.entries(record.technical_specifications)) {
    if (k === 'normalized_units' || k === 'communication_buses') continue;
    addEntry(`technical_specifications.${k}`, v);
  }

  // Pin configuration
  record.pin_configuration.slice(0, 16).forEach((pin, idx) => {
    const summary = `${pin.connector_id ? `${pin.connector_id}-` : ''}${pin.pin_number ?? pin.pin ?? '?'} (${pin.terminal_id ?? pin.terminal ?? '—'}): ${pin.function}`;
    addEntry(`pin_configuration[${idx}]`, summary);
  });

  // Waveform profile
  if (record.waveform_profile) {
    addEntry('waveform_profile.signal_type', record.waveform_profile.signal_type);
    addEntry('waveform_profile.expected_amplitude', record.waveform_profile.expected_amplitude);
    addEntry('waveform_profile.frequency', record.waveform_profile.frequency);
    addEntry('waveform_profile.time_base', record.waveform_profile.time_base);
    addEntry('waveform_profile.voltage_scale', record.waveform_profile.voltage_scale);
  }

  // DTC details
  if (record.dtc_details) {
    addEntry('dtc_details.obd2_code', record.dtc_details.obd2_code);
    addEntry('dtc_details.description', record.dtc_details.description);
  }

  // Procedure metadata
  if (record.procedure_metadata) {
    addEntry('procedure_metadata.test_method', record.procedure_metadata.test_method);
    addEntry('procedure_metadata.pass_criteria', record.procedure_metadata.pass_criteria);
  }

  return provenance;
}

interface RawQuarantineRow {
  quarantine_id: string;
  job_id: string | null;
  source_url: string | null;
  record_type: string;
  rejection_reason: QuarantineReason;
  errors_json: string;
  offending_fields_json: string;
  payload_json: string;
  status: 'pending' | 'promoted' | 'purged';
  reviewed_by: string | null;
  created_at: string;
  updated_at: string;
}

function mapQuarantineRow(row: RawQuarantineRow): QuarantineItem {
  let errors: string[] = [];
  let offending: string[] = [];
  let payload: unknown = {};
  try {
    errors = JSON.parse(row.errors_json) as string[];
  } catch {
    errors = [row.errors_json];
  }
  try {
    offending = JSON.parse(row.offending_fields_json) as string[];
  } catch {
    offending = [];
  }
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = {};
  }
  return {
    quarantine_id: row.quarantine_id,
    job_id: row.job_id,
    source_url: row.source_url,
    record_type: row.record_type,
    rejection_reason: row.rejection_reason,
    errors,
    offending_fields: offending,
    payload,
    status: row.status,
    reviewed_by: row.reviewed_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function quarantineCandidateRecord(params: {
  jobId?: string | null;
  sourceUrl?: string | null;
  recordType: string;
  rejectionReason: QuarantineReason;
  errors: string[];
  offendingFields?: string[];
  payload: unknown;
}): QuarantineItem {
  const now = new Date().toISOString();
  const quarantineId = `quar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  db.prepare(`
    INSERT INTO quarantine_items (
      quarantine_id, job_id, source_url, record_type, rejection_reason,
      errors_json, offending_fields_json, payload_json, status, reviewed_by, created_at, updated_at
    ) VALUES (
      @quarantine_id, @job_id, @source_url, @record_type, @rejection_reason,
      @errors_json, @offending_fields_json, @payload_json, 'pending', NULL, @created_at, @updated_at
    )
  `).run({
    quarantine_id: quarantineId,
    job_id: params.jobId ?? null,
    source_url: params.sourceUrl ?? null,
    record_type: params.recordType || 'unknown',
    rejection_reason: params.rejectionReason,
    errors_json: JSON.stringify(params.errors.slice(0, 20)),
    offending_fields_json: JSON.stringify(Array.from(new Set(params.offendingFields ?? [])).slice(0, 25)),
    payload_json: JSON.stringify(params.payload ?? {}),
    created_at: now,
    updated_at: now,
  });

  return getQuarantineItemById(quarantineId)!;
}

export function getQuarantineItemById(quarantineId: string): QuarantineItem | null {
  const row = db
    .prepare('SELECT * FROM quarantine_items WHERE quarantine_id = ?')
    .get(quarantineId) as RawQuarantineRow | undefined;
  return row ? mapQuarantineRow(row) : null;
}

export function listQuarantineItems(statusFilter?: 'pending' | 'promoted' | 'purged' | 'all'): QuarantineItem[] {
  const rows =
    statusFilter && statusFilter !== 'all'
      ? (db
          .prepare('SELECT * FROM quarantine_items WHERE status = ? ORDER BY created_at DESC LIMIT 200')
          .all(statusFilter) as RawQuarantineRow[])
      : (db
          .prepare('SELECT * FROM quarantine_items ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, created_at DESC LIMIT 200')
          .all() as RawQuarantineRow[]);
  return rows.map(mapQuarantineRow);
}

/**
 * Admin review workflow: re-validates an edited or existing quarantined record against Draft 2020-12
 * and the Zero-Fabrication Placeholder Detector, promotes to SQLite + CSV database if compliant.
 */
export function promoteQuarantineItem(
  quarantineId: string,
  editedPayload: unknown | undefined,
  reviewerEmail: string
): {
  promoted: boolean;
  record?: AutomotiveRecord;
  item: QuarantineItem;
  errors?: string[];
} {
  const item = getQuarantineItemById(quarantineId);
  if (!item) {
    throw new Error(`Quarantine item "${quarantineId}" not found.`);
  }

  const candidatePayload = editedPayload !== undefined ? editedPayload : item.payload;
  const validation = validateAutomotiveRecord(candidatePayload);
  const placeholders = detectPlaceholdersAndFabrication(candidatePayload);

  if (!validation.valid || placeholders.length > 0) {
    const combinedErrors = [
      ...validation.errors,
      ...placeholders.map((p) => `${p.field_path}: ${p.reason}`),
    ];
    const offending = [
      ...(validation.error_details ?? []).map((e) => e.path),
      ...placeholders.map((p) => p.field_path),
    ];
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE quarantine_items
      SET payload_json = ?, errors_json = ?, offending_fields_json = ?, reviewed_by = ?, updated_at = ?
      WHERE quarantine_id = ?
    `).run(
      JSON.stringify(candidatePayload),
      JSON.stringify(combinedErrors),
      JSON.stringify(Array.from(new Set(offending))),
      reviewerEmail,
      now,
      quarantineId
    );
    return {
      promoted: false,
      item: getQuarantineItemById(quarantineId)!,
      errors: combinedErrors,
    };
  }

  const record = candidatePayload as AutomotiveRecord;
  record.technical_specifications.normalized_units = validation.normalized_units;
  record.data_quality.completeness = validation.completeness;
  record.data_quality.validation_errors = [];
  if (!record.field_provenance || Object.keys(record.field_provenance).length === 0) {
    record.field_provenance = buildFieldLevelProvenance(record, {
      sourceUrl: record.source.source_url,
      documentTitle: record.source.document_title,
      documentType: 'html',
      extractionMethod: 'manual_verified',
    });
  }

  upsertRecord(record);
  rebuildCsvDatabaseFromSqlite();

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE quarantine_items
    SET payload_json = ?, status = 'promoted', reviewed_by = ?, updated_at = ?
    WHERE quarantine_id = ?
  `).run(JSON.stringify(record), reviewerEmail, now, quarantineId);

  return {
    promoted: true,
    record,
    item: getQuarantineItemById(quarantineId)!,
  };
}

export function purgeQuarantineItem(quarantineId: string, reviewerEmail: string): boolean {
  const info = db
    .prepare(
      `UPDATE quarantine_items SET status = 'purged', reviewed_by = ?, updated_at = ? WHERE quarantine_id = ?`
    )
    .run(reviewerEmail, new Date().toISOString(), quarantineId);
  return info.changes > 0;
}
