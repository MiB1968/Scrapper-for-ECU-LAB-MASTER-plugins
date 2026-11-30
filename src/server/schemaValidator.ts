import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import fs from 'fs';
import path from 'path';
import type { AutomotiveRecord, NormalizedUnitEntry, RecordType, SpecConflict } from '../types/automotive';
import { normalizeAutomotiveSpecs } from '../utils/unitNormalizer';
import { computeRecordHash, db } from './database';
import { detectPlaceholdersAndFabrication, type PlaceholderViolation } from './quarantineService';

const SCHEMAS_DIR = path.resolve(process.cwd(), 'automotive_knowledge_scraper', 'schemas');

const SCHEMA_FILE_MAP: Record<RecordType, string> = {
  vehicle_identification: 'vehicle.schema.json',
  ecu_pinout: 'ecu_pinout.schema.json',
  sensor_specification: 'sensor.schema.json',
  oscilloscope_waveform: 'waveform.schema.json',
  component_specification: 'component.schema.json',
  dtc_record: 'dtc.schema.json',
  diagnostic_procedure: 'diagnostic_procedure.schema.json',
};

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);

const validators = new Map<RecordType, ReturnType<typeof ajv.compile>>();
const rawSchemas = new Map<RecordType, Record<string, unknown>>();

export function loadAllSchemas(): void {
  for (const [recordType, fileName] of Object.entries(SCHEMA_FILE_MAP) as Array<[RecordType, string]>) {
    const filePath = path.join(SCHEMAS_DIR, fileName);
    if (fs.existsSync(filePath)) {
      const schemaObj = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
      rawSchemas.set(recordType, schemaObj);
      validators.set(recordType, ajv.compile(schemaObj));
    }
  }
}

loadAllSchemas();

export function getSchemaByType(recordType: RecordType): Record<string, unknown> | null {
  return rawSchemas.get(recordType) ?? null;
}

export function getAllSchemasList(): Array<{ record_type: RecordType; filename: string; schema: Record<string, unknown> }> {
  return (Object.entries(SCHEMA_FILE_MAP) as Array<[RecordType, string]>).map(([record_type, filename]) => ({
    record_type,
    filename,
    schema: rawSchemas.get(record_type) ?? {},
  }));
}

export interface SchemaErrorDetail {
  path: string;
  keyword: string;
  message: string;
  schema_path: string;
}

export interface ValidationResult {
  valid: boolean;
  record_type: RecordType | 'unknown';
  schema_file: string | null;
  errors: string[];
  error_details: SchemaErrorDetail[];
  warnings: string[];
  completeness: number;
  normalized_units: Record<string, NormalizedUnitEntry>;
  duplicate_of: string | null;
  conflicts: SpecConflict[];
  placeholder_violations?: PlaceholderViolation[];
}

export function normalizeTechnicalUnits(
  specs: Record<string, unknown>,
  expectedMeasurements?: Array<{ condition: string; parameter: string; expected_value: string; unit: string | null }>
): Record<string, NormalizedUnitEntry> {
  return normalizeAutomotiveSpecs(specs, expectedMeasurements);
}

export function calculateCompleteness(record: Partial<AutomotiveRecord>): number {
  const checkpoints = [
    Boolean(record.record_id),
    Boolean(record.vehicle?.manufacturer || record.vehicle?.model),
    Boolean(record.component?.name),
    Boolean(record.source?.source_url || record.source?.source_name),
    Boolean(record.source?.extracted_at),
    Boolean(
      record.technical_specifications &&
        Object.values(record.technical_specifications).some((v) => v !== null && v !== undefined)
    ),
    Array.isArray(record.diagnostic_procedure) && record.diagnostic_procedure.length > 0,
    Array.isArray(record.expected_measurements) && record.expected_measurements.length > 0,
    Array.isArray(record.diagnostic_interpretation) && record.diagnostic_interpretation.length > 0,
  ];
  const filled = checkpoints.filter(Boolean).length;
  return Number((filled / checkpoints.length).toFixed(2));
}

