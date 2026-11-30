import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  FileCheck2,
  FileJson,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '../firebase';
import type {
  AutomotiveRecord,
  NormalizedUnitEntry,
  RagChunk,
  RecordType,
  SpecConflict,
  UserRole,
} from '../types/automotive';
import { formatNormalizedBadgeText } from '../utils/unitNormalizer';
import { QuarantineConsole } from './QuarantineConsole';

interface SchemaEntry {
  record_type: RecordType;
  filename: string;
  schema: Record<string, unknown>;
}

interface SchemaAndConflictsViewProps {
  records: AutomotiveRecord[];
  conflicts: SpecConflict[];
  chunks: RagChunk[];
  userRole?: UserRole | null;
  isSignedIn?: boolean;
  quarantinePending?: number;
  onRequestSignIn?: () => void;
  onRefreshAll: () => Promise<void>;
  onJumpToRecord: (recordId: string) => void;
}

interface SchemaErrorDetail {
  path: string;
  keyword: string;
  message: string;
  schema_path: string;
}

interface ValidationResponse {
  valid: boolean;
  record_type: string;
  schema_file?: string | null;
  errors: string[];
  error_details?: SchemaErrorDetail[];
  warnings: string[];
  completeness: number;
  normalized_units: Record<string, NormalizedUnitEntry>;
  duplicate_of: string | null;
  conflicts: SpecConflict[];
}

interface BatchInputItem {
  fileName: string;
  fileSize?: number;
  record?: unknown;
  parseError?: string;
}

interface BatchValidationRow extends ValidationResponse {
  index: number;
  fileName: string;
  fileSize?: number | null;
  record_id: string;
}

interface BatchValidationSummary {
  total: number;
  valid: number;
  failed: number;
  duplicates: number;
  conflicts: number;
}

type BatchSortField = 'index' | 'fileName' | 'status' | 'errors' | 'completeness';

function formatByteSize(bytes?: number | null): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildDemoMixedBatch(): BatchInputItem[] {
  const now = new Date().toISOString();
  const validRec = {
    schema_version: '1.0.0',
    record_id: `sen-demo-map-pressure-${Date.now().toString(36).slice(-4)}`,
    record_type: 'sensor_specification',
    category: 'engine_management',
    vehicle: {
      manufacturer: 'Toyota',
      model: 'Corolla',
      year_start: 2014,
      year_end: 2019,
      engine_code: '2ZR-FE',
      engine_displacement: '1.8L',
      fuel_type: 'Gasoline',
    },
    component: {
      name: 'Intake Manifold Absolute Pressure (MAP) Reference',
      manufacturer: 'Denso',
      part_number: '89421-02020',
      component_type: 'MAP',
    },
    technical_specifications: {
      operating_voltage: '5.0 V ± 0.25 V',
      reference_voltage: '5.0 V DC',
      resistance: null,
      signal_voltage: '1.15–1.55 V at idle (32 kPa), 3.9–4.3 V KOEO (101.3 kPa)',
      frequency: null,
      duty_cycle: null,
      waveform_type: 'Analog DC voltage',
      measurement_conditions: 'Engine coolant at 85 °C, sea-level barometric pressure 101.3 kPa',
    },
    pin_configuration: [
      { pin: '1', terminal: 'VC', wire_color: 'Yellow', function: '5V ECU Reference', expected_voltage: '5.0 V' },
      { pin: '2', terminal: 'E2', wire_color: 'Brown', function: 'Sensor Ground', expected_voltage: '< 0.05 V' },
      { pin: '3', terminal: 'PIM', wire_color: 'Green', function: 'MAP Signal Out', expected_voltage: '1.3 V idle' },
    ],
    diagnostic_procedure: [
      'Verify 5.0 V reference on VC and < 50 mV ground drop on E2 with KOEO.',
      'Apply vacuum using hand pump and confirm linear signal drop from 101.3 kPa to 30 kPa.',
    ],
    expected_measurements: [
      { condition: 'KOEO Sea Level (20 °C)', parameter: 'Manifold Pressure', expected_value: '101.3', unit: 'kPa' },
      { condition: 'Warm Idle (85 °C)', parameter: 'Manifold Vacuum Pressure', expected_value: '28–34', unit: 'kPa' },
    ],
    failure_symptoms: ['Rich fuel trim', 'Hesitation on tip-in', 'P0107 / P0108'],
    related_dtcs: ['P0107', 'P0108'],
    diagnostic_interpretation: ['Flat 0 V reading indicates open 5V reference or shorted signal line to ground.'],
    source: {
      source_name: 'Public Automotive Technical Reference',
      source_url: 'https://charm.li/Toyota/2014/Corolla/MAP/',
      source_tier: 'aftermarket_reference',
      document_title: '2ZR-FE MAP Sensor Voltage vs Pressure Curve',
      publication_date: '2024-05-10',
      license: 'Public technical reference',
      extracted_at: now,
    },
    data_quality: {
      verification_status: 'verified',
      confidence_score: 0.91,
      completeness: 0.92,
      validation_errors: [],
    },
    ai_ingestion: {
      ready: true,
      embedding_text: 'Toyota 2ZR-FE MAP sensor 101.3 kPa KOEO 28-34 kPa idle at 85 C',
      tags: ['MAP', '2ZR-FE', 'pressure', 'kPa'],
      search_keywords: ['MAP', '2ZR-FE', '101.3 kPa', 'P0107'],
      related_record_ids: [],
    },
  };

  const invalidDtc = {
    schema_version: '0.9',
    record_id: 'dtc-bad-schema-sample',
    record_type: 'dtc_record',
    category: 'diagnostics',
    vehicle: {
      manufacturer: 'Honda',
      model: 'Civic',
      year_start: '2016',
      year_end: null,
      engine_code: 'R18Z1',
      engine_displacement: '1.8L',
      fuel_type: 'Gasoline',
    },
    component: {
      name: 'Fuel Rail Pressure Circuit',
      manufacturer: null,
      part_number: null,
      component_type: 'FRP',
    },
    technical_specifications: {
      operating_voltage: '5.0 V',
      reference_voltage: '5.0 V',
      resistance: null,
      signal_voltage: null,
      frequency: null,
      duty_cycle: null,
      waveform_type: null,
      measurement_conditions: '320 kPa fuel rail pressure',
    },
    dtc_details: {
      obd2_code: 'INVALID_CODE',
      description: 'Malformed OBD-II pattern and missing arrays',
    },
    source: {
      source_name: 'Unverified Upload',
      source_url: 'not-a-valid-uri',
      source_tier: 'unknown_tier',
      document_title: null,
      publication_date: null,
      license: null,
      extracted_at: 'bad-timestamp',
    },
  };

  const conflictCkp = {
    schema_version: '1.0.0',
    record_id: `sen-aftermarket-2zrfe-ckp-${Date.now().toString(36).slice(-4)}`,
    record_type: 'sensor_specification',
    category: 'engine_management',
    vehicle: {
      manufacturer: 'Toyota',
      model: 'Corolla',
      year_start: 2014,
      year_end: 2019,
      engine_code: '2ZR-FE',
      engine_displacement: '1.8L',
      fuel_type: 'Gasoline',
    },
    component: {
      name: 'Crankshaft Position Sensor (CKP) — Aftermarket Spec',
      manufacturer: 'Generic Aftermarket',
      part_number: 'AFT-CKP-2ZR',
      component_type: 'CKP',
    },
    technical_specifications: {
      operating_voltage: 'Self-generating VR AC',
      reference_voltage: null,
      resistance: '950 to 1,250 Ω at 20 °C (Aftermarket Coil)',
      signal_voltage: '1.2 to 8.0 Vpp',
      frequency: '100 Hz to 3.8 kHz',
      duty_cycle: null,
      waveform_type: '36-2 AC Sine',
      measurement_conditions: 'Bench measured at 20 °C ambient',
    },
    pin_configuration: [],
    diagnostic_procedure: ['Measure coil resistance across pins 1 and 2 at 20 °C.'],
    expected_measurements: [
      { condition: 'Cold 20 °C', parameter: 'Coil Resistance', expected_value: '950–1250', unit: 'Ω' },
    ],
    failure_symptoms: ['No crank signal', 'P0335'],
    related_dtcs: ['P0335'],
    diagnostic_interpretation: ['Resistance diverges from OEM 1,630–2,740 Ω spec — requires conflict audit.'],
    source: {
      source_name: 'Aftermarket Parts Catalog',
      source_url: 'https://www.obd-codes.com/p0335',
      source_tier: 'aftermarket_reference',
      document_title: '2ZR-FE Replacement CKP Coil Datasheet',
      publication_date: '2025-02-14',
      license: 'Public catalog datasheet',
      extracted_at: now,
    },
    data_quality: {
      verification_status: 'unverified',
      confidence_score: 0.72,
      completeness: 0.85,
      validation_errors: [],
    },
    ai_ingestion: {
      ready: true,
      embedding_text: 'Aftermarket Toyota 2ZR-FE CKP resistance 950-1250 ohm at 20 C',
      tags: ['CKP', '2ZR-FE', 'aftermarket'],
      search_keywords: ['CKP', '2ZR-FE', 'P0335'],
      related_record_ids: ['sen-toyota-2zrfe-ckp'],
    },
  };

  return [
    {
      fileName: 'toyota_2zrfe_boost_map_valid.json',
      fileSize: JSON.stringify(validRec).length,
      record: validRec,
    },
    {
      fileName: 'invalid_missing_fields_dtc.json',
      fileSize: JSON.stringify(invalidDtc).length,
      record: invalidDtc,
    },
    {
      fileName: 'conflict_ckp_aftermarket_spec.json',
      fileSize: JSON.stringify(conflictCkp).length,
      record: conflictCkp,
    },
    {
      fileName: 'corrupted_syntax_sample.json',
      fileSize: 214,
      parseError: 'Unexpected token } in JSON at position 142',
    },
  ];
}

