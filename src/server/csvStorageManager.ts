import fs from 'fs';
import JSZip from 'jszip';
import path from 'path';
import type {
  AutomotiveRecord,
  CsvBrandNode,
  CsvDatabaseTree,
  CsvFileEntry,
  CsvFilePreview,
  CsvManufacturerNode,
  CsvModelNode,
  CsvYearNode,
  RecordType,
} from '../types/automotive';
import { getAllRecords } from './database';

export const CSV_DATABASE_ROOT = path.resolve(process.cwd(), 'output', 'csv_database');

const CATEGORY_CSV_FILENAMES: Record<RecordType, string> = {
  vehicle_identification: 'vehicle_identification.csv',
  ecu_pinout: 'ecu_pinout.csv',
  sensor_specification: 'sensor_specification.csv',
  oscilloscope_waveform: 'oscilloscope_waveform.csv',
  component_specification: 'component_specification.csv',
  dtc_record: 'dtc_record.csv',
  diagnostic_procedure: 'diagnostic_procedure.csv',
};

/**
 * Strictly sanitizes a single filesystem directory segment (blocks traversal, slashes, null bytes).
 */
export function sanitizePathSegment(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/\0/g, '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\.\.+/g, '')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Verifies a relative path resolves strictly inside CSV_DATABASE_ROOT.
 */
export function resolveConfinedCsvPath(relativePath: string): string {
  if (!relativePath || relativePath.includes('\0')) {
    throw new Error('Invalid CSV file path.');
  }
  const normalized = path.resolve(CSV_DATABASE_ROOT, relativePath);
  if (!normalized.startsWith(CSV_DATABASE_ROOT + path.sep)) {
    throw new Error('Access denied: requested path escapes the CSV database root.');
  }
  return normalized;
}

/**
 * RFC 4180 CSV cell escaping with formula-injection neutralization for spreadsheet safety.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'string' ? value : JSON.stringify(value);
  // Neutralize spreadsheet formula prefix characters when exported to CSV
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function serializeCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

export function resolveHierarchyForRecord(record: AutomotiveRecord): {
  brand: string;
  manufacturer: string;
  model: string;
  year: string;
} {
  const rawManufacturer = record.vehicle.manufacturer?.trim() || null;
  const rawBrand = record.vehicle.brand?.trim() || rawManufacturer || 'Generic_Automotive';
  const manufacturer = sanitizePathSegment(rawManufacturer || rawBrand, 'Generic_OEM');
  const brand = sanitizePathSegment(rawBrand, 'Generic_Automotive');
  const model = sanitizePathSegment(record.vehicle.model, 'Universal_Platform');

  let yearLabel = 'Unspecified_Year';
  if (record.vehicle.year_start && record.vehicle.year_end) {
    yearLabel =
      record.vehicle.year_start === record.vehicle.year_end
        ? String(record.vehicle.year_start)
        : `${record.vehicle.year_start}-${record.vehicle.year_end}`;
  } else if (record.vehicle.year_start) {
    yearLabel = String(record.vehicle.year_start);
  }
  const year = sanitizePathSegment(yearLabel, 'Unspecified_Year');

  return { brand, manufacturer, model, year };
}

function buildCategoryCsvContent(recordType: RecordType, items: AutomotiveRecord[]): string {
  const baseHeaders = [
    'record_id',
    'brand',
    'manufacturer',
    'model',
    'year_range',
    'engine_code',
    'component_name',
    'component_type',
    'part_number',
    'source_tier',
    'verification_status',
    'source_url',
    'extracted_at',
    'provenance_fields_count',
  ];

  const baseCells = (r: AutomotiveRecord) => {
    const h = resolveHierarchyForRecord(r);
    return [
      r.record_id,
      h.brand,
      h.manufacturer,
      h.model,
      h.year,
      r.vehicle.engine_code ?? '',
      r.component.name ?? '',
      r.component.component_type ?? '',
      r.component.part_number ?? '',
      r.source.source_tier,
      r.data_quality.verification_status,
      r.source.source_url ?? '',
      r.source.extracted_at ?? '',
      r.field_provenance ? Object.keys(r.field_provenance).length : 0,
    ];
  };

  switch (recordType) {
    case 'ecu_pinout': {
      const headers = [
        ...baseHeaders,
        'connector_id',
        'pin_number',
        'terminal_id',
        'wire_color',
        'wire_gauge',
        'function',
        'circuit_group',
        'expected_voltage_koeo',
        'expected_voltage_idle',
      ];
      const rows: Array<Array<unknown>> = [];
      for (const r of items) {
        if (r.pin_configuration.length === 0) {
          rows.push([...baseCells(r), '', '', '', '', '', '', '', '', '']);
        } else {
          for (const pin of r.pin_configuration) {
            rows.push([
              ...baseCells(r),
              pin.connector_id ?? '',
              pin.pin_number ?? pin.pin ?? '',
              pin.terminal_id ?? pin.terminal ?? '',
              pin.wire_color ?? '',
              pin.wire_gauge ?? '',
              pin.function ?? '',
              pin.circuit_group ?? '',
              pin.expected_voltage_koeo ?? pin.expected_voltage ?? '',
              pin.expected_voltage_idle ?? '',
            ]);
          }
        }
      }
      return serializeCsv(headers, rows);
    }

    case 'oscilloscope_waveform': {
      const headers = [
        ...baseHeaders,
        'signal_type',
        'expected_amplitude',
        'frequency',
        'duty_cycle',
        'time_base',
        'voltage_scale',
        'coupling',
        'trigger_edge',
        'normal_waveform_description',
        'abnormal_characteristics',
      ];
      const rows = items.map((r) => [
        ...baseCells(r),
        r.waveform_profile?.signal_type ?? '',
        r.waveform_profile?.expected_amplitude ?? r.technical_specifications.signal_voltage ?? '',
        r.waveform_profile?.frequency ?? r.technical_specifications.frequency ?? '',
        r.waveform_profile?.duty_cycle ?? r.technical_specifications.duty_cycle ?? '',
        r.waveform_profile?.time_base ?? '',
        r.waveform_profile?.voltage_scale ?? '',
        r.waveform_profile?.coupling ?? '',
        r.waveform_profile?.trigger_edge ?? '',
        r.waveform_profile?.normal_waveform_description ?? '',
        (r.waveform_profile?.abnormal_waveform_characteristics ?? []).join(' ; '),
      ]);
      return serializeCsv(headers, rows);
    }

    case 'dtc_record': {
      const headers = [
        ...baseHeaders,
        'obd2_code',
        'manufacturer_code',
        'severity',
        'description',
        'possible_causes',
        'required_tools',
        'repair_verification',
      ];
      const rows = items.map((r) => [
        ...baseCells(r),
        r.dtc_details?.obd2_code ?? '',
        r.dtc_details?.manufacturer_code ?? '',
        r.dtc_details?.severity ?? '',
        r.dtc_details?.description ?? '',
        (r.dtc_details?.possible_causes ?? []).join(' ; '),
        (r.dtc_details?.required_tools ?? []).join(' ; '),
        (r.dtc_details?.repair_verification_procedure ?? []).join(' ; '),
      ]);
      return serializeCsv(headers, rows);
    }

    case 'diagnostic_procedure': {
      const headers = [
        ...baseHeaders,
        'test_method',
        'required_instruments',
        'safety_precautions',
        'pass_criteria',
        'fail_criteria',
        'diagnostic_steps',
      ];
      const rows = items.map((r) => [
        ...baseCells(r),
        r.procedure_metadata?.test_method ?? '',
        (r.procedure_metadata?.required_instruments ?? []).join(' ; '),
        (r.procedure_metadata?.safety_precautions ?? []).join(' ; '),
        r.procedure_metadata?.pass_criteria ?? '',
        r.procedure_metadata?.fail_criteria ?? '',
        r.diagnostic_procedure.join(' | '),
      ]);
      return serializeCsv(headers, rows);
    }

    case 'vehicle_identification': {
      const headers = [
        ...baseHeaders,
        'generation',
        'engine_displacement',
        'fuel_type',
        'transmission_type',
        'ecu_manufacturer',
        'ecu_model',
        'ecu_part_number',
        'diagnostic_protocol',
      ];
      const rows = items.map((r) => [
        ...baseCells(r),
        r.vehicle.generation ?? '',
        r.vehicle.engine_displacement ?? '',
        r.vehicle.fuel_type ?? '',
        r.vehicle.transmission_type ?? '',
        r.vehicle.ecu_manufacturer ?? '',
        r.vehicle.ecu_model ?? '',
        r.vehicle.ecu_part_number ?? '',
        r.technical_specifications.diagnostic_protocol ?? '',
      ]);
      return serializeCsv(headers, rows);
    }

    case 'sensor_specification':
    case 'component_specification':
    default: {
      const headers = [
        ...baseHeaders,
        'operating_voltage',
        'reference_voltage',
        'resistance',
        'signal_voltage',
        'frequency',
        'duty_cycle',
        'waveform_type',
        'current_consumption',
        'ground_voltage_drop_limit',
        'measurement_conditions',
        'related_dtcs',
      ];
      const rows = items.map((r) => [
        ...baseCells(r),
        r.technical_specifications.operating_voltage ?? '',
        r.technical_specifications.reference_voltage ?? '',
        r.technical_specifications.resistance ?? '',
        r.technical_specifications.signal_voltage ?? '',
        r.technical_specifications.frequency ?? '',
        r.technical_specifications.duty_cycle ?? '',
        r.technical_specifications.waveform_type ?? '',
        r.technical_specifications.current_consumption ?? '',
        r.technical_specifications.ground_voltage_drop_limit ?? '',
        r.technical_specifications.measurement_conditions ?? '',
        r.related_dtcs.join(' ; '),
      ]);
      return serializeCsv(headers, rows);
    }
  }
}

function buildMasterIndexCsv(items: AutomotiveRecord[]): string {
  const headers = [
    'record_id',
    'record_type',
    'category_csv_file',
    'brand',
    'manufacturer',
    'model',
    'year_range',
    'engine_code',
    'component_name',
    'source_tier',
    'verification_status',
    'completeness',
    'source_url',
    'extracted_at',
  ];
  const rows = items.map((r) => {
    const h = resolveHierarchyForRecord(r);
    return [
      r.record_id,
      r.record_type,
      CATEGORY_CSV_FILENAMES[r.record_type],
      h.brand,
      h.manufacturer,
      h.model,
      h.year,
      r.vehicle.engine_code ?? '',
      r.component.name ?? '',
      r.source.source_tier,
      r.data_quality.verification_status,
      r.data_quality.completeness ?? '',
      r.source.source_url ?? '',
      r.source.extracted_at ?? '',
    ];
  });
  return serializeCsv(headers, rows);
}

/**
 * Rebuilds the entire Brand / Manufacturer / Model / Year per-category CSV + master_index.csv hierarchy
 * strictly inside output/csv_database/.
 */
export function rebuildCsvDatabaseFromSqlite(): CsvDatabaseTree {
  const records = getAllRecords();

  if (fs.existsSync(CSV_DATABASE_ROOT)) {
    fs.rmSync(CSV_DATABASE_ROOT, { recursive: true, force: true });
  }
  fs.mkdirSync(CSV_DATABASE_ROOT, { recursive: true });

  // Group records by Brand -> Manufacturer -> Model -> Year
  const grouped = new Map<
    string,
    Map<string, Map<string, Map<string, AutomotiveRecord[]>>>
  >();

  for (const rec of records) {
    const { brand, manufacturer, model, year } = resolveHierarchyForRecord(rec);
    if (!grouped.has(brand)) grouped.set(brand, new Map());
    const mfrMap = grouped.get(brand)!;
    if (!mfrMap.has(manufacturer)) mfrMap.set(manufacturer, new Map());
    const modelMap = mfrMap.get(manufacturer)!;
    if (!modelMap.has(model)) modelMap.set(model, new Map());
    const yearMap = modelMap.get(model)!;
    if (!yearMap.has(year)) yearMap.set(year, []);
    yearMap.get(year)!.push(rec);
  }

  let totalCsvFiles = 0;
  const now = new Date().toISOString();

  // Write global_master_index.csv
  const globalRel = 'global_master_index.csv';
  const globalPath = resolveConfinedCsvPath(globalRel);
  const globalCsvContent = buildMasterIndexCsv(records);
  fs.writeFileSync(globalPath, globalCsvContent, 'utf-8');
  totalCsvFiles++;

  const globalIndexFile: CsvFileEntry = {
    relativePath: globalRel,
    fileName: 'global_master_index.csv',
    category: 'master_index',
    rowCount: records.length,
    sizeBytes: Buffer.byteLength(globalCsvContent, 'utf-8'),
    updatedAt: now,
  };

  const brandNodes: CsvBrandNode[] = [];

  for (const [brand, mfrMap] of Array.from(grouped.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    const mfrNodes: CsvManufacturerNode[] = [];
    let brandTotal = 0;

    for (const [manufacturer, modelMap] of Array.from(mfrMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const modelNodes: CsvModelNode[] = [];
      let mfrTotal = 0;

      for (const [model, yearMap] of Array.from(modelMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        const yearNodes: CsvYearNode[] = [];
        let modelTotal = 0;

        for (const [year, yearRecords] of Array.from(yearMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
          const folderRel = path.posix.join(brand, manufacturer, model, year);
          const folderAbs = resolveConfinedCsvPath(folderRel);
          fs.mkdirSync(folderAbs, { recursive: true });

          const files: CsvFileEntry[] = [];

          // 1. Folder master_index.csv
          const masterRel = path.posix.join(folderRel, 'master_index.csv');
          const masterAbs = resolveConfinedCsvPath(masterRel);
          const masterCsv = buildMasterIndexCsv(yearRecords);
          fs.writeFileSync(masterAbs, masterCsv, 'utf-8');
          totalCsvFiles++;
          files.push({
            relativePath: masterRel,
            fileName: 'master_index.csv',
            category: 'master_index',
            rowCount: yearRecords.length,
            sizeBytes: Buffer.byteLength(masterCsv, 'utf-8'),
            updatedAt: now,
          });

          // 2. Per-category CSV files for every record_type present in this Brand/Mfr/Model/Year folder
          const byType = new Map<RecordType, AutomotiveRecord[]>();
          for (const rec of yearRecords) {
            if (!byType.has(rec.record_type)) byType.set(rec.record_type, []);
            byType.get(rec.record_type)!.push(rec);
          }

          for (const [rtype, typedRecords] of Array.from(byType.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
            const fileName = CATEGORY_CSV_FILENAMES[rtype];
            const fileRel = path.posix.join(folderRel, fileName);
            const fileAbs = resolveConfinedCsvPath(fileRel);
            const csvText = buildCategoryCsvContent(rtype, typedRecords);
            fs.writeFileSync(fileAbs, csvText, 'utf-8');
            totalCsvFiles++;

            const dataRowCount = Math.max(0, csvText.trim().split(/\r?\n/).length - 1);
            files.push({
              relativePath: fileRel,
              fileName,
              category: rtype,
              rowCount: dataRowCount,
              sizeBytes: Buffer.byteLength(csvText, 'utf-8'),
              updatedAt: now,
            });
          }

          yearNodes.push({ year, files, totalRecords: yearRecords.length });
          modelTotal += yearRecords.length;
        }

        modelNodes.push({ model, years: yearNodes, totalRecords: modelTotal });
        mfrTotal += modelTotal;
      }

      mfrNodes.push({ manufacturer, models: modelNodes, totalRecords: mfrTotal });
      brandTotal += mfrTotal;
    }

    brandNodes.push({ brand, manufacturers: mfrNodes, totalRecords: brandTotal });
  }

  return {
    rootLabel: 'output/csv_database',
    generatedAt: now,
    totalRecords: records.length,
    totalCsvFiles,
    globalIndexFile,
    brands: brandNodes,
  };
}

/**
 * Ensures the CSV directory exists and returns the current live tree.
 */
export function getCsvDatabaseTree(): CsvDatabaseTree {
  return rebuildCsvDatabaseFromSqlite();
}

/**
 * RFC 4180 CSV parser for safe inline preview of generated CSV files.
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (csvText[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

export function previewCsvFile(relativePath: string, maxRows = 100): CsvFilePreview {
  const abs = resolveConfinedCsvPath(relativePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error('Requested CSV file was not found.');
  }
  const content = fs.readFileSync(abs, 'utf-8');
  const parsed = parseCsvRows(content);
  const headers = parsed[0] ?? [];
  const dataRows = parsed.slice(1);
  return {
    relativePath: path.relative(CSV_DATABASE_ROOT, abs).replace(/\\/g, '/'),
    headers,
    rows: dataRows.slice(0, maxRows),
    totalRows: dataRows.length,
    truncated: dataRows.length > maxRows,
  };
}

export function readCsvFileRaw(relativePath: string): { fileName: string; content: string } {
  const abs = resolveConfinedCsvPath(relativePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error('Requested CSV file was not found.');
  }
  return {
    fileName: path.basename(abs),
    content: fs.readFileSync(abs, 'utf-8'),
  };
}

function collectAllFilesRecursive(dir: string, base: string, acc: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectAllFilesRecursive(full, base, acc);
    } else if (entry.isFile() && entry.name.endsWith('.csv')) {
      acc.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
}

export async function buildCsvDatabaseZipBuffer(): Promise<Buffer> {
  rebuildCsvDatabaseFromSqlite();
  const zip = new JSZip();
  const rootFolder = zip.folder('autoelectric_csv_database');
  if (!rootFolder) throw new Error('Failed to initialize CSV ZIP archive.');

  const relPaths: string[] = [];
  collectAllFilesRecursive(CSV_DATABASE_ROOT, CSV_DATABASE_ROOT, relPaths);
  for (const rel of relPaths.sort()) {
    const abs = resolveConfinedCsvPath(rel);
    rootFolder.file(rel, fs.readFileSync(abs, 'utf-8'));
  }

  return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