export function detectDuplicatesAndConflicts(record: AutomotiveRecord): {
  duplicate_of: string | null;
  conflicts: SpecConflict[];
} {
  const incomingHash = computeRecordHash(record);
  const dupRow = db
    .prepare('SELECT record_id FROM records WHERE content_hash = ? AND record_id != ?')
    .get(incomingHash, record.record_id) as { record_id: string } | undefined;

  if (dupRow) {
    return { duplicate_of: dupRow.record_id, conflicts: [] };
  }

  // Check for cross-source electrical spec conflicts on same engine_code + component_type + record_type
  const conflicts: SpecConflict[] = [];
  if (record.vehicle.engine_code && record.component.component_type) {
    const candidates = db
      .prepare(
        `SELECT payload_json FROM records
         WHERE record_type = ? AND engine_code = ? AND component_type = ? AND record_id != ?`
      )
      .all(
        record.record_type,
        record.vehicle.engine_code,
        record.component.component_type,
        record.record_id
      ) as Array<{ payload_json: string }>;

    const compareFields: Array<keyof AutomotiveRecord['technical_specifications']> = [
      'resistance',
      'operating_voltage',
      'reference_voltage',
      'signal_voltage',
      'frequency',
      'injector_resistance',
    ];

    for (const row of candidates) {
      const existing = JSON.parse(row.payload_json) as AutomotiveRecord;
      for (const field of compareFields) {
        const existingVal = existing.technical_specifications[field];
        const incomingVal = record.technical_specifications[field];
        if (
          typeof existingVal === 'string' &&
          typeof incomingVal === 'string' &&
          existingVal.trim().toLowerCase() !== incomingVal.trim().toLowerCase()
        ) {
          conflicts.push({
            conflict_id: `conf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            existing_record_id: existing.record_id,
            incoming_record_id: record.record_id,
            field_path: `technical_specifications.${field}`,
            existing_value: existingVal,
            incoming_value: incomingVal,
            existing_source: `${existing.source.source_name ?? 'Unknown'} (${existing.source.source_tier})`,
            incoming_source: `${record.source.source_name ?? 'Unknown'} (${record.source.source_tier})`,
            status: 'open',
            detected_at: new Date().toISOString(),
          });
        }
      }
    }
  }

  return { duplicate_of: null, conflicts };
}

export function validateAutomotiveRecord(
  payload: unknown,
  overrideRecordType?: RecordType
): ValidationResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const msg = 'Root payload must be a valid JSON object matching Draft 2020-12 schema.';
    return {
      valid: false,
      record_type: 'unknown',
      schema_file: overrideRecordType ? SCHEMA_FILE_MAP[overrideRecordType] ?? null : null,
      errors: [msg],
      error_details: [
        {
          path: '/',
          keyword: 'type',
          message: msg,
          schema_path: '#/type',
        },
      ],
      warnings: [],
      completeness: 0,
      normalized_units: {},
      duplicate_of: null,
      conflicts: [],
    };
  }

  const candidate = payload as Partial<AutomotiveRecord>;
  const recordType = (overrideRecordType ?? candidate.record_type) as RecordType | undefined;

  if (!recordType || !validators.has(recordType)) {
    const msg = `Unsupported or missing record_type "${String(recordType ?? '')}". Expected one of: ${Object.keys(SCHEMA_FILE_MAP).join(', ')}.`;
    return {
      valid: false,
      record_type: 'unknown',
      schema_file: null,
      errors: [msg],
      error_details: [
        {
          path: '/record_type',
          keyword: 'enum',
          message: msg,
          schema_path: '#/properties/record_type',
        },
      ],
      warnings: [],
      completeness: calculateCompleteness(candidate),
      normalized_units: {},
      duplicate_of: null,
      conflicts: [],
    };
  }

  const schemaFile = SCHEMA_FILE_MAP[recordType];
  const validateFn = validators.get(recordType)!;
  const schemaValid = Boolean(validateFn(candidate));
  const rawErrors = validateFn.errors ?? [];
  const error_details: SchemaErrorDetail[] = rawErrors.map((err) => ({
    path: err.instancePath || '/',
    keyword: err.keyword || 'schema',
    message: err.message ?? 'validation error',
    schema_path: err.schemaPath ?? '#',
  }));

  // Zero-fabrication placeholder guard
  const placeholderHits = detectPlaceholdersAndFabrication(candidate);
  for (const hit of placeholderHits) {
    error_details.push({
      path: `/${hit.field_path.replace(/\./g, '/')}`,
      keyword: 'placeholder_guard',
      message: hit.reason,
      schema_path: '#/zero-fabrication-policy',
    });
  }

  const isValid = schemaValid && placeholderHits.length === 0;
  const errors = error_details.map((d) => `${d.path} ${d.message}`.trim());

  const warnings: string[] = [];
  if (!candidate.source?.source_url) {
    warnings.push('Provenance warning: source.source_url is null — external traceability is reduced.');
  }
  if (candidate.source?.source_tier === 'generic_guidance') {
    warnings.push('Source tier is generic_guidance: vehicle-specific OEM specifications take priority during RAG retrieval.');
  }

  const normalizedUnits = candidate.technical_specifications
    ? normalizeTechnicalUnits(
        candidate.technical_specifications as unknown as Record<string, unknown>,
        Array.isArray(candidate.expected_measurements) ? candidate.expected_measurements : undefined
      )
    : {};

  let duplicate_of: string | null = null;
  let conflicts: SpecConflict[] = [];
  if (isValid) {
    const audit = detectDuplicatesAndConflicts(candidate as AutomotiveRecord);
    duplicate_of = audit.duplicate_of;
    conflicts = audit.conflicts;
  }

  return {
    valid: isValid,
    record_type: recordType,
    schema_file: schemaFile,
    errors,
    error_details,
    warnings,
    completeness: calculateCompleteness(candidate),
    normalized_units: normalizedUnits,
    duplicate_of,
    conflicts,
    placeholder_violations: placeholderHits,
  };
}
