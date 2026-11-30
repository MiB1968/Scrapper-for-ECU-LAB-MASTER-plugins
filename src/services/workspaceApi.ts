import type { AutomotiveRecord } from '../types/automotive';
import {
  classifyAutomotiveRecord,
  type RecordTrustClassification,
  type TrustClassificationTier,
} from '../utils/contentClassifier';

export const DRIVE_DATABASE_ROOT_FOLDER = 'AutoElectric Lab Pro Database';

export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  description?: string;
}

export interface DriveSyncProgress {
  completed: number;
  total: number;
  currentPath: string;
  currentRecordId: string;
  tier: TrustClassificationTier;
}

export interface DriveDatabaseSyncResult {
  rootFolderId: string;
  rootFolderUrl: string;
  totalProcessed: number;
  createdCount: number;
  updatedCount: number;
  manifestCount: number;
  tierCounts: Record<TrustClassificationTier, number>;
  syncedFiles: Array<{
    recordId: string;
    file: DriveFileSummary;
    folderPath: string;
    classification: RecordTrustClassification;
    action: 'created' | 'updated';
  }>;
  errors: Array<{ recordId: string; error: string }>;
}

export interface GoogleDocDetail {
  documentId: string;
  title: string;
  revisionId?: string;
  plainText: string;
  endIndex: number;
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  labelIds: string[];
}

async function googleFetchJson<T>(url: string, accessToken: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 204) {
    return {} as T;
  }

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { message: text };
  }

  if (!res.ok) {
    const apiErr = (parsed.error as { message?: string; status?: string } | undefined)?.message;
    const msg =
      apiErr || (typeof parsed.message === 'string' ? parsed.message : `Google API error (${res.status})`);
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return parsed as T;
}

function escapeDriveQueryLiteral(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

// ============================================================================
// GOOGLE DRIVE API (v3) — STRUCTURED BRAND / MODEL / YEAR / TIER DATABASE SYNC
// ============================================================================

export async function listDriveFiles(
  accessToken: string,
  options?: { search?: string; mimeType?: string; pageSize?: number }
): Promise<DriveFileSummary[]> {
  const clauses: string[] = ['trashed = false'];
  if (options?.mimeType) {
    clauses.push(`mimeType = '${escapeDriveQueryLiteral(options.mimeType)}'`);
  }
  if (options?.search && options.search.trim()) {
    clauses.push(`name contains '${escapeDriveQueryLiteral(options.search.trim())}'`);
  }

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(options?.pageSize ?? 25),
    orderBy: 'modifiedTime desc',
    fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink,description)',
  });

  const data = await googleFetchJson<{ files?: DriveFileSummary[] }>(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    accessToken
  );
  return data.files ?? [];
}

export async function ensureDriveFolder(
  accessToken: string,
  folderName: string,
  parentFolderId?: string,
  cache?: Map<string, string>
): Promise<string> {
  const cacheKey = `${parentFolderId ?? 'root'}::${folderName}`;
  if (cache?.has(cacheKey)) {
    return cache.get(cacheKey)!;
  }

  const clauses = [
    'trashed = false',
    "mimeType = 'application/vnd.google-apps.folder'",
    `name = '${escapeDriveQueryLiteral(folderName)}'`,
    parentFolderId ? `'${escapeDriveQueryLiteral(parentFolderId)}' in parents` : "'root' in parents",
  ];

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: '1',
    fields: 'files(id,name)',
  });

  const existing = await googleFetchJson<{ files?: Array<{ id: string; name: string }> }>(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    accessToken
  );

  if (existing.files && existing.files.length > 0) {
    const id = existing.files[0].id;
    cache?.set(cacheKey, id);
    return id;
  }

  const created = await googleFetchJson<{ id: string }>(
    'https://www.googleapis.com/drive/v3/files?fields=id,name',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentFolderId ? { parents: [parentFolderId] } : {}),
      }),
    }
  );

  cache?.set(cacheKey, created.id);
  return created.id;
}

export async function upsertJsonFileInFolder(
  accessToken: string,
  options: {
    fileName: string;
    parentFolderId: string;
    jsonObject: unknown;
    description?: string;
    appProperties?: Record<string, string>;
  }
): Promise<{ file: DriveFileSummary; action: 'created' | 'updated' }> {
  const safeName = options.fileName.endsWith('.json') ? options.fileName : `${options.fileName}.json`;
  const clauses = [
    'trashed = false',
    `name = '${escapeDriveQueryLiteral(safeName)}'`,
    `'${escapeDriveQueryLiteral(options.parentFolderId)}' in parents`,
  ];
  const findParams = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: '1',
    fields: 'files(id,name)',
  });
  const found = await googleFetchJson<{ files?: Array<{ id: string }> }>(
    `https://www.googleapis.com/drive/v3/files?${findParams.toString()}`,
    accessToken
  );

  const boundary = `autoelectric_sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const existingId = found.files?.[0]?.id;

  const metadata: Record<string, unknown> = {
    name: safeName,
    mimeType: 'application/json',
    ...(options.description ? { description: options.description.slice(0, 1000) } : {}),
    ...(options.appProperties ? { appProperties: options.appProperties } : {}),
  };
  if (!existingId) {
    metadata.parents = [options.parentFolderId];
  }

  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(options.jsonObject, null, 2),
    `--${boundary}--`,
  ].join('\r\n');

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink,description`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink,description';

  const file = await googleFetchJson<DriveFileSummary>(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  return { file, action: existingId ? 'updated' : 'created' };
}

/**
 * Classifies each automotive record (OEM Verified / Unverified / Low Rating),
 * extracts supporting evidence, creates the nested Drive folder hierarchy:
 *   AutoElectric Lab Pro Database / <Brand> / <Model> / <Year Model> / <Tier> / <record_id>.json
 * and maintains a _classification_summary.json evidence index per Year Model folder.
 */