export const SchemaAndConflictsView: React.FC<SchemaAndConflictsViewProps> = ({
  records,
  conflicts,
  chunks,
  userRole = null,
  isSignedIn = false,
  quarantinePending = 0,
  onRequestSignIn,
  onRefreshAll,
  onJumpToRecord,
}) => {
  const [subTab, setSubTab] = useState<'batch' | 'validator' | 'quarantine' | 'conflicts' | 'rag'>('batch');
  const [schemas, setSchemas] = useState<SchemaEntry[]>([]);
  const [selectedSchemaType, setSelectedSchemaType] = useState<RecordType>('sensor_specification');
  const [payloadText, setPayloadText] = useState('');
  const [validationResult, setValidationResult] = useState<ValidationResponse | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Batch Drag & Drop Validation State
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [isDraggingBatch, setIsDraggingBatch] = useState(false);
  const [targetBatchSchema, setTargetBatchSchema] = useState<RecordType | 'auto'>('auto');
  const [batchItems, setBatchItems] = useState<BatchInputItem[]>([]);
  const [batchResults, setBatchResults] = useState<BatchValidationRow[]>([]);
  const [batchSummary, setBatchSummary] = useState<BatchValidationSummary | null>(null);
  const [batchSearch, setBatchSearch] = useState('');
  const [batchStatusFilter, setBatchStatusFilter] = useState<'all' | 'failed' | 'valid' | 'flagged'>('all');
  const [batchTypeFilter, setBatchTypeFilter] = useState<string>('all');
  const [batchSortField, setBatchSortField] = useState<BatchSortField>('index');
  const [batchSortDir, setBatchSortDir] = useState<'asc' | 'desc'>('asc');
  const [expandedRowKeys, setExpandedRowKeys] = useState<Record<string, boolean>>({});
  const [batchBanner, setBatchBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);

  useEffect(() => {
    fetch('/api/schemas')
      .then((r) => r.json())
      .then((d) => setSchemas(d.schemas ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!payloadText && records.length > 0) {
      const sample = records.find((r) => r.record_type === 'sensor_specification') ?? records[0];
      setPayloadText(JSON.stringify(sample, null, 2));
    }
  }, [records, payloadText]);

  const activeSchema = schemas.find((s) => s.record_type === selectedSchemaType);

  const loadSampleForType = (rtype: RecordType) => {
    setSelectedSchemaType(rtype);
    const match = records.find((r) => r.record_type === rtype);
    if (match) {
      setPayloadText(JSON.stringify(match, null, 2));
      setValidationResult(null);
      setParseError(null);
      setStatusMessage(null);
    }
  };

  const runBatchValidation = async (
    itemsToValidate: BatchInputItem[],
    schemaOverride: RecordType | 'auto' = targetBatchSchema
  ) => {
    if (itemsToValidate.length === 0) {
      setBatchItems([]);
      setBatchResults([]);
      setBatchSummary(null);
      setExpandedRowKeys({});
      return;
    }
    setBatchBusy(true);
    setBatchBanner(null);
    try {
      const res = await fetch('/api/validate/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: itemsToValidate,
          targetSchema: schemaOverride === 'auto' ? undefined : schemaOverride,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBatchBanner({
          kind: 'error',
          text:
            data.error ||
            (res.status === 413
              ? 'Batch upload exceeds the 25 MB request limit. Please split the files into smaller batches.'
              : 'Batch validation failed.'),
        });
        return;
      }
      const rows: BatchValidationRow[] = data.results ?? [];
      setBatchItems(itemsToValidate);
      setBatchResults(rows);
      setBatchSummary(data.summary ?? null);

      // Automatically expand the first failed row if present so error details are immediately visible
      const firstFailed = rows.find((r) => !r.valid);
      if (firstFailed) {
        const key = `${firstFailed.index}-${firstFailed.fileName}`;
        setExpandedRowKeys((prev) => ({ ...prev, [key]: true }));
      }
    } catch {
      setBatchBanner({ kind: 'error', text: 'Unable to reach Draft 2020-12 batch validation endpoint.' });
    } finally {
      setBatchBusy(false);
    }
  };

  const parseDroppedFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const parsedItems: BatchInputItem[] = [];
    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      const isSupportedExt =
        lowerName.endsWith('.json') ||
        lowerName.endsWith('.jsonl') ||
        lowerName.endsWith('.ndjson') ||
        file.type === 'application/json';

      if (!isSupportedExt) {
        parsedItems.push({
          fileName: file.name,
          fileSize: file.size,
          parseError: `Unsupported file type "${file.type || file.name.split('.').pop() || 'unknown'}". Upload .json, .jsonl, or .ndjson files.`,
        });
        continue;
      }

      const text = await file.text();

      if (lowerName.endsWith('.jsonl') || lowerName.endsWith('.ndjson')) {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          parsedItems.push({
            fileName: file.name,
            fileSize: file.size,
            parseError: 'Empty JSONL file — no JSON records found.',
          });
          continue;
        }
        lines.forEach((line, idx) => {
          try {
            parsedItems.push({
              fileName: `${file.name}:L${idx + 1}`,
              fileSize: line.length,
              record: JSON.parse(line),
            });
          } catch (err) {
            parsedItems.push({
              fileName: `${file.name}:L${idx + 1}`,
              fileSize: line.length,
              parseError: err instanceof Error ? err.message : 'Invalid JSONL syntax',
            });
          }
        });
        continue;
      }

      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          if (parsed.length === 0) {
            parsedItems.push({
              fileName: file.name,
              fileSize: file.size,
              parseError: 'Empty JSON array — expected at least one automotive record.',
            });
          } else {
            parsed.forEach((entry, idx) => {
              parsedItems.push({
                fileName: `${file.name}[${idx}]`,
                fileSize: JSON.stringify(entry ?? {}).length,
                record: entry,
              });
            });
          }
        } else {
          parsedItems.push({
            fileName: file.name,
            fileSize: file.size,
            record: parsed,
          });
        }
      } catch (err) {
        parsedItems.push({
          fileName: file.name,
          fileSize: file.size,
          parseError: err instanceof Error ? err.message : 'Invalid JSON syntax',
        });
      }
    }

    const totalIncoming = batchItems.length + parsedItems.length;
    const combined = [...batchItems, ...parsedItems].slice(0, 200);
    if (totalIncoming > 200) {
      setBatchBanner({
        kind: 'error',
        text: `Batch truncated to 200 records (${totalIncoming - 200} extra records were omitted).`,
      });
    }
    await runBatchValidation(combined);
  };

  const handleLoadDemoBatch = async () => {
    const demo = buildDemoMixedBatch();
    setBatchSearch('');
    setBatchStatusFilter('all');
    setBatchTypeFilter('all');
    await runBatchValidation(demo);
  };

  const handleTargetSchemaChange = async (nextSchema: RecordType | 'auto') => {
    setTargetBatchSchema(nextSchema);
    if (batchItems.length > 0) {
      await runBatchValidation(batchItems, nextSchema);
    }
  };

  const handleRemoveBatchRow = async (indexToRemove: number) => {
    const nextItems = batchItems.filter((_, idx) => idx !== indexToRemove);
    await runBatchValidation(nextItems);
  };

  const handleInspectRowInEditor = (row: BatchValidationRow) => {
    const sourceItem = batchItems[row.index];
    if (sourceItem?.record !== undefined) {
      setPayloadText(JSON.stringify(sourceItem.record, null, 2));
      if (schemas.some((s) => s.record_type === row.record_type)) {
        setSelectedSchemaType(row.record_type as RecordType);
      }
      setValidationResult(row);
      setParseError(null);
      setStatusMessage(`Loaded "${row.fileName}" from batch queue for inspection and repair.`);
      setSubTab('validator');
    } else if (sourceItem?.parseError) {
      setPayloadText(`{\n  // Fix syntax error from ${row.fileName}:\n  // ${sourceItem.parseError}\n}`);
      setValidationResult(null);
      setParseError(`Syntax error in ${row.fileName}: ${sourceItem.parseError}`);
      setSubTab('validator');
    }
  };

  const handleExportBatchCsv = () => {
    if (batchResults.length === 0) return;
    const header = [
      'Row',
      'File Name',
      'Record ID',
      'Record Type',
      'Schema File',
      'Status',
      'Completeness (%)',
      'Error Count',
      'Error Details',
      'Duplicate Of',
      'Conflicts',
    ];
    const lines = [
      header.join(','),
      ...batchResults.map((row) => {
        const status = !row.valid
          ? 'FAIL'
          : row.duplicate_of
            ? 'DUPLICATE'
            : row.conflicts.length > 0
              ? 'PASS_WITH_CONFLICT'
              : 'PASS';
        const errorText = (row.error_details?.length
          ? row.error_details.map((e) => `[${e.keyword}] ${e.path}: ${e.message}`)
          : row.errors
        ).join(' | ');
        const conflictText = row.conflicts
          .map((c) => `${c.field_path}: ${c.incoming_value} vs ${c.existing_value}`)
          .join(' | ');
        return [
          String(row.index + 1),
          row.fileName,
          row.record_id,
          row.record_type,
          row.schema_file ?? '',
          status,
          String(Math.round(row.completeness * 100)),
          String(row.errors.length),
          errorText,
          row.duplicate_of ?? '',
          conflictText,
        ]
          .map(escapeCsvCell)
          .join(',');
      }),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `schema_batch_validation_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleIngestValidBatch = async () => {
    const validRecords = batchResults
      .filter((row) => row.valid && !row.duplicate_of)
      .map((row) => batchItems[row.index]?.record)
      .filter(Boolean);

    if (validRecords.length === 0) {
      setBatchBanner({ kind: 'error', text: 'No valid, non-duplicate records available to ingest.' });
      return;
    }

    setBatchBusy(true);
    setBatchBanner(null);
    try {
      const res = await authFetch('/api/records/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: validRecords }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBatchBanner({
          kind: 'error',
          text:
            data.error ||
            (res.status === 413
              ? 'Batch payload exceeds the 25 MB limit. Ingest fewer records per batch.'
              : 'Batch ingestion failed.'),
        });
        return;
      }
      setBatchBanner({
        kind: 'success',
        text: `Ingested ${data.ingested_count} passed record(s) into SQLite with automatic unit normalization (${data.conflicts_flagged} conflict(s) flagged for audit, ${data.skipped_count} skipped).`,
      });
      await onRefreshAll();
    } catch {
      setBatchBanner({ kind: 'error', text: 'Failed to ingest batch records.' });
    } finally {
      setBatchBusy(false);
    }
  };

  const toggleSort = (field: BatchSortField) => {
    if (batchSortField === field) {
      setBatchSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setBatchSortField(field);
      setBatchSortDir(field === 'errors' || field === 'completeness' ? 'desc' : 'asc');
    }
  };

  const batchRecordTypes = useMemo(() => {
    const set = new Set<string>();
    batchResults.forEach((r) => {
      if (r.record_type) set.add(r.record_type);
    });
    return Array.from(set).sort();
  }, [batchResults]);

  const filteredBatchRows = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    const filtered = batchResults.filter((row) => {
      const isFlagged = Boolean(row.duplicate_of) || row.conflicts.length > 0;
      if (batchStatusFilter === 'failed' && row.valid) return false;
      if (batchStatusFilter === 'valid' && (!row.valid || Boolean(row.duplicate_of))) return false;
      if (batchStatusFilter === 'flagged' && !isFlagged) return false;
      if (batchTypeFilter !== 'all' && row.record_type !== batchTypeFilter) return false;

      if (!q) return true;
      const statusText = !row.valid
        ? 'fail failed invalid error'
        : row.duplicate_of
          ? 'duplicate'
          : row.conflicts.length > 0
            ? 'conflict pass valid'
            : 'pass valid';
      const detailText = (row.error_details ?? [])
        .map((d) => `${d.path} ${d.keyword} ${d.message} ${d.schema_path}`)
        .join(' ');
      const haystack = [
        row.fileName,
        row.record_id,
        row.record_type,
        row.schema_file ?? '',
        statusText,
        row.errors.join(' '),
        detailText,
        row.warnings.join(' '),
        row.duplicate_of ?? '',
        row.conflicts.map((c) => `${c.field_path} ${c.existing_value} ${c.incoming_value}`).join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    const rankStatus = (row: BatchValidationRow) => {
      if (!row.valid) return 0;
      if (row.duplicate_of) return 1;
      if (row.conflicts.length > 0) return 2;
      return 3;
    };

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (batchSortField === 'fileName') cmp = a.fileName.localeCompare(b.fileName);
      else if (batchSortField === 'status') cmp = rankStatus(a) - rankStatus(b);
      else if (batchSortField === 'errors') cmp = a.errors.length - b.errors.length;
      else if (batchSortField === 'completeness') cmp = a.completeness - b.completeness;
      else cmp = a.index - b.index;
      return batchSortDir === 'asc' ? cmp : -cmp;
    });
  }, [batchResults, batchSearch, batchStatusFilter, batchTypeFilter, batchSortField, batchSortDir]);

  const handleRunValidation = async () => {
    setParseError(null);
    setStatusMessage(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Invalid JSON syntax.');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = (await res.json()) as ValidationResponse;
      setValidationResult(data);
    } catch {
      setParseError('Unable to reach validation endpoint.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRecord = async () => {
    setParseError(null);
    setStatusMessage(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Invalid JSON syntax.');
      return;
    }

    setBusy(true);
    try {
      const res = await authFetch('/api/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) {
        setValidationResult(data.validation ?? null);
        setParseError(data.error || 'Record rejected by Draft 2020-12 validator.');
        return;
      }
      setValidationResult(data.validation ?? null);
      setStatusMessage(`Saved record "${data.record.record_id}" into SQLite and indexed RAG chunks.`);
      await onRefreshAll();
    } catch {
      setParseError('Failed to save record.');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (
    conflictId: string,
    status: 'kept_existing' | 'accepted_incoming' | 'annotated_both'
  ) => {
    setBusy(true);
    try {
      const res = await authFetch(`/api/conflicts/${encodeURIComponent(conflictId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        await onRefreshAll();
      } else {
        const errData = await res.json().catch(() => ({}));
        setStatusMessage(errData.error || 'Admin authentication is required to resolve conflicts.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[#1E293B] bg-[#111827] rounded-lg px-4 py-3">
        <div className="flex flex-wrap items-center gap-1">
          {[
            { id: 'batch', label: 'Batch Drop Validator' },
            { id: 'validator', label: 'Single Schema Inspector' },
            { id: 'quarantine', label: `Quarantine Queue (${quarantinePending})` },
            { id: 'conflicts', label: `Conflict Audit (${conflicts.filter((c) => c.status === 'open').length} Open)` },
            { id: 'rag', label: `RAG Chunks & Export (${chunks.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as 'batch' | 'validator' | 'quarantine' | 'conflicts' | 'rag')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                subTab === tab.id
                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-100 border border-transparent'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <a
            href="/api/export/json"
            download="autoelectric_lab_knowledge_base.json"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" /> JSON Bundle
          </a>
          <a
            href="/api/export/jsonl"
            download="autoelectric_lab_rag_chunks.jsonl"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" /> RAG JSONL
          </a>
        </div>
      </div>

      {/* TAB 0: DRAG-AND-DROP MULTI-JSON BATCH VALIDATOR */}
      {subTab === 'batch' && (
        <div className="space-y-4">
          {/* Drag-and-Drop Area */}
          <div
            role="region"
            aria-label="Multiple JSON files drag-and-drop upload area"
            onDragEnter={(e) => {
              e.preventDefault();
              dragDepthRef.current += 1;
              setIsDraggingBatch(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) {
                setIsDraggingBatch(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              dragDepthRef.current = 0;
              setIsDraggingBatch(false);
              if (e.dataTransfer.files?.length) {
                void parseDroppedFiles(e.dataTransfer.files);
              }
            }}
            className={`border-2 border-dashed rounded-lg p-6 transition-colors ${
              isDraggingBatch
                ? 'border-cyan-400 bg-cyan-950/25'
                : 'border-[#1E293B] bg-[#111827] hover:border-slate-600'
            }`}
          >
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div
                  className={`p-2.5 rounded-md border shrink-0 transition-colors ${
                    isDraggingBatch
                      ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-300'
                      : 'bg-[#0B0E17] border-[#1E293B] text-cyan-400'
                  }`}
                >
                  <FileJson className="w-5 h-5" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-sm font-semibold text-slate-100">
                    {isDraggingBatch
                      ? 'Release to Validate JSON Files Against Draft 2020-12'
                      : 'Batch JSON Schema Draft 2020-12 Dropzone'}
                  </h3>
                  <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
                    Drag and drop multiple <span className="font-mono text-slate-300">.json</span>,{' '}
                    <span className="font-mono text-slate-300">.jsonl</span>, or{' '}
                    <span className="font-mono text-slate-300">.ndjson</span> files (single objects or arrays, up to 200 records). Every record is validated against the Draft 2020-12 schemas, normalized for SI/Imperial units, and checked for duplicates and OEM conflicts.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <label className="flex items-center gap-2 text-xs text-slate-400 bg-[#0B0E17] border border-[#1E293B] rounded-md px-2.5 py-1.5">
                  <span className="whitespace-nowrap">Schema:</span>
                  <select
                    aria-label="Target Draft 2020-12 schema"
                    value={targetBatchSchema}
                    disabled={batchBusy}
                    onChange={(e) => void handleTargetSchemaChange(e.target.value as RecordType | 'auto')}
                    className="bg-transparent text-xs font-mono text-slate-200 focus:outline-none"
                  >
                    <option value="auto" className="bg-[#0B0E17]">
                      Auto-detect (record_type)
                    </option>
                    {schemas.map((s) => (
                      <option key={s.record_type} value={s.record_type} className="bg-[#0B0E17]">
                        {s.filename}
                      </option>
                    ))}
                  </select>
                </label>

                <input
                  ref={batchFileInputRef}
                  type="file"
                  multiple
                  accept=".json,.jsonl,.ndjson,application/json"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void parseDroppedFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => batchFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" /> Select JSON Files
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={handleLoadDemoBatch}
                  className="px-3 py-2 text-xs font-medium text-cyan-300 bg-[#0B0E17] border border-cyan-500/40 hover:bg-cyan-500/10 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0 transition-colors"
                >
                  Load Demo Batch (4)
                </button>
              </div>
            </div>
          </div>

          {batchBanner && (
            <div
              className={`text-xs px-4 py-2.5 rounded-md border flex items-center justify-between gap-3 ${
                batchBanner.kind === 'success'
                  ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                  : 'bg-rose-950/30 border-rose-800/60 text-rose-200'
              }`}
            >
              <span>{batchBanner.text}</span>
              <button
                type="button"
                aria-label="Dismiss message"
                onClick={() => setBatchBanner(null)}
                className="text-slate-400 hover:text-slate-200 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Validation Results & Searchable Error Table (always mounted with Empty / Loading / Populated states) */}
          <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            {/* Summary Metrics & Batch Actions */}
            <div className="px-4 py-3.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums">
                <span className="text-slate-300">
                  Total: <strong className="text-slate-100">{batchSummary?.total ?? 0}</strong>
                </span>
                <span className="text-slate-600" aria-hidden="true">/</span>
                <span className="inline-flex items-center gap-1.5 text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Passed: <strong>{batchSummary?.valid ?? 0}</strong>
                </span>
                <span className="text-slate-600" aria-hidden="true">/</span>
                <span className="inline-flex items-center gap-1.5 text-rose-400">
                  <XCircle className="w-3.5 h-3.5" />
                  Failed: <strong>{batchSummary?.failed ?? 0}</strong>
                </span>
                <span className="text-slate-600" aria-hidden="true">/</span>
                <span className="inline-flex items-center gap-1.5 text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Duplicates: <strong>{batchSummary?.duplicates ?? 0}</strong>
                </span>
                <span className="text-slate-600" aria-hidden="true">/</span>
                <span className="text-amber-300">
                  Conflicts: <strong>{batchSummary?.conflicts ?? 0}</strong>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={batchBusy || !batchSummary || batchSummary.valid === 0}
                  onClick={handleIngestValidBatch}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed rounded-md whitespace-nowrap shrink-0 transition-colors"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Ingest Passed ({batchSummary?.valid ?? 0})
                </button>
                <button
                  type="button"
                  disabled={batchBusy || batchItems.length === 0}
                  onClick={() => void runBatchValidation(batchItems)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 disabled:cursor-not-allowed rounded-md whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-cyan-400 ${batchBusy ? 'animate-spin' : ''}`} /> Re-validate
                </button>
                <button
                  type="button"
                  disabled={batchResults.length === 0}
                  onClick={handleExportBatchCsv}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 disabled:cursor-not-allowed rounded-md whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" /> CSV
                </button>
                <button
                  type="button"
                  disabled={!batchSummary}
                  onClick={() => {
                    if (!batchSummary) return;
                    const blob = new Blob(
                      [JSON.stringify({ summary: batchSummary, results: batchResults }, null, 2)],
                      { type: 'application/json' }
                    );
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `schema_batch_validation_report_${Date.now()}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 disabled:opacity-40 disabled:cursor-not-allowed rounded-md whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-cyan-400" /> JSON Report
                </button>
                <button
                  type="button"
                  disabled={batchBusy || batchItems.length === 0}
                  onClick={() => {
                    setBatchItems([]);
                    setBatchResults([]);
                    setBatchSummary(null);
                    setBatchSearch('');
                    setBatchStatusFilter('all');
                    setBatchTypeFilter('all');
                    setExpandedRowKeys({});
                    setBatchBanner(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] hover:border-slate-600 disabled:opacity-40 disabled:cursor-not-allowed rounded-md whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear
                </button>
              </div>
            </div>

            {/* Search & Filter Toolbar */}
            <div className="px-4 py-3 border-b border-[#1E293B] bg-[#0B0E17] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <div className="relative flex-1 min-w-[240px] max-w-xl">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={batchSearch}
                    onChange={(e) => setBatchSearch(e.target.value)}
                    placeholder="Search file name, record ID, schema, JSON path (/dtc_details/obd2_code), keyword, or error..."
                    className="w-full pl-8 pr-8 py-1.5 text-xs bg-[#111827] border border-[#1E293B] rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                  />
                  {batchSearch && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setBatchSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {batchRecordTypes.length > 0 && (
                  <select
                    aria-label="Filter by record type"
                    value={batchTypeFilter}
                    onChange={(e) => setBatchTypeFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs font-mono bg-[#111827] border border-[#1E293B] rounded-md text-slate-300 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="all">All Types</option>
                    {batchRecordTypes.map((rt) => (
                      <option key={rt} value={rt}>
                        {rt}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1 font-mono text-[11px]">
                {(
                  [
                    ['all', `All (${batchResults.length})`],
                    ['valid', `Passed (${batchResults.filter((r) => r.valid && !r.duplicate_of).length})`],
                    ['failed', `Failed (${batchResults.filter((r) => !r.valid).length})`],
                    [
                      'flagged',
                      `Conflicts/Dups (${
                        batchResults.filter((r) => Boolean(r.duplicate_of) || r.conflicts.length > 0).length
                      })`,
                    ],
                  ] as Array<['all' | 'failed' | 'valid' | 'flagged', string]>
                ).map(([filterKey, label]) => (
                  <button
                    key={filterKey}
                    type="button"
                    onClick={() => setBatchStatusFilter(filterKey)}
                    className={`px-2.5 py-1 rounded border transition-colors whitespace-nowrap shrink-0 ${
                      batchStatusFilter === filterKey
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                        : 'bg-[#111827] text-slate-400 border-[#1E293B] hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Searchable Validation Results & Error Details Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                  <tr>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap w-8">
                      <span className="sr-only">Expand</span>
                    </th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('fileName')}
                        className="inline-flex items-center gap-1 hover:text-slate-200"
                      >
                        Source File <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">Record ID & Schema</th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('status')}
                        className="inline-flex items-center gap-1 hover:text-slate-200"
                      >
                        Pass / Fail Status <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('completeness')}
                        className="inline-flex items-center gap-1 hover:text-slate-200"
                      >
                        Units & Completeness <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleSort('errors')}
                        className="inline-flex items-center gap-1 hover:text-slate-200"
                      >
                        Draft 2020-12 Error Details & Findings <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B] align-top">
                  {batchBusy && batchResults.length === 0 ? (
                    Array.from({ length: 3 }).map((_, idx) => (
                      <tr key={`skeleton-${idx}`} className="animate-pulse">
                        <td className="py-3.5 px-3"><div className="h-3.5 w-3.5 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-44 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-36 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-20 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-28 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-64 rounded bg-slate-800" /></td>
                        <td className="py-3.5 px-3"><div className="h-3.5 w-16 rounded bg-slate-800 ml-auto" /></td>
                      </tr>
                    ))
                  ) : batchResults.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 px-6 text-center">
                        <div className="max-w-lg mx-auto space-y-2.5">
                          <p className="text-sm font-medium text-slate-200">
                            No JSON files validated yet
                          </p>
                          <p className="text-xs text-slate-400 leading-relaxed">
                            Drag and drop multiple automotive JSON files into the area above to check them against the 7 JSON Schema Draft 2020-12 definitions and inspect field-level validation errors here.
                          </p>
                          <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => batchFileInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap"
                            >
                              <Upload className="w-3.5 h-3.5" /> Select JSON Files
                            </button>
                            <button
                              type="button"
                              onClick={handleLoadDemoBatch}
                              className="px-3 py-1.5 text-xs font-medium text-cyan-300 bg-[#0B0E17] border border-cyan-500/40 hover:bg-cyan-500/10 rounded-md whitespace-nowrap"
                            >
                              Load Demo Batch (4)
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : filteredBatchRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        No batch records match &quot;{batchSearch || batchStatusFilter}&quot;.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setBatchSearch('');
                            setBatchStatusFilter('all');
                            setBatchTypeFilter('all');
                          }}
                          className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2 ml-1"
                        >
                          Reset filters
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredBatchRows.map((row) => {
                      const rowKey = `${row.index}-${row.fileName}`;
                      const isExpanded = Boolean(expandedRowKeys[rowKey]);
                      const normEntries = Object.values(row.normalized_units);
                      const sizeLabel = formatByteSize(row.fileSize);
                      const structuredErrors: SchemaErrorDetail[] =
                        row.error_details && row.error_details.length > 0
                          ? row.error_details
                          : row.errors.map((e) => ({
                              path: '/',
                              keyword: 'schema',
                              message: e,
                              schema_path: '#',
                            }));
                      const sourceItem = batchItems[row.index];

                      return (
                        <React.Fragment key={rowKey}>
                          <tr
                            onClick={() =>
                              setExpandedRowKeys((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))
                            }
                            className={`cursor-pointer transition-colors ${
                              isExpanded ? 'bg-[#151D2E]/70' : 'hover:bg-[#151D2E]/40'
                            }`}
                          >
                            <td className="py-3 px-3 text-slate-400">
                              <button
                                type="button"
                                aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
                                className="p-0.5 text-slate-400 hover:text-cyan-300"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </td>

                            <td className="py-3 px-3 font-mono text-slate-200 whitespace-nowrap">
                              <div>{row.fileName}</div>
                              <div className="text-[11px] text-slate-500 tabular-nums">
                                Row #{row.index + 1}
                                {sizeLabel ? ` · ${sizeLabel}` : ''}
                              </div>
                            </td>

                            <td className="py-3 px-3 font-mono whitespace-nowrap">
                              <div className="text-cyan-300">{row.record_id}</div>
                              <div className="text-[11px] text-slate-500">
                                {row.schema_file ?? row.record_type}
                              </div>
                            </td>

                            <td className="py-3 px-3 font-mono whitespace-nowrap">
                              {!row.valid ? (
                                <span className="inline-flex items-center gap-1.5 text-rose-400 font-semibold">
                                  <XCircle className="w-3.5 h-3.5 shrink-0" />
                                  FAIL ({structuredErrors.length})
                                </span>
                              ) : row.duplicate_of ? (
                                <span className="inline-flex items-center gap-1.5 text-amber-400 font-semibold">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  DUPLICATE
                                </span>
                              ) : row.conflicts.length > 0 ? (
                                <span className="inline-flex items-center gap-1.5 text-amber-300 font-semibold">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  PASS · {row.conflicts.length} CONFLICT
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-semibold">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  PASS
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-3 font-mono tabular-nums text-[11px] text-slate-300">
                              <div className="text-slate-400 mb-0.5">
                                {(row.completeness * 100).toFixed(0)}% complete
                              </div>
                              {normEntries.length > 0 ? (
                                <div className="space-y-0.5 max-w-[200px]">
                                  {normEntries.slice(0, 2).map((entry, idx) => (
                                    <div key={idx} className="truncate text-cyan-300/90">
                                      {formatNormalizedBadgeText(entry, 'dual')}
                                    </div>
                                  ))}
                                  {normEntries.length > 2 && (
                                    <div className="text-slate-500">
                                      +{normEntries.length - 2} more unit(s)
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-600">No convertible units</span>
                              )}
                            </td>

                            <td className="py-3 px-3 space-y-1 min-w-[280px]">
                              {structuredErrors.length > 0 && (
                                <div className="space-y-1 font-mono text-[11px]">
                                  {structuredErrors.slice(0, isExpanded ? structuredErrors.length : 2).map((err, i) => (
                                    <div key={i} className="text-rose-300">
                                      <span className="text-rose-400 font-semibold">{err.path}</span>{' '}
                                      <span className="text-slate-500">[{err.keyword}]</span>{' '}
                                      <span>{err.message}</span>
                                    </div>
                                  ))}
                                  {!isExpanded && structuredErrors.length > 2 && (
                                    <div className="text-cyan-400 text-[11px]">
                                      +{structuredErrors.length - 2} more error(s) — click row to inspect
                                    </div>
                                  )}
                                </div>
                              )}
                              {row.duplicate_of && (
                                <div className="font-mono text-[11px] text-amber-300">
                                  Duplicate hash/ID matches existing record: {row.duplicate_of}
                                </div>
                              )}
                              {row.conflicts.map((conf, i) => (
                                <div key={i} className="font-mono text-[11px] text-amber-300">
                                  Conflict on {conf.field_path}: incoming &quot;{conf.incoming_value}&quot; vs stored &quot;{conf.existing_value}&quot; (OEM protected)
                                </div>
                              ))}
                              {row.warnings.map((w, i) => (
                                <div key={i} className="text-[11px] text-slate-400">
                                  Warning: {w}
                                </div>
                              ))}
                              {row.valid &&
                                !row.duplicate_of &&
                                row.conflicts.length === 0 &&
                                row.warnings.length === 0 && (
                                  <span className="text-[11px] text-emerald-400/90">
                                    Passed strict Draft 2020-12 validation — ready for SQLite + RAG ingestion.
                                  </span>
                                )}
                            </td>

                            <td
                              className="py-3 px-3 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleInspectRowInEditor(row)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-cyan-300 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded whitespace-nowrap"
                                >
                                  <Code2 className="w-3 h-3" /> Inspect
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Remove ${row.fileName} from batch`}
                                  onClick={() => void handleRemoveBatchRow(row.index)}
                                  className="p-1 text-slate-500 hover:text-rose-400 rounded"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>

                          {/* Expandable Draft 2020-12 Structured Error & Payload Drawer */}
                          {isExpanded && (
                            <tr className="bg-[#080C15]">
                              <td colSpan={7} className="px-6 py-4 border-t border-[#1E293B]/80">
                                <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                                  <div className="xl:col-span-7 space-y-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                      <span className="font-semibold text-slate-200">
                                        Draft 2020-12 Diagnostic Breakdown
                                      </span>
                                      <span className="font-mono text-[11px] text-slate-400">
                                        Schema: {row.schema_file ?? 'Unmatched'} · Type: {row.record_type}
                                      </span>
                                    </div>

                                    {structuredErrors.length > 0 ? (
                                      <div className="border border-[#1E293B] rounded-md overflow-hidden">
                                        <table className="w-full text-left text-[11px] font-mono">
                                          <thead className="bg-[#0B0E17] text-slate-400 border-b border-[#1E293B]">
                                            <tr>
                                              <th className="py-2 px-3 font-medium">JSON Path</th>
                                              <th className="py-2 px-3 font-medium">Rule</th>
                                              <th className="py-2 px-3 font-medium">Validation Error</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-[#1E293B]">
                                            {structuredErrors.map((err, errIdx) => (
                                              <tr key={errIdx} className="bg-[#0E1422]">
                                                <td className="py-2 px-3 text-rose-300 whitespace-nowrap">
                                                  {err.path}
                                                </td>
                                                <td className="py-2 px-3 text-amber-300 whitespace-nowrap">
                                                  {err.keyword}
                                                </td>
                                                <td className="py-2 px-3 text-slate-200">
                                                  <div>{err.message}</div>
                                                  {err.schema_path && (
                                                    <div className="text-[10px] text-slate-500 mt-0.5">
                                                      Pointer: {err.schema_path}
                                                    </div>
                                                  )}
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>
                                      </div>
                                    ) : (
                                      <div className="text-xs text-emerald-300 bg-emerald-950/20 border border-emerald-900/50 rounded-md px-3.5 py-2.5">
                                        All Draft 2020-12 schema constraints passed with zero validation errors.
                                      </div>
                                    )}

                                    {normEntries.length > 0 && (
                                      <div className="pt-1 space-y-1">
                                        <div className="text-[11px] font-mono text-cyan-400">
                                          Auto-Normalized Automotive Units ({normEntries.length})
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
                                          {Object.entries(row.normalized_units).map(([fieldKey, entry]) => (
                                            <div
                                              key={fieldKey}
                                              className="px-2.5 py-1.5 rounded bg-[#0E1422] border border-[#1E293B] text-slate-300"
                                            >
                                              <span className="text-slate-500">{fieldKey}:</span>{' '}
                                              <span className="text-cyan-300">
                                                {formatNormalizedBadgeText(entry, 'dual')}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>

                                  <div className="xl:col-span-5 space-y-2">
                                    <div className="flex items-center justify-between gap-2 text-xs">
                                      <span className="font-semibold text-slate-200">Uploaded JSON Payload</span>
                                      <button
                                        type="button"
                                        onClick={() => handleInspectRowInEditor(row)}
                                        className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                                      >
                                        Open in Single Schema Inspector
                                      </button>
                                    </div>
                                    <pre className="text-[11px] font-mono text-slate-300 bg-[#050810] border border-[#1E293B] rounded-md p-3 max-h-56 overflow-auto leading-relaxed">
                                      {sourceItem?.record !== undefined
                                        ? JSON.stringify(sourceItem.record, null, 2)
                                        : `// Unparseable JSON file: ${row.fileName}\n// ${sourceItem?.parseError ?? 'Unknown syntax error'}`}
                                    </pre>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: SINGLE DRAFT 2020-12 VALIDATOR */}
      {subTab === 'validator' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: 7 Specialized Schemas Viewer */}
          <div className="lg:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="p-4 border-b border-[#1E293B] space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-100">
                JSON Schema Draft 2020-12 Definitions (7 Domains)
              </h3>
              <div className="flex flex-wrap gap-1">
                {schemas.map((s) => (
                  <button
                    key={s.record_type}
                    type="button"
                    onClick={() => loadSampleForType(s.record_type)}
                    className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors ${
                      selectedSchemaType === s.record_type
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                        : 'bg-[#0B0E17] text-slate-400 border-[#1E293B] hover:text-slate-200'
                    }`}
                  >
                    {s.filename}
                  </button>
                ))}
              </div>
            </div>
            <div className="p-4 bg-[#070A12]">
              <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto max-h-[540px] leading-relaxed">
                {activeSchema ? JSON.stringify(activeSchema.schema, null, 2) : 'Loading schema...'}
              </pre>
            </div>
          </div>

          {/* Right: Live Payload Editor & Validator */}
          <div className="lg:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">
                Live Payload Validator & Unit Normalizer
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRunValidation}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap"
                >
                  <FileCheck2 className="w-3.5 h-3.5" /> Validate JSON
                </button>
                <button
                  type="button"
                  onClick={handleSaveRecord}
                  disabled={busy}
                  className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0E17] border border-[#1E293B] hover:border-cyan-500/50 rounded-md whitespace-nowrap"
                >
                  Ingest to SQLite
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3">
              <textarea
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                rows={16}
                spellCheck={false}
                className="w-full p-3 text-xs font-mono bg-[#070A12] border border-[#1E293B] rounded-md text-slate-200 focus:outline-none focus:border-cyan-500 leading-relaxed"
              />

              {parseError && (
                <div className="text-xs px-3 py-2 rounded-md bg-rose-950/30 border border-rose-800/60 text-rose-200">
                  {parseError}
                </div>
              )}

              {statusMessage && (
                <div className="text-xs px-3 py-2 rounded-md bg-emerald-950/30 border border-emerald-800/60 text-emerald-200">
                  {statusMessage}
                </div>
              )}

              {validationResult && (
                <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono">
                      {validationResult.valid ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-400">
                          <CheckCircle2 className="w-4 h-4" /> VALID (Draft 2020-12)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-rose-400">
                          <AlertTriangle className="w-4 h-4" /> SCHEMA FAILED ({validationResult.errors.length} errors)
                        </span>
                      )}
                    </div>
                    <div className="font-mono tabular-nums text-slate-400">
                      Type: {validationResult.record_type} · Completeness: {(validationResult.completeness * 100).toFixed(0)}%
                    </div>
                  </div>

                  {validationResult.errors.length > 0 && (
                    <ul className="space-y-1 font-mono text-rose-300 list-disc pl-4">
                      {validationResult.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  )}

                  {validationResult.duplicate_of && (
                    <div className="text-amber-300">
                      Duplicate content hash detected — matches existing record{' '}
                      <span className="font-mono">{validationResult.duplicate_of}</span>.
                    </div>
                  )}

                  {validationResult.conflicts.length > 0 && (
                    <div className="text-amber-300">
                      {validationResult.conflicts.length} cross-source electrical specification conflict(s) detected — existing verified OEM record will NOT be silently overwritten.
                    </div>
                  )}

                  {Object.keys(validationResult.normalized_units).length > 0 && (
                    <div className="pt-2 border-t border-[#1E293B] font-mono tabular-nums text-slate-400 space-y-1">
                      <div className="text-cyan-400">Auto-Normalized SI & Imperial Units:</div>
                      {Object.entries(validationResult.normalized_units).map(([k, v]) => (
                        <div key={k} className="text-[11px]">
                          <span className="text-slate-300">{k}:</span>{' '}
                          <span className="text-cyan-300">{formatNormalizedBadgeText(v, 'dual')}</span>{' '}
                          <span className="text-slate-500">(raw: &quot;{v.original}&quot;)</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SPECIFICATION CONFLICTS AUDIT */}
      {subTab === 'conflicts' && (
        <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1E293B]">
            <h3 className="text-sm font-semibold text-slate-100">
              Cross-Source Specification Conflict Audit
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Conflicting electrical values from aftermarket or secondary sources never silently overwrite verified OEM records. Adjudicate discrepancies explicitly below.
            </p>
          </div>

          {conflicts.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              No cross-source electrical specification conflicts recorded.
            </div>
          ) : (
            <div className="divide-y divide-[#1E293B]">
              {conflicts.map((conf) => (
                <div key={conf.conflict_id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                    <div className="flex flex-wrap items-center gap-2">
                      {conf.status === 'open' ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5" /> OPEN CONFLICT
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" /> RESOLVED ({conf.status})
                        </span>
                      )}
                      <span className="text-slate-500">·</span>
                      <span className="text-cyan-400">{conf.field_path}</span>
                      <span className="text-slate-500">·</span>
                      <button
                        type="button"
                        onClick={() => onJumpToRecord(conf.existing_record_id)}
                        className="text-slate-300 hover:text-cyan-300 underline underline-offset-2"
                      >
                        {conf.existing_record_id}
                      </button>
                    </div>
                    <span className="text-slate-500 tabular-nums">{conf.detected_at}</span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-3.5 space-y-1">
                      <div className="text-emerald-400 font-medium">Existing Stored Specification</div>
                      <div className="font-mono text-slate-100">{conf.existing_value}</div>
                      <div className="text-slate-500">{conf.existing_source}</div>
                    </div>
                    <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-3.5 space-y-1">
                      <div className="text-amber-400 font-medium">Incoming Conflicting Value</div>
                      <div className="font-mono text-slate-100">{conf.incoming_value}</div>
                      <div className="text-slate-500">{conf.incoming_source}</div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolveConflict(conf.conflict_id, 'kept_existing')}
                      className="px-3 py-1.5 text-xs font-medium text-emerald-300 border border-emerald-500/40 rounded-md hover:bg-emerald-500/10"
                    >
                      Keep Existing OEM Spec
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolveConflict(conf.conflict_id, 'annotated_both')}
                      className="px-3 py-1.5 text-xs font-medium text-cyan-300 border border-cyan-500/40 rounded-md hover:bg-cyan-500/10"
                    >
                      Annotate Both Sources
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolveConflict(conf.conflict_id, 'accepted_incoming')}
                      className="px-3 py-1.5 text-xs font-medium text-slate-300 border border-[#1E293B] rounded-md hover:border-slate-500"
                    >
                      Accept Incoming Value
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2B: ZERO-FABRICATION QUARANTINE QUEUE */}
      {subTab === 'quarantine' && (
        <QuarantineConsole
          userRole={userRole}
          isSignedIn={isSignedIn}
          onRequestSignIn={onRequestSignIn}
          onPromoted={() => {
            void onRefreshAll();
          }}
        />
      )}

      {/* TAB 3: RAG CHUNKS & EMBEDDING-READY TEXT */}
      {subTab === 'rag' && (
        <div className="border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Embedding-Ready RAG Chunks ({chunks.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Every chunk retains vehicle specificity, source tier, verification status, and provenance attribution for local vector or BM25 ingestion.
              </p>
            </div>
          </div>
          <div className="divide-y divide-[#1E293B] max-h-[640px] overflow-y-auto">
            {chunks.map((ch) => (
              <div key={ch.chunk_id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-cyan-400">{ch.chunk_id}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-300">{ch.vehicle_key}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-400">{ch.source_tier}</span>
                  </div>
                  <span className="text-slate-500 tabular-nums">~{ch.token_estimate} tokens</span>
                </div>
                <pre className="text-xs font-mono text-slate-300 bg-[#070A12] border border-[#1E293B] rounded p-3 whitespace-pre-wrap leading-relaxed">
                  {ch.content}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