export async function syncRecordsToGoogleDriveDatabase(
  accessToken: string,
  records: AutomotiveRecord[],
  onProgress?: (progress: DriveSyncProgress) => void
): Promise<DriveDatabaseSyncResult> {
  const folderCache = new Map<string, string>();
  const rootFolderId = await ensureDriveFolder(
    accessToken,
    DRIVE_DATABASE_ROOT_FOLDER,
    undefined,
    folderCache
  );

  const tierCounts: Record<TrustClassificationTier, number> = {
    'OEM Verified': 0,
    Unverified: 0,
    'Low Rating': 0,
  };
  const syncedFiles: DriveDatabaseSyncResult['syncedFiles'] = [];
  const errors: DriveDatabaseSyncResult['errors'] = [];
  let createdCount = 0;
  let updatedCount = 0;

  // Group classification entries by Year Model folder so we can upsert _classification_summary.json per Year Model
  const yearManifestGroups = new Map<
    string,
    {
      yearFolderId: string;
      brand: string;
      model: string;
      yearModel: string;
      items: Array<{
        record_id: string;
        record_type: string;
        component_name: string | null;
        classification: TrustClassificationTier;
        trust_score: number;
        supporting_evidence: string[];
        drive_file_id: string;
        drive_web_link: string | null;
        source_url: string | null;
      }>;
    }
  >();

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    const classification = classifyAutomotiveRecord(record);
    const { brand, model, yearModel, tier, fullPath } = classification.folderPath;

    onProgress?.({
      completed: i,
      total: records.length,
      currentPath: fullPath,
      currentRecordId: record.record_id,
      tier,
    });

    try {
      const brandFolderId = await ensureDriveFolder(accessToken, brand, rootFolderId, folderCache);
      const modelFolderId = await ensureDriveFolder(accessToken, model, brandFolderId, folderCache);
      const yearFolderId = await ensureDriveFolder(accessToken, yearModel, modelFolderId, folderCache);
      const tierFolderId = await ensureDriveFolder(accessToken, tier, yearFolderId, folderCache);

      const description = [
        `Classification: ${tier} (Score ${classification.score}/100)`,
        `Vehicle: ${brand} / ${model} / ${yearModel}`,
        `Supporting Evidence:`,
        ...classification.supportingEvidence.map((e) => `- ${e}`),
      ].join('\n');

      const { file, action } = await upsertJsonFileInFolder(accessToken, {
        fileName: `${record.record_id}.json`,
        parentFolderId: tierFolderId,
        jsonObject: record, // Kept strictly Draft 2020-12 compliant for clean re-import
        description,
        appProperties: {
          recordId: record.record_id.slice(0, 100),
          classificationTier: tier,
          trustScore: String(classification.score),
          vehicleBrand: brand.slice(0, 60),
          vehicleModel: model.slice(0, 60),
          vehicleYear: yearModel.slice(0, 30),
        },
      });

      if (action === 'created') createdCount += 1;
      else updatedCount += 1;
      tierCounts[tier] += 1;

      syncedFiles.push({
        recordId: record.record_id,
        file,
        folderPath: fullPath,
        classification,
        action,
      });

      const yearKey = `${brand}::${model}::${yearModel}`;
      if (!yearManifestGroups.has(yearKey)) {
        yearManifestGroups.set(yearKey, {
          yearFolderId,
          brand,
          model,
          yearModel,
          items: [],
        });
      }
      yearManifestGroups.get(yearKey)!.items.push({
        record_id: record.record_id,
        record_type: record.record_type,
        component_name: record.component.name,
        classification: tier,
        trust_score: classification.score,
        supporting_evidence: classification.supportingEvidence,
        drive_file_id: file.id,
        drive_web_link: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`,
        source_url: record.source.source_url,
      });
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401) {
        throw err; // Propagate expired OAuth token immediately so UI can prompt reconnect
      }
      errors.push({
        recordId: record.record_id,
        error: e.message || 'Failed to sync record to Google Drive.',
      });
    }
  }

  // Upsert a companion _classification_summary.json evidence index inside each Year Model folder
  let manifestCount = 0;
  for (const group of yearManifestGroups.values()) {
    try {
      await upsertJsonFileInFolder(accessToken, {
        fileName: '_classification_summary.json',
        parentFolderId: group.yearFolderId,
        description: `AutoElectric Lab Pro trust classification & supporting evidence manifest for ${group.brand} ${group.model} (${group.yearModel}).`,
        jsonObject: {
          generated_at: new Date().toISOString(),
          database_root: DRIVE_DATABASE_ROOT_FOLDER,
          vehicle_brand: group.brand,
          vehicle_model: group.model,
          year_model: group.yearModel,
          summary_counts: {
            oem_verified: group.items.filter((x) => x.classification === 'OEM Verified').length,
            unverified: group.items.filter((x) => x.classification === 'Unverified').length,
            low_rating: group.items.filter((x) => x.classification === 'Low Rating').length,
          },
          classified_records: group.items,
        },
      });
      manifestCount += 1;
    } catch {
      // Non-fatal if companion manifest fails after records succeeded
    }
  }

  onProgress?.({
    completed: records.length,
    total: records.length,
    currentPath: DRIVE_DATABASE_ROOT_FOLDER,
    currentRecordId: '',
    tier: 'OEM Verified',
  });

  return {
    rootFolderId,
    rootFolderUrl: `https://drive.google.com/drive/folders/${rootFolderId}`,
    totalProcessed: records.length,
    createdCount,
    updatedCount,
    manifestCount,
    tierCounts,
    syncedFiles,
    errors,
  };
}

export async function uploadJsonToDrive(
  accessToken: string,
  fileName: string,
  jsonObject: unknown
): Promise<DriveFileSummary> {
  const boundary = `autoelectric_boundary_${Date.now().toString(36)}`;
  const metadata = {
    name: fileName.endsWith('.json') ? fileName : `${fileName}.json`,
    mimeType: 'application/json',
  };
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(jsonObject, null, 2),
    `--${boundary}--`,
  ].join('\r\n');

  return googleFetchJson<DriveFileSummary>(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink',
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
}

export async function downloadDriveJsonFile(accessToken: string, fileId: string): Promise<unknown> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    const err = new Error(`Failed to download Drive file (${res.status}).`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  return JSON.parse(text);
}

export async function trashDriveFile(accessToken: string, fileId: string): Promise<void> {
  await googleFetchJson(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    accessToken,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    }
  );
}

// ============================================================================
// GOOGLE DOCS API (v1) — FORMATTED TROUBLESHOOTING GUIDE EXPORTER
// ============================================================================

interface DocsStructuralElement {
  endIndex?: number;
  paragraph?: {
    elements?: Array<{ textRun?: { content?: string } }>;
  };
  table?: {
    tableRows?: Array<{
      tableCells?: Array<{
        content?: DocsStructuralElement[];
      }>;
    }>;
  };
}

function extractTextFromDocsElements(elements?: DocsStructuralElement[]): string {
  if (!Array.isArray(elements)) return '';
  const chunks: string[] = [];
  for (const el of elements) {
    if (el.paragraph?.elements) {
      const line = el.paragraph.elements.map((e) => e.textRun?.content ?? '').join('');
      chunks.push(line);
    } else if (el.table?.tableRows) {
      for (const row of el.table.tableRows) {
        const cellTexts = (row.tableCells ?? []).map((cell) =>
          extractTextFromDocsElements(cell.content).trim()
        );
        chunks.push(`${cellTexts.join(' | ')}\n`);
      }
    }
  }
  return chunks.join('');
}

export async function listGoogleDocs(accessToken: string, search?: string): Promise<DriveFileSummary[]> {
  return listDriveFiles(accessToken, {
    search,
    mimeType: 'application/vnd.google-apps.document',
    pageSize: 20,
  });
}

export async function getGoogleDocContent(accessToken: string, documentId: string): Promise<GoogleDocDetail> {
  const docData = await googleFetchJson<{
    documentId: string;
    title: string;
    revisionId?: string;
    body?: { content?: DocsStructuralElement[] };
  }>(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`, accessToken);

  const elements = docData.body?.content ?? [];
  const lastEnd = elements.length > 0 ? elements[elements.length - 1].endIndex ?? 1 : 1;

  return {
    documentId: docData.documentId,
    title: docData.title,
    revisionId: docData.revisionId,
    plainText: extractTextFromDocsElements(elements).trim(),
    endIndex: Math.max(1, lastEnd - 1),
  };
}

export function formatRecordAsDiagnosticReportText(record: AutomotiveRecord, technicianNotes?: string): string {
  const classification = classifyAutomotiveRecord(record);
  const vehicleLine = [
    record.vehicle.manufacturer,
    record.vehicle.model,
    record.vehicle.year_start
      ? `${record.vehicle.year_start}${record.vehicle.year_end ? `–${record.vehicle.year_end}` : ''}`
      : null,
    record.vehicle.engine_code ? `Engine ${record.vehicle.engine_code}` : null,
    record.vehicle.engine_displacement,
    record.vehicle.fuel_type,
  ]
    .filter(Boolean)
    .join(' · ');

  const lines: string[] = [
    `AUTOELECTRIC LAB PRO — TECHNICAL DIAGNOSTIC SPECIFICATION & GUIDE`,
    `Generated: ${new Date().toISOString()}`,
    `Record ID: ${record.record_id} (${record.record_type})`,
    `Trust Classification: ${classification.tier} (Score ${classification.score}/100)`,
    `Database Folder: ${classification.folderPath.fullPath}`,
    ``,
    `1. SUPPORTING EVIDENCE & TRUST ASSESSMENT`,
    ...classification.supportingEvidence.map((ev) => `- ${ev}`),
    ``,
    `2. VEHICLE & COMPONENT IDENTIFICATION`,
    `Vehicle: ${vehicleLine || 'Generic Reference'}`,
    `Component: ${record.component.name || 'N/A'} (${record.component.component_type || 'N/A'})`,
    `Manufacturer / Part No.: ${record.component.manufacturer || 'N/A'} / ${record.component.part_number || 'N/A'}`,
  ];

  if (record.procedure_metadata) {
    lines.push(
      ``,
      `3. SAFETY PRECAUTIONS, INSTRUMENTS & PASS/FAIL CRITERIA`,
      `Test Method: ${record.procedure_metadata.test_method.replace(/_/g, ' ')}`,
      `Required Instruments: ${record.procedure_metadata.required_instruments.join(', ') || 'N/A'}`,
      `Pass Criteria: ${record.procedure_metadata.pass_criteria}`,
      `Fail Criteria: ${record.procedure_metadata.fail_criteria}`
    );
    if (record.procedure_metadata.safety_precautions.length > 0) {
      lines.push(`Safety Precautions: ${record.procedure_metadata.safety_precautions.join(' ')}`);
    }
  }

  lines.push(``, `TECHNICAL ELECTRICAL SPECIFICATIONS`);
  const specs = record.technical_specifications;
  const specPairs: Array<[string, string | null | undefined]> = [
    ['Operating Voltage', specs.operating_voltage],
    ['Reference Voltage', specs.reference_voltage],
    ['Resistance', specs.resistance],
    ['Signal Voltage', specs.signal_voltage],
    ['Frequency', specs.frequency],
    ['Duty Cycle', specs.duty_cycle],
    ['Waveform Type', specs.waveform_type],
    ['Current Consumption', specs.current_consumption],
    ['Ground Drop Limit', specs.ground_voltage_drop_limit],
    ['Measurement Conditions', specs.measurement_conditions],
  ];
  let addedSpecs = 0;
  for (const [label, val] of specPairs) {
    if (val) {
      lines.push(`- ${label}: ${val}`);
      addedSpecs += 1;
    }
  }
  if (addedSpecs === 0) {
    lines.push(`- No verified electrical specifications documented (null).`);
  }

  if (record.pin_configuration.length > 0) {
    lines.push(``, `PINOUT / TERMINAL CONFIGURATION`);
    for (const pin of record.pin_configuration) {
      const pinId = `${pin.connector_id ? `${pin.connector_id}-` : ''}${pin.pin_number ?? pin.pin ?? '?'}`;
      const term = pin.terminal_id ?? pin.terminal;
      const expected = pin.expected_voltage_koeo ?? pin.expected_voltage ?? 'N/A';
      lines.push(
        `- Pin ${pinId}${term ? ` (${term})` : ''}: ${pin.function} | Wire: ${pin.wire_color ?? 'N/A'} | Expected: ${expected}`
      );
    }
  }

  if (record.expected_measurements.length > 0) {
    lines.push(``, `EXPECTED BENCH MEASUREMENTS`);
    for (const m of record.expected_measurements) {
      lines.push(`- [${m.condition}] ${m.parameter}: ${m.expected_value}${m.unit ? ` ${m.unit}` : ''}`);
    }
  }

  if (record.diagnostic_procedure.length > 0) {
    lines.push(``, `STEP-BY-STEP DIAGNOSTIC PROCEDURE`);
    record.diagnostic_procedure.forEach((step, idx) => {
      lines.push(`${idx + 1}. ${step}`);
    });
  }

  if (record.waveform_profile) {
    lines.push(
      ``,
      `OSCILLOSCOPE WAVEFORM REFERENCE`,
      `- Signal Type: ${record.waveform_profile.signal_type}`,
      `- Amplitude / Scale: ${record.waveform_profile.expected_amplitude ?? 'N/A'} (${record.waveform_profile.voltage_scale ?? 'N/A'})`,
      `- Time Base / Frequency: ${record.waveform_profile.time_base ?? 'N/A'} / ${record.waveform_profile.frequency ?? 'N/A'}`,
      `- Normal Pattern: ${record.waveform_profile.normal_waveform_description}`
    );
    if (record.waveform_profile.abnormal_waveform_characteristics.length > 0) {
      lines.push(
        `- Abnormal Indicators: ${record.waveform_profile.abnormal_waveform_characteristics.join('; ')}`
      );
    }
  }

  if (record.dtc_details) {
    lines.push(
      ``,
      `DIAGNOSTIC TROUBLE CODE (${record.dtc_details.obd2_code})`,
      `Description: ${record.dtc_details.description}`,
      `Possible Causes: ${record.dtc_details.possible_causes.join('; ')}`,
      `Required Tools: ${record.dtc_details.required_tools.join(', ')}`
    );
  } else if (record.related_dtcs.length > 0) {
    lines.push(``, `RELATED DIAGNOSTIC TROUBLE CODES (DTCs)`, record.related_dtcs.join(', '));
  }

  if (technicianNotes && technicianNotes.trim()) {
    lines.push(``, `TECHNICIAN BENCH NOTES`, technicianNotes.trim());
  }

  lines.push(
    ``,
    `SOURCE ATTRIBUTION`,
    `Source: ${record.source.source_name || 'N/A'} (${record.source.source_tier})`,
    `Document: ${record.source.document_title || 'N/A'}`,
    `URL: ${record.source.source_url || 'N/A'}`,
    ``
  );

  return lines.join('\n');
}

interface DocRgbColor {
  red: number;
  green: number;
  blue: number;
}

interface DocSegment {
  text: string;
  namedStyle?: 'TITLE' | 'SUBTITLE' | 'HEADING_1' | 'HEADING_2' | 'NORMAL_TEXT';
  boldPrefixLen?: number;
  boldAll?: boolean;
  italic?: boolean;
  mono?: boolean;
  fontSizePt?: number;
  color?: DocRgbColor;
  bulletGroup?: string;
  bulletPreset?: 'BULLET_DISC_CIRCLE_SQUARE' | 'NUMBERED_DECIMAL_ALPHA_ROMAN';
}

function buildTroubleshootingDocRequests(
  record: AutomotiveRecord,
  classification: RecordTrustClassification,
  technicianNotes?: string
): Array<Record<string, unknown>> {
  const segments: DocSegment[] = [];

  const headingColor: DocRgbColor = { red: 0.04, green: 0.37, blue: 0.48 };
  const mutedColor: DocRgbColor = { red: 0.35, green: 0.42, blue: 0.5 };
  const tierColor: DocRgbColor =
    classification.tier === 'OEM Verified'
      ? { red: 0.06, green: 0.48, blue: 0.32 }
      : classification.tier === 'Unverified'
        ? { red: 0.68, green: 0.42, blue: 0.04 }
        : { red: 0.72, green: 0.14, blue: 0.2 };
  const passColor: DocRgbColor = { red: 0.06, green: 0.48, blue: 0.32 };
  const failColor: DocRgbColor = { red: 0.72, green: 0.14, blue: 0.2 };

  const pushPara = (seg: DocSegment) => {
    const normalized = seg.text.endsWith('\n') ? seg.text : `${seg.text}\n`;
    segments.push({ ...seg, text: normalized });
  };

  const pushKV = (label: string, value: string, opts?: { color?: DocRgbColor; mono?: boolean }) => {
    const prefix = `${label}: `;
    pushPara({
      text: `${prefix}${value}`,
      boldPrefixLen: prefix.length,
      color: opts?.color,
      mono: opts?.mono,
    });
  };

  const vehicleTitle = [
    record.vehicle.manufacturer,
    record.vehicle.model,
    record.vehicle.year_start
      ? `${record.vehicle.year_start}${record.vehicle.year_end ? `–${record.vehicle.year_end}` : ''}`
      : null,
    record.vehicle.engine_code ? `(${record.vehicle.engine_code})` : null,
  ]
    .filter(Boolean)
    .join(' ');

  const guideTitle = record.dtc_details
    ? `${record.dtc_details.obd2_code} Troubleshooting Guide — ${record.component.name || record.dtc_details.description}`
    : record.record_type === 'diagnostic_procedure'
      ? `Diagnostic Troubleshooting Guide — ${record.component.name || record.record_id}`
      : `Technical Specification & Diagnostic Guide — ${record.component.name || record.record_id}`;

  // Title & Subtitle
  pushPara({ text: guideTitle, namedStyle: 'TITLE' });
  pushPara({
    text: `AutoElectric Lab Pro · ${vehicleTitle || 'Universal Automotive Reference'} · Record ${record.record_id}`,
    namedStyle: 'SUBTITLE',
    color: mutedColor,
  });

  // Trust Classification & Supporting Evidence Section
  pushPara({ text: '1. Content Trust Classification & Supporting Evidence', namedStyle: 'HEADING_1', color: headingColor });
  pushKV('Classification Rating', `${classification.tier.toUpperCase()} (Trust Score: ${classification.score}/100)`, {
    color: tierColor,
  });
  pushKV('Structured Database Path', classification.folderPath.fullPath, { mono: true });
  pushKV('Verification Status', `${record.data_quality.verification_status} · Source Tier: ${record.source.source_tier}`);
  for (const ev of classification.supportingEvidence) {
    pushPara({
      text: ev,
      bulletGroup: 'evidence',
      bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
    });
  }

  // Vehicle & Component Identification
  pushPara({ text: '2. Vehicle & Component Identification', namedStyle: 'HEADING_1', color: headingColor });
  pushKV('Vehicle Platform', vehicleTitle || 'Generic / Multi-Platform');
  if (record.vehicle.engine_displacement || record.vehicle.fuel_type) {
    pushKV(
      'Powertrain',
      [record.vehicle.engine_displacement, record.vehicle.fuel_type, record.vehicle.transmission_type]
        .filter(Boolean)
        .join(' · ')
    );
  }
  if (record.vehicle.ecu_manufacturer || record.vehicle.ecu_model || record.vehicle.ecu_part_number) {
    pushKV(
      'ECU Module',
      [record.vehicle.ecu_manufacturer, record.vehicle.ecu_model, record.vehicle.ecu_part_number]
        .filter(Boolean)
        .join(' · ')
    );
  }
  pushKV(
    'Component',
    `${record.component.name || 'N/A'}${record.component.component_type ? ` (${record.component.component_type})` : ''}`
  );
  if (record.component.manufacturer || record.component.part_number) {
    pushKV(
      'Component Manufacturer / Part No.',
      `${record.component.manufacturer || 'N/A'} / ${record.component.part_number || 'N/A'}`
    );
  }

  // Procedure Safety, Instruments & Pass/Fail Criteria (highlighted for diagnostic procedures)
  if (record.procedure_metadata) {
    pushPara({ text: '3. Safety Precautions, Required Instruments & Criteria', namedStyle: 'HEADING_1', color: headingColor });
    pushKV('Test Method', record.procedure_metadata.test_method.replace(/_/g, ' '));
    pushKV('Required Instruments', record.procedure_metadata.required_instruments.join(', ') || 'Digital Multimeter');
    pushKV('PASS Criteria', record.procedure_metadata.pass_criteria, { color: passColor });
    pushKV('FAIL Criteria', record.procedure_metadata.fail_criteria, { color: failColor });
    if (record.procedure_metadata.safety_precautions.length > 0) {
      pushPara({ text: 'Safety Precautions', namedStyle: 'HEADING_2', color: failColor });
      for (const precaution of record.procedure_metadata.safety_precautions) {
        pushPara({
          text: precaution,
          bulletGroup: 'safety',
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
        });
      }
    }
  }

  // Step-by-Step Troubleshooting Procedure (placed prominently with native numbered list)
  if (record.diagnostic_procedure.length > 0) {
    pushPara({ text: 'Step-by-Step Troubleshooting & Testing Procedure', namedStyle: 'HEADING_1', color: headingColor });
    for (const step of record.diagnostic_procedure) {
      pushPara({
        text: step,
        bulletGroup: 'procedure_steps',
        bulletPreset: 'NUMBERED_DECIMAL_ALPHA_ROMAN',
      });
    }
  }

  // Technical Electrical Specifications
  pushPara({ text: 'Technical Electrical Specifications', namedStyle: 'HEADING_1', color: headingColor });
  const s = record.technical_specifications;
  const specRows: Array<[string, string | null | undefined]> = [
    ['Operating Voltage', s.operating_voltage],
    ['Reference Voltage', s.reference_voltage],
    ['Resistance', s.resistance],
    ['Signal Voltage', s.signal_voltage],
    ['Frequency', s.frequency],
    ['Duty Cycle', s.duty_cycle],
    ['Waveform Type', s.waveform_type],
    ['Current Consumption', s.current_consumption],
    ['Ground Voltage Drop Limit', s.ground_voltage_drop_limit],
    ['Coil Primary / Secondary', [s.coil_primary_resistance, s.coil_secondary_resistance].filter(Boolean).join(' / ') || null],
    ['Injector Resistance', s.injector_resistance],
    ['Fuse / Driver Rating', s.fuse_rating ?? s.ecu_driver_max_current],
    ['Measurement Conditions', s.measurement_conditions],
  ];
  let hasAnySpec = false;
  for (const [label, val] of specRows) {
    if (val) {
      pushKV(label, val);
      hasAnySpec = true;
    }
  }
  if (!hasAnySpec) {
    pushPara({ text: 'No verified electrical specification values recorded in source (null).', italic: true, color: mutedColor });
  }

  // Connector Pinout & Terminal Reference
  if (record.pin_configuration.length > 0) {
    pushPara({
      text: `Connector Pinout & Terminal Reference (${record.pin_configuration.length} Pins)`,
      namedStyle: 'HEADING_1',
      color: headingColor,
    });
    for (const pin of record.pin_configuration) {
      const pinCode = `${pin.connector_id ? `${pin.connector_id}-` : ''}Pin ${pin.pin_number ?? pin.pin ?? '?'}`;
      const term = pin.terminal_id ?? pin.terminal;
      const wire = pin.wire_color ? `Wire: ${pin.wire_color}${pin.wire_gauge ? ` (${pin.wire_gauge})` : ''}` : null;
      const exp = pin.expected_voltage_koeo ?? pin.expected_voltage;
      const idle = pin.expected_voltage_idle ? `Idle: ${pin.expected_voltage_idle}` : null;
      const detail = [pin.function, wire, exp ? `Expected: ${exp}` : null, idle].filter(Boolean).join(' | ');
      pushKV(`${pinCode}${term ? ` [${term}]` : ''}`, detail);
    }
  }

  // Expected Bench Measurements
  if (record.expected_measurements.length > 0) {
    pushPara({ text: 'Expected Bench Measurements', namedStyle: 'HEADING_1', color: headingColor });
    for (const m of record.expected_measurements) {
      pushKV(`[${m.condition}] ${m.parameter}`, `${m.expected_value}${m.unit ? ` ${m.unit}` : ''}`);
    }
  }

  // Oscilloscope Waveform Profile
  if (record.waveform_profile) {
    pushPara({ text: 'Oscilloscope Reference Waveform Settings & Analysis', namedStyle: 'HEADING_1', color: headingColor });
    pushKV('Signal Type', record.waveform_profile.signal_type);
    pushKV(
      'Scope Setup',
      `Voltage Scale: ${record.waveform_profile.voltage_scale ?? 'N/A'} · Time Base: ${record.waveform_profile.time_base ?? 'N/A'} · Amplitude: ${record.waveform_profile.expected_amplitude ?? 'N/A'}`
    );
    pushKV('Normal Waveform Pattern', record.waveform_profile.normal_waveform_description);
    if (record.waveform_profile.abnormal_waveform_characteristics.length > 0) {
      pushPara({ text: 'Abnormal Waveform Fault Indicators', namedStyle: 'HEADING_2', color: failColor });
      for (const ab of record.waveform_profile.abnormal_waveform_characteristics) {
        pushPara({
          text: ab,
          bulletGroup: 'waveform_abnormal',
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
        });
      }
    }
  }

  // DTC Analysis & Failure Symptoms
  if (record.dtc_details) {
    pushPara({ text: `OBD-II DTC ${record.dtc_details.obd2_code} Analysis`, namedStyle: 'HEADING_1', color: headingColor });
    pushKV('Description', record.dtc_details.description);
    if (record.dtc_details.required_tools.length > 0) {
      pushKV('Required Diagnostic Tools', record.dtc_details.required_tools.join(', '));
    }
    if (record.dtc_details.possible_causes.length > 0) {
      pushPara({ text: 'Possible Root Causes', namedStyle: 'HEADING_2', color: headingColor });
      for (const cause of record.dtc_details.possible_causes) {
        pushPara({
          text: cause,
          bulletGroup: 'dtc_causes',
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
        });
      }
    }
    if (record.dtc_details.repair_verification_procedure.length > 0) {
      pushPara({ text: 'Repair Verification Checklist', namedStyle: 'HEADING_2', color: headingColor });
      for (const vStep of record.dtc_details.repair_verification_procedure) {
        pushPara({
          text: vStep,
          bulletGroup: 'repair_verify',
          bulletPreset: 'NUMBERED_DECIMAL_ALPHA_ROMAN',
        });
      }
    }
  } else if (record.related_dtcs.length > 0 || record.failure_symptoms.length > 0) {
    pushPara({ text: 'Related DTCs & Known Failure Symptoms', namedStyle: 'HEADING_1', color: headingColor });
    if (record.related_dtcs.length > 0) {
      pushKV('Related DTCs', record.related_dtcs.join(', '));
    }
    for (const sym of record.failure_symptoms) {
      pushPara({
        text: sym,
        bulletGroup: 'symptoms',
        bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
      });
    }
  }

  // Technician Bench Notes (editable section for workshop team)
  pushPara({ text: 'Technician Bench Notes & Workshop Sign-Off', namedStyle: 'HEADING_1', color: headingColor });
  if (technicianNotes && technicianNotes.trim()) {
    pushPara({ text: technicianNotes.trim() });
  } else {
    pushPara({
      text: '[Add measured multimeter readings, oscilloscope capture findings, and repair sign-off notes here]',
      italic: true,
      color: mutedColor,
    });
  }

  // Traceable Source Attribution Footer
  pushPara({ text: 'Traceable Source Attribution', namedStyle: 'HEADING_1', color: headingColor });
  pushKV('Source Name', `${record.source.source_name || 'N/A'} (${record.source.source_tier})`);
  pushKV('Document Title', record.source.document_title || 'N/A');
  pushKV('Source URL', record.source.source_url || 'N/A', { mono: true });
  pushKV('Exported Timestamp', new Date().toISOString(), { mono: true, color: mutedColor });

  // Compute exact UTF-16 ranges starting at index 1
  const fullText = segments.map((seg) => seg.text).join('');
  const requests: Array<Record<string, unknown>> = [
    {
      insertText: {
        location: { index: 1 },
        text: fullText,
      },
    },
  ];

  let cursor = 1;
  const bulletRanges: Array<{
    startIndex: number;
    endIndex: number;
    preset: 'BULLET_DISC_CIRCLE_SQUARE' | 'NUMBERED_DECIMAL_ALPHA_ROMAN';
  }> = [];

  let activeBulletGroup: string | null = null;

  for (const seg of segments) {
    const startIndex = cursor;
    const endIndex = cursor + seg.text.length;
    const contentEnd = Math.max(startIndex, endIndex - 1); // excludes trailing \n for text styles
    cursor = endIndex;

    if (seg.namedStyle) {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex, endIndex },
          paragraphStyle: { namedStyleType: seg.namedStyle },
          fields: 'namedStyleType',
        },
      });
    }

    if (contentEnd > startIndex) {
      const textStyle: Record<string, unknown> = {};
      const fields: string[] = [];
      if (seg.boldAll) {
        textStyle.bold = true;
        fields.push('bold');
      }
      if (seg.italic) {
        textStyle.italic = true;
        fields.push('italic');
      }
      if (seg.color) {
        textStyle.foregroundColor = { color: { rgbColor: seg.color } };
        fields.push('foregroundColor');
      }
      if (seg.mono) {
        textStyle.weightedFontFamily = { fontFamily: 'Roboto Mono' };
        fields.push('weightedFontFamily');
      }
      if (seg.fontSizePt) {
        textStyle.fontSize = { magnitude: seg.fontSizePt, unit: 'PT' };
        fields.push('fontSize');
      }
      if (fields.length > 0) {
        requests.push({
          updateTextStyle: {
            range: { startIndex, endIndex: contentEnd },
            textStyle,
            fields: fields.join(','),
          },
        });
      }

      if (seg.boldPrefixLen && seg.boldPrefixLen > 0) {
        const prefixEnd = Math.min(contentEnd, startIndex + seg.boldPrefixLen);
        if (prefixEnd > startIndex) {
          requests.push({
            updateTextStyle: {
              range: { startIndex, endIndex: prefixEnd },
              textStyle: { bold: true },
              fields: 'bold',
            },
          });
        }
      }
    }

    if (seg.bulletGroup && seg.bulletPreset) {
      if (activeBulletGroup === seg.bulletGroup && bulletRanges.length > 0) {
        bulletRanges[bulletRanges.length - 1].endIndex = endIndex;
      } else {
        bulletRanges.push({ startIndex, endIndex, preset: seg.bulletPreset });
        activeBulletGroup = seg.bulletGroup;
      }
    } else {
      activeBulletGroup = null;
    }
  }

  for (const br of bulletRanges) {
    requests.push({
      createParagraphBullets: {
        range: { startIndex: br.startIndex, endIndex: br.endIndex },
        bulletPreset: br.preset,
      },
    });
  }

  return requests;
}

export async function exportTroubleshootingGuideToGoogleDoc(
  accessToken: string,
  record: AutomotiveRecord,
  options?: {
    customTitle?: string;
    technicianNotes?: string;
    classification?: RecordTrustClassification;
  }
): Promise<{ documentId: string; title: string; url: string; classification: RecordTrustClassification }> {
  const classification = options?.classification ?? classifyAutomotiveRecord(record);
  const vehLabel = [record.vehicle.manufacturer, record.vehicle.model, record.vehicle.engine_code]
    .filter(Boolean)
    .join(' ');
  const prefix =
    record.record_type === 'diagnostic_procedure'
      ? 'Troubleshooting Guide'
      : 'AutoElectric Lab Spec';

  const title =
    options?.customTitle?.trim() ||
    `${prefix} — ${vehLabel || 'Vehicle'} ${record.component.name || record.record_id}`;

  const created = await googleFetchJson<{ documentId: string; title: string }>(
    'https://docs.googleapis.com/v1/documents',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }
  );

  const requests = buildTroubleshootingDocRequests(record, classification, options?.technicianNotes);

  await googleFetchJson(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(created.documentId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests }),
    }
  );

  return {
    documentId: created.documentId,
    title: created.title,
    url: `https://docs.google.com/document/d/${created.documentId}/edit`,
    classification,
  };
}

export async function createAutomotiveDiagnosticDoc(
  accessToken: string,
  record: AutomotiveRecord,
  customTitle?: string,
  technicianNotes?: string
): Promise<{ documentId: string; title: string; url: string }> {
  const res = await exportTroubleshootingGuideToGoogleDoc(accessToken, record, {
    customTitle,
    technicianNotes,
  });
  return {
    documentId: res.documentId,
    title: res.title,
    url: res.url,
  };
}

export async function appendToGoogleDoc(
  accessToken: string,
  documentId: string,
  textToAppend: string
): Promise<void> {
  const detail = await getGoogleDocContent(accessToken, documentId);
  const formattedAppend = `\n\n--- Bench Update (${new Date().toISOString()}) ---\n${textToAppend.trim()}\n`;
  await googleFetchJson(
    `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            insertText: {
              location: { index: detail.endIndex },
              text: formattedAppend,
            },
          },
        ],
      }),
    }
  );
}

// ============================================================================
// GMAIL API (v1) — PLAIN TEXT & RFC 2822 MULTIPART/MIXED JSON ATTACHMENTS
// ============================================================================

function encodeUtf8Base64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function wrapBase64Lines(base64: string, lineLength = 76): string {
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += lineLength) {
    lines.push(base64.slice(i, i + lineLength));
  }
  return lines.join('\r\n');
}

function encodeBase64Url(input: string): string {
  return encodeUtf8Base64(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeRfc2047Subject(subject: string): string {
  const safeSubject = subject.replace(/[\r\n]+/g, ' ').trim();
  return `=?UTF-8?B?${encodeUtf8Base64(safeSubject)}?=`;
}

function buildRawRfc2822Email(to: string, subject: string, body: string): string {
  const safeTo = to.replace(/[\r\n]+/g, '').trim();
  const raw = [
    `To: ${safeTo}`,
    `Subject: ${encodeRfc2047Subject(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64Lines(encodeUtf8Base64(body)),
  ].join('\r\n');
  return encodeBase64Url(raw);
}

function buildMultipartMixedEmailWithJsonAttachment(params: {
  to: string;
  subject: string;
  body: string;
  attachmentFileName: string;
  attachmentJsonContent: string;
}): string {
  const safeTo = params.to.replace(/[\r\n]+/g, '').trim();
  const safeFileName = params.attachmentFileName
    .replace(/[\r\n"\\]+/g, '_')
    .trim();
  const boundary = `autoelectric_mime_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const raw = [
    `To: ${safeTo}`,
    `Subject: ${encodeRfc2047Subject(params.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64Lines(encodeUtf8Base64(params.body)),
    '',
    `--${boundary}`,
    `Content-Type: application/json; charset="UTF-8"; name="${safeFileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${safeFileName}"`,
    '',
    wrapBase64Lines(encodeUtf8Base64(params.attachmentJsonContent)),
    '',
    `--${boundary}--`,
  ].join('\r\n');

  return encodeBase64Url(raw);
}

export async function listGmailMessages(
  accessToken: string,
  options?: { query?: string; maxResults?: number }
): Promise<GmailMessageSummary[]> {
  const params = new URLSearchParams({
    maxResults: String(options?.maxResults ?? 12),
  });
  if (options?.query && options.query.trim()) {
    params.set('q', options.query.trim());
  }

  const listData = await googleFetchJson<{ messages?: Array<{ id: string; threadId: string }> }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
    accessToken
  );

  const refs = listData.messages ?? [];
  if (refs.length === 0) return [];

  const detailed = await Promise.all(
    refs.map(async (ref) => {
      const msg = await googleFetchJson<{
        id: string;
        threadId: string;
        snippet?: string;
        labelIds?: string[];
        payload?: { headers?: Array<{ name: string; value: string }> };
      }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        accessToken
      );

      const headers = msg.payload?.headers ?? [];
      const findHeader = (name: string) =>
        headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

      return {
        id: msg.id,
        threadId: msg.threadId,
        subject: findHeader('Subject') || '(No Subject)',
        from: findHeader('From') || 'Unknown Sender',
        date: findHeader('Date') || '',
        snippet: msg.snippet ?? '',
        labelIds: msg.labelIds ?? [],
      };
    })
  );

  return detailed;
}

export async function sendGmailReport(
  accessToken: string,
  params: { to: string; subject: string; body: string }
): Promise<{ id: string; threadId: string }> {
  const raw = buildRawRfc2822Email(params.to, params.subject, params.body);
  return googleFetchJson<{ id: string; threadId: string }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    }
  );
}

export async function createGmailDraft(
  accessToken: string,
  params: { to: string; subject: string; body: string }
): Promise<{ id: string }> {
  const raw = buildRawRfc2822Email(params.to, params.subject, params.body);
  return googleFetchJson<{ id: string }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { raw } }),
    }
  );
}

export async function sendTechnicalSpecEmailWithAttachment(
  accessToken: string,
  params: {
    to: string;
    subject: string;
    body: string;
    record: AutomotiveRecord;
    attachmentFileName?: string;
  }
): Promise<{ id: string; threadId: string; attachmentFileName: string }> {
  const fileName = params.attachmentFileName?.trim() || `${params.record.record_id}.json`;
  const normalizedFileName = fileName.endsWith('.json') ? fileName : `${fileName}.json`;
  const jsonContent = JSON.stringify(params.record, null, 2);

  const raw = buildMultipartMixedEmailWithJsonAttachment({
    to: params.to,
    subject: params.subject,
    body: params.body,
    attachmentFileName: normalizedFileName,
    attachmentJsonContent: jsonContent,
  });

  const sent = await googleFetchJson<{ id: string; threadId: string }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    }
  );

  return {
    ...sent,
    attachmentFileName: normalizedFileName,
  };
}

export async function createTechnicalSpecDraftWithAttachment(
  accessToken: string,
  params: {
    to: string;
    subject: string;
    body: string;
    record: AutomotiveRecord;
    attachmentFileName?: string;
  }
): Promise<{ id: string; attachmentFileName: string }> {
  const fileName = params.attachmentFileName?.trim() || `${params.record.record_id}.json`;
  const normalizedFileName = fileName.endsWith('.json') ? fileName : `${fileName}.json`;
  const jsonContent = JSON.stringify(params.record, null, 2);

  const raw = buildMultipartMixedEmailWithJsonAttachment({
    to: params.to,
    subject: params.subject,
    body: params.body,
    attachmentFileName: normalizedFileName,
    attachmentJsonContent: jsonContent,
  });

  const draft = await googleFetchJson<{ id: string }>(
    'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { raw } }),
    }
  );

  return {
    ...draft,
    attachmentFileName: normalizedFileName,
  };
}
