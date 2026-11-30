import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_DOMAIN_POLICIES,
  INITIAL_SAMPLE_CONFLICTS,
  INITIAL_SAMPLE_RECORDS,
} from '../data/sampleAutomotiveDataset';
import type {
  AutomotiveRecord,
  DomainPolicy,
  RagChunk,
  ScrapeJob,
  SpecConflict,
} from '../types/automotive';
import { normalizeRecordInPlace } from '../utils/unitNormalizer';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'automotive_lab.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export const DEFAULT_MASTER_PROMPT = `MASTER AUTOMOTIVE TECHNICAL EXTRACTION PROMPT (ALL 7 CATEGORIES — SINGLE PASS)

Analyze the scraped automotive webpage content and automatically extract EVERY genuinely documented technical specification into separate structured records across all applicable categories:
1. vehicle_identification — Manufacturer, brand, model, model years, generation, engine code, displacement, fuel type, ECU manufacturer/part number, transmission.
2. ecu_pinout — Connector IDs, pin numbers, terminal labels, wire colors/gauges, pin functions, power/ignition/ground/sensor/actuator/CAN/LIN/K-Line voltages.
3. sensor_specification — CKP, CMP, MAF, MAP, TPS, ECT, IAT, O2, Fuel Rail Pressure, APP sensors: operating/reference/signal voltage, resistance, frequency, pinouts, testing steps, failure symptoms.
4. oscilloscope_waveform — Signal type, expected amplitude, frequency, duty cycle, time base, voltage scale, coupling, trigger edge, normal vs abnormal waveform characteristics.
5. component_specification — Injectors, coils, relays, fuses, actuators, ECU drivers: resistance, continuity, current consumption, voltage drop limits, ratings.
6. dtc_record — OBD-II / OEM DTC codes (e.g. P0335, P0171), descriptions, possible causes, required tools, expected measurements, repair verification steps.
7. diagnostic_procedure — Step-by-step multimeter, oscilloscope, voltage drop, resistance, continuity, actuator, or circuit fault isolation procedures with pass/fail criteria and safety precautions.

STRICT ENGINEERING RULES:
- Extract ALL categories genuinely present on the page in one pass. Omit categories that have zero technical data on the page.
- NEVER fabricate or guess automotive specifications. Use null for any unavailable measurement or field.
- Preserve exact original units and measurement conditions verbatim (e.g., "2.32–2.59 kΩ at 20 °C", "304–343 kPa", "5V/div, 10 ms/div").
- Keep provenance accurate to the source URL and document title.`;

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      record_id TEXT PRIMARY KEY,
      record_type TEXT NOT NULL,
      category TEXT NOT NULL,
      manufacturer TEXT,
      model TEXT,
      engine_code TEXT,
      component_type TEXT,
      source_tier TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_records_type ON records(record_type);
    CREATE INDEX IF NOT EXISTS idx_records_engine ON records(engine_code);
    CREATE INDEX IF NOT EXISTS idx_records_hash ON records(content_hash);

    CREATE TABLE IF NOT EXISTS scrape_jobs (
      job_id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      domain TEXT NOT NULL,
      target_record_type TEXT NOT NULL,
      source_tier TEXT NOT NULL,
      status TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      http_status INTEGER,
      etag TEXT,
      last_modified TEXT,
      robots_allowed INTEGER,
      crawl_delay_sec REAL,
      created_record_id TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status ON scrape_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_jobs_url ON scrape_jobs(url);

    CREATE TABLE IF NOT EXISTS domain_policies (
      domain TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source_tier TEXT NOT NULL,
      requests_per_second REAL NOT NULL DEFAULT 0.5,
      crawl_delay_sec REAL,
      robots_status TEXT NOT NULL DEFAULT 'unchecked',
      last_robots_check TEXT,
      robots_rules_json TEXT,
      license_note TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS url_cache (
      url TEXT PRIMARY KEY,
      etag TEXT,
      last_modified TEXT,
      content_hash TEXT,
      fetched_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spec_conflicts (
      conflict_id TEXT PRIMARY KEY,
      existing_record_id TEXT NOT NULL,
      incoming_record_id TEXT NOT NULL,
      field_path TEXT NOT NULL,
      existing_value TEXT NOT NULL,
      incoming_value TEXT NOT NULL,
      existing_source TEXT NOT NULL,
      incoming_source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      detected_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rag_chunks (
      chunk_id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      vehicle_key TEXT NOT NULL,
      source_tier TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      token_estimate INTEGER NOT NULL,
      FOREIGN KEY (record_id) REFERENCES records(record_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oem_registry (
      domain TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      manufacturer_family TEXT NOT NULL,
      source_tier TEXT NOT NULL DEFAULT 'oem_verified',
      allowed_path_prefixes_json TEXT NOT NULL DEFAULT '[]',
      requests_per_second REAL NOT NULL DEFAULT 0.5,
      crawl_delay_sec REAL,
      enabled INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crawl_pages (
      page_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      url TEXT NOT NULL,
      parent_url TEXT,
      depth INTEGER NOT NULL DEFAULT 0,
      document_type TEXT NOT NULL DEFAULT 'html',
      status TEXT NOT NULL,
      http_status INTEGER,
      title TEXT,
      records_extracted INTEGER NOT NULL DEFAULT 0,
      quarantined_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      crawled_at TEXT NOT NULL,
      FOREIGN KEY (job_id) REFERENCES scrape_jobs(job_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_crawl_pages_job ON crawl_pages(job_id, depth);

    CREATE TABLE IF NOT EXISTS quarantine_items (
      quarantine_id TEXT PRIMARY KEY,
      job_id TEXT,
      source_url TEXT,
      record_type TEXT NOT NULL,
      rejection_reason TEXT NOT NULL,
      errors_json TEXT NOT NULL,
      offending_fields_json TEXT NOT NULL DEFAULT '[]',
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_quarantine_status ON quarantine_items(status, created_at);

    CREATE TABLE IF NOT EXISTS field_provenance_log (
      provenance_id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL,
      field_path TEXT NOT NULL,
      value_preview TEXT NOT NULL,
      source_url TEXT,
      document_title TEXT,
      document_type TEXT NOT NULL DEFAULT 'html',
      extraction_method TEXT NOT NULL,
      raw_excerpt TEXT,
      extracted_at TEXT NOT NULL,
      FOREIGN KEY (record_id) REFERENCES records(record_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_provenance_record ON field_provenance_log(record_id);

    CREATE TABLE IF NOT EXISTS user_roles (
      email TEXT PRIMARY KEY,
      uid TEXT,
      display_name TEXT,
      role TEXT NOT NULL DEFAULT 'technician',
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  // Safely migrate existing scrape_jobs table with Master Prompt, Recursive Crawl & Quarantine columns
  const jobCols = db.prepare(`PRAGMA table_info(scrape_jobs)`).all() as Array<{ name: string }>;
  const existingColNames = new Set(jobCols.map((c) => c.name));
  const migrations: Array<[string, string]> = [
    ['extract_mode', `ALTER TABLE scrape_jobs ADD COLUMN extract_mode TEXT NOT NULL DEFAULT 'all_categories'`],
    ['max_depth', `ALTER TABLE scrape_jobs ADD COLUMN max_depth INTEGER NOT NULL DEFAULT 2`],
    ['max_pages', `ALTER TABLE scrape_jobs ADD COLUMN max_pages INTEGER NOT NULL DEFAULT 15`],
    ['pages_crawled', `ALTER TABLE scrape_jobs ADD COLUMN pages_crawled INTEGER NOT NULL DEFAULT 0`],
    ['quarantined_count', `ALTER TABLE scrape_jobs ADD COLUMN quarantined_count INTEGER NOT NULL DEFAULT 0`],
    ['progress_stage', `ALTER TABLE scrape_jobs ADD COLUMN progress_stage TEXT`],
    ['created_record_ids_json', `ALTER TABLE scrape_jobs ADD COLUMN created_record_ids_json TEXT`],
    ['extraction_engine', `ALTER TABLE scrape_jobs ADD COLUMN extraction_engine TEXT`],
    ['master_prompt_snapshot', `ALTER TABLE scrape_jobs ADD COLUMN master_prompt_snapshot TEXT`],
  ];
  for (const [colName, ddl] of migrations) {
    if (!existingColNames.has(colName)) {
      db.exec(ddl);
    }
  }

  // Ensure persistent app_state defaults exist
  db.prepare(`INSERT OR IGNORE INTO app_state (key, value) VALUES ('offline_mode', 'false')`).run();
  db.prepare(`INSERT OR IGNORE INTO app_state (key, value) VALUES ('worker_paused', 'false')`).run();
  db.prepare(`INSERT OR IGNORE INTO app_state (key, value) VALUES ('strict_oem_mode', 'true')`).run();
  db.prepare(`INSERT OR IGNORE INTO app_state (key, value) VALUES ('master_prompt', ?)`).run(
    DEFAULT_MASTER_PROMPT
  );

  // Seed default authorized OEM & public automotive technical registry entries
  seedDefaultOemRegistry();

  // Bootstrap initial project owner as Admin in SQLite RBAC
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO user_roles (email, uid, display_name, role, updated_by, updated_at)
    VALUES (?, NULL, ?, 'admin', 'system_bootstrap', ?)
  `).run('rubenlleg12@gmail.com', 'Project Owner (Admin)', nowIso);

  // Recover any job interrupted mid-run during a server restart
  db.prepare(
    `UPDATE scrape_jobs SET status = 'queued', progress_stage = 'Recovered after restart — queued', updated_at = ? WHERE status = 'running'`
  ).run(nowIso);

  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM records').get() as { cnt: number };
  if (countRow.cnt === 0) {
    seedInitialData();
  } else {
    // Upgrade any previously stored records to include full SI + Imperial normalized unit metadata
    const existingRows = db.prepare('SELECT payload_json FROM records').all() as Array<{
      payload_json: string;
    }>;
    for (const row of existingRows) {
      const rec = JSON.parse(row.payload_json) as AutomotiveRecord;
      const units = rec.technical_specifications?.normalized_units ?? {};
      const entries = Object.values(units);
      const needsUpgrade = entries.length === 0 || entries.some((u) => !u.formatted_si);
      if (needsUpgrade) {
        upsertRecord(rec);
      }
    }
  }
}

function seedDefaultOemRegistry(): void {
  const now = new Date().toISOString();
  const defaults = [
    {
      domain: 'charm.li',
      label: 'Operation CHARM Public OEM Service Manuals',
      manufacturer_family: 'Multi-OEM (Public Service Library)',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.35,
      crawl_delay_sec: 3.0,
      enabled: 1,
      notes: 'Open public archive of factory OEM repair manuals, wiring diagrams, and ECU pinouts.',
    },
    {
      domain: 'techinfo.toyota.com',
      label: 'Toyota TIS Technical Information System',
      manufacturer_family: 'Toyota / Lexus / Scion',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.25,
      crawl_delay_sec: 4.0,
      enabled: 1,
      notes: 'Authorized Toyota Motor North America public technical bulletins & references.',
    },
    {
      domain: 'toyota-tech.eu',
      label: 'Toyota Europe Technical Documentation',
      manufacturer_family: 'Toyota / Lexus',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.25,
      crawl_delay_sec: 4.0,
      enabled: 1,
      notes: 'Toyota Motor Europe public technical documents and TSBs.',
    },
    {
      domain: 'techinfo.honda.com',
      label: 'Honda Service Express Public Technical Portal',
      manufacturer_family: 'Honda / Acura',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.25,
      crawl_delay_sec: 4.0,
      enabled: 1,
      notes: 'Honda public OEM service bulletins and diagnostic reference pages.',
    },
    {
      domain: 'motorcraftservice.com',
      label: 'Ford Motorcraft Service Technical Resources',
      manufacturer_family: 'Ford / Lincoln',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.25,
      crawl_delay_sec: 4.0,
      enabled: 1,
      notes: 'Ford Motor Company public OBD theory of operation & technical sheets.',
    },
    {
      domain: 'service.gm.com',
      label: 'General Motors Service Technical Portal',
      manufacturer_family: 'GM / Chevrolet / GMC / Cadillac',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.25,
      crawl_delay_sec: 4.0,
      enabled: 1,
      notes: 'GM authorized public technical service documentation.',
    },
    {
      domain: 'nhtsa.gov',
      label: 'NHTSA Recalls & Manufacturer Technical Bulletins',
      manufacturer_family: 'Multi-OEM (Federal TSB / Safety)',
      source_tier: 'oem_verified',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.5,
      crawl_delay_sec: 2.0,
      enabled: 1,
      notes: 'US DOT NHTSA public manufacturer communications, recalls, and technical service bulletins.',
    },
    {
      domain: 'picoauto.com',
      label: 'PicoScope Automotive Guided Waveform Library',
      manufacturer_family: 'Multi-OEM (Oscilloscope Reference)',
      source_tier: 'aftermarket_reference',
      allowed_path_prefixes_json: JSON.stringify(['/library']),
      requests_per_second: 0.4,
      crawl_delay_sec: 2.5,
      enabled: 1,
      notes: 'Authorized guided oscilloscope waveform library and diagnostic test references.',
    },
    {
      domain: 'obd-codes.com',
      label: 'Public OBD-II DTC Technical Reference',
      manufacturer_family: 'Multi-OEM (OBD-II Standard)',
      source_tier: 'generic_guidance',
      allowed_path_prefixes_json: JSON.stringify(['/']),
      requests_per_second: 0.5,
      crawl_delay_sec: 2.0,
      enabled: 1,
      notes: 'Public SAE J2012 / OBD-II diagnostic trouble code reference library.',
    },
  ];

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO oem_registry (
      domain, label, manufacturer_family, source_tier, allowed_path_prefixes_json,
      requests_per_second, crawl_delay_sec, enabled, notes, updated_by, updated_at
    ) VALUES (
      @domain, @label, @manufacturer_family, @source_tier, @allowed_path_prefixes_json,
      @requests_per_second, @crawl_delay_sec, @enabled, @notes, 'system_seed', @updated_at
    )
  `);

  for (const item of defaults) {
    stmt.run({ ...item, updated_at: now });
  }
}

export function computeRecordHash(record: AutomotiveRecord): string {
  const canonical = JSON.stringify({
    record_type: record.record_type,
    vehicle: record.vehicle,
    component: record.component,
    technical_specifications: record.technical_specifications,
    source_url: record.source.source_url,
  });
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildRagChunksForRecord(record: AutomotiveRecord): RagChunk[] {
  const vehicleParts = [
    record.vehicle.manufacturer,
    record.vehicle.model,
    record.vehicle.year_start && record.vehicle.year_end
      ? `${record.vehicle.year_start}-${record.vehicle.year_end}`
      : record.vehicle.year_start ?? null,
    record.vehicle.engine_code,
    record.vehicle.engine_displacement,
  ].filter(Boolean);
  const vehicleKey = vehicleParts.length > 0 ? vehicleParts.join(' ') : 'Generic Automotive Platform';

  const sections: string[] = [];

  // Chunk 0: Core identity & technical specs
  const specEntries = Object.entries(record.technical_specifications)
    .filter(([k, v]) => k !== 'normalized_units' && v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${Array.isArray(v) ? v.join(', ') : v}`);

  sections.push(
    [
      `Record ID: ${record.record_id} | Type: ${record.record_type} | Tier: ${record.source.source_tier} | Status: ${record.data_quality.verification_status}`,
      `Vehicle: ${vehicleKey}`,
      `Component: ${record.component.name ?? 'N/A'} (${record.component.component_type ?? 'N/A'}, PN: ${record.component.part_number ?? 'N/A'})`,
      specEntries.length > 0 ? `Specifications: ${specEntries.join(' | ')}` : '',
      record.waveform_profile
        ? `Oscilloscope Setup: Scale ${record.waveform_profile.voltage_scale ?? 'N/A'}, Timebase ${record.waveform_profile.time_base ?? 'N/A'}, Amplitude ${record.waveform_profile.expected_amplitude ?? 'N/A'}, Frequency ${record.waveform_profile.frequency ?? 'N/A'}. Normal: ${record.waveform_profile.normal_waveform_description}`
        : '',
      record.dtc_details
        ? `DTC ${record.dtc_details.obd2_code}: ${record.dtc_details.description} | Causes: ${record.dtc_details.possible_causes.join('; ')}`
        : '',
      `Source: ${record.source.source_name ?? 'Unknown'} (${record.source.source_url ?? 'N/A'})`,
    ]
      .filter(Boolean)
      .join('\n')
  );

  // Chunk 1: Pinout, Diagnostic Procedure & Expected Measurements
  const proceduralLines: string[] = [];
  if (record.pin_configuration.length > 0) {
    const pinSummary = record.pin_configuration
      .map(
        (p) =>
          `${p.connector_id ? `${p.connector_id}-` : ''}${p.pin_number ?? p.pin ?? '?'} (${p.terminal_id ?? p.terminal ?? 'N/A'}): ${p.function} [KOEO: ${p.expected_voltage_koeo ?? p.expected_voltage ?? 'N/A'}, Idle: ${p.expected_voltage_idle ?? 'N/A'}]`
      )
      .join(' ; ');
    proceduralLines.push(`Pin Configuration: ${pinSummary}`);
  }
  if (record.diagnostic_procedure.length > 0) {
    proceduralLines.push(`Diagnostic Procedure: ${record.diagnostic_procedure.join(' ')}`);
  }
  if (record.expected_measurements.length > 0) {
    const meas = record.expected_measurements
      .map((m) => `${m.parameter} (${m.condition}): ${m.expected_value} ${m.unit ?? ''}`.trim())
      .join(' ; ');
    proceduralLines.push(`Expected Measurements: ${meas}`);
  }
  if (record.diagnostic_interpretation.length > 0) {
    proceduralLines.push(`Interpretation: ${record.diagnostic_interpretation.join(' ')}`);
  }
  if (record.waveform_profile?.abnormal_waveform_characteristics?.length) {
    proceduralLines.push(
      `Abnormal Waveform Indicators: ${record.waveform_profile.abnormal_waveform_characteristics.join(' ; ')}`
    );
  }

  if (proceduralLines.length > 0) {
    sections.push(
      `Record ID: ${record.record_id} | Vehicle: ${vehicleKey} | Component: ${record.component.name ?? 'N/A'}\n` +
        proceduralLines.join('\n')
    );
  }

  const baseKeywords = Array.from(
    new Set(
      [
        ...record.ai_ingestion.tags,
        ...record.ai_ingestion.search_keywords,
        ...record.related_dtcs,
        record.vehicle.engine_code ?? '',
        record.vehicle.model ?? '',
        record.vehicle.manufacturer ?? '',
        record.component.component_type ?? '',
        record.component.name ?? '',
      ]
        .map((k) => k.trim().toLowerCase())
        .filter((k) => k.length >= 2)
    )
  );

  return sections.map((content, idx) => ({
    chunk_id: `${record.record_id}::chunk_${idx}`,
    record_id: record.record_id,
    record_type: record.record_type,
    vehicle_key: vehicleKey,
    source_tier: record.source.source_tier,
    verification_status: record.data_quality.verification_status,
    chunk_index: idx,
    content,
    keywords: baseKeywords,
    token_estimate: Math.ceil(content.length / 4),
  }));
}

export function upsertRecord(record: AutomotiveRecord): void {
  normalizeRecordInPlace(record);
  const now = new Date().toISOString();
  const hash = computeRecordHash(record);

  const insertRecordStmt = db.prepare(`
    INSERT INTO records (
      record_id, record_type, category, manufacturer, model, engine_code,
      component_type, source_tier, verification_status, content_hash,
      payload_json, created_at, updated_at
    ) VALUES (
      @record_id, @record_type, @category, @manufacturer, @model, @engine_code,
      @component_type, @source_tier, @verification_status, @content_hash,
      @payload_json, @created_at, @updated_at
    )
    ON CONFLICT(record_id) DO UPDATE SET
      record_type = excluded.record_type,
      category = excluded.category,
      manufacturer = excluded.manufacturer,
      model = excluded.model,
      engine_code = excluded.engine_code,
      component_type = excluded.component_type,
      source_tier = excluded.source_tier,
      verification_status = excluded.verification_status,
      content_hash = excluded.content_hash,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);

  const deleteChunksStmt = db.prepare('DELETE FROM rag_chunks WHERE record_id = ?');
  const insertChunkStmt = db.prepare(`
    INSERT INTO rag_chunks (
      chunk_id, record_id, record_type, vehicle_key, source_tier,
      verification_status, chunk_index, content, keywords_json, token_estimate
    ) VALUES (
      @chunk_id, @record_id, @record_type, @vehicle_key, @source_tier,
      @verification_status, @chunk_index, @content, @keywords_json, @token_estimate
    )
  `);

  const tx = db.transaction(() => {
    insertRecordStmt.run({
      record_id: record.record_id,
      record_type: record.record_type,
      category: record.category,
      manufacturer: record.vehicle.manufacturer ?? null,
      model: record.vehicle.model ?? null,
      engine_code: record.vehicle.engine_code ?? null,
      component_type: record.component.component_type ?? null,
      source_tier: record.source.source_tier,
      verification_status: record.data_quality.verification_status,
      content_hash: hash,
      payload_json: JSON.stringify(record),
      created_at: now,
      updated_at: now,
    });

    deleteChunksStmt.run(record.record_id);
    const chunks = buildRagChunksForRecord(record);
    for (const chunk of chunks) {
      insertChunkStmt.run({
        chunk_id: chunk.chunk_id,
        record_id: chunk.record_id,
        record_type: chunk.record_type,
        vehicle_key: chunk.vehicle_key,
        source_tier: chunk.source_tier,
        verification_status: chunk.verification_status,
        chunk_index: chunk.chunk_index,
        content: chunk.content,
        keywords_json: JSON.stringify(chunk.keywords),
        token_estimate: chunk.token_estimate,
      });
    }

    // Sync field-level provenance entries into indexed SQLite log when present
    db.prepare('DELETE FROM field_provenance_log WHERE record_id = ?').run(record.record_id);
    if (record.field_provenance && typeof record.field_provenance === 'object') {
      const insertProv = db.prepare(`
        INSERT OR REPLACE INTO field_provenance_log (
          provenance_id, record_id, field_path, value_preview, source_url,
          document_title, document_type, extraction_method, raw_excerpt, extracted_at
        ) VALUES (
          @provenance_id, @record_id, @field_path, @value_preview, @source_url,
          @document_title, @document_type, @extraction_method, @raw_excerpt, @extracted_at
        )
      `);
      for (const [fieldPath, entry] of Object.entries(record.field_provenance)) {
        insertProv.run({
          provenance_id: `${record.record_id}::${fieldPath}`,
          record_id: record.record_id,
          field_path: fieldPath,
          value_preview: String(entry.value_preview ?? '').slice(0, 240),
          source_url: entry.source_url ?? record.source.source_url ?? null,
          document_title: entry.document_title ?? record.source.document_title ?? null,
          document_type: entry.document_type ?? 'html',
          extraction_method: entry.extraction_method ?? 'manual_verified',
          raw_excerpt: entry.raw_excerpt ? String(entry.raw_excerpt).slice(0, 400) : null,
          extracted_at: entry.extracted_at ?? now,
        });
      }
    }
  });

  tx();
}

function seedInitialData(): void {
  const insertPolicy = db.prepare(`
    INSERT OR IGNORE INTO domain_policies (
      domain, name, source_tier, requests_per_second, crawl_delay_sec,
      robots_status, last_robots_check, license_note, enabled
    ) VALUES (
      @domain, @name, @source_tier, @requests_per_second, @crawl_delay_sec,
      @robots_status, @last_robots_check, @license_note, @enabled
    )
  `);

  for (const policy of DEFAULT_DOMAIN_POLICIES) {
    insertPolicy.run({ ...policy, enabled: policy.enabled ? 1 : 0 });
  }

  for (const rec of INITIAL_SAMPLE_RECORDS) {
    upsertRecord(rec);
  }

  const insertConflict = db.prepare(`
    INSERT OR IGNORE INTO spec_conflicts (
      conflict_id, existing_record_id, incoming_record_id, field_path,
      existing_value, incoming_value, existing_source, incoming_source,
      status, detected_at
    ) VALUES (
      @conflict_id, @existing_record_id, @incoming_record_id, @field_path,
      @existing_value, @incoming_value, @existing_source, @incoming_source,
      @status, @detected_at
    )
  `);

  for (const conflict of INITIAL_SAMPLE_CONFLICTS) {
    insertConflict.run(conflict);
  }

  // Seed one completed demonstration job so queue UI has immediate realistic provenance history
  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO scrape_jobs (
      job_id, url, domain, target_record_type, source_tier, status,
      retry_count, max_retries, http_status, etag, last_modified,
      robots_allowed, crawl_delay_sec, created_record_id, error_message,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'job-seed-2zrfe-ckp',
    'https://charm.li/Toyota/2014/Corolla/CKP/',
    'charm.li',
    'sensor_specification',
    'oem_verified',
    'completed',
    0,
    3,
    200,
    '"seed-etag-2zrfe-ckp"',
    'Wed, 20 Nov 2026 08:00:00 GMT',
    1,
    3.0,
    'sen-toyota-2zrfe-ckp',
    null,
    now,
    now
  );

  db.prepare(`INSERT OR IGNORE INTO app_state (key, value) VALUES ('offline_mode', 'false')`).run();
}

export function getAllRecords(filters?: {
  record_type?: string;
  source_tier?: string;
  verification_status?: string;
  q?: string;
}): AutomotiveRecord[] {
  const conditions: string[] = [];
  const params: Record<string, string> = {};

  if (filters?.record_type && filters.record_type !== 'all') {
    conditions.push('record_type = @record_type');
    params.record_type = filters.record_type;
  }
  if (filters?.source_tier && filters.source_tier !== 'all') {
    conditions.push('source_tier = @source_tier');
    params.source_tier = filters.source_tier;
  }
  if (filters?.verification_status && filters.verification_status !== 'all') {
    conditions.push('verification_status = @verification_status');
    params.verification_status = filters.verification_status;
  }
  if (filters?.q && filters.q.trim().length > 0) {
    conditions.push('(payload_json LIKE @q OR record_id LIKE @q OR engine_code LIKE @q)');
    params.q = `%${filters.q.trim()}%`;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT payload_json FROM records ${whereClause} ORDER BY updated_at DESC`)
    .all(params) as Array<{ payload_json: string }>;

  return rows.map((r) => JSON.parse(r.payload_json) as AutomotiveRecord);
}

export function getRecordById(recordId: string): AutomotiveRecord | null {
  const row = db
    .prepare('SELECT payload_json FROM records WHERE record_id = ?')
    .get(recordId) as { payload_json: string } | undefined;
  return row ? (JSON.parse(row.payload_json) as AutomotiveRecord) : null;
}

function mapDbJobRow(row: Record<string, unknown>): ScrapeJob {
  let createdIds: string[] = [];
  if (typeof row.created_record_ids_json === 'string' && row.created_record_ids_json) {
    try {
      const parsed = JSON.parse(row.created_record_ids_json);
      if (Array.isArray(parsed)) {
        createdIds = parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
      }
    } catch {
      // Ignore malformed JSON
    }
  }
  if (createdIds.length === 0 && typeof row.created_record_id === 'string' && row.created_record_id) {
    createdIds = [row.created_record_id];
  }

  return {
    job_id: String(row.job_id),
    url: String(row.url),
    domain: String(row.domain),
    target_record_type: row.target_record_type as ScrapeJob['target_record_type'],
    extract_mode: (row.extract_mode === 'single_category' ? 'single_category' : 'all_categories'),
    max_depth: typeof row.max_depth === 'number' && row.max_depth >= 0 ? row.max_depth : 2,
    max_pages: typeof row.max_pages === 'number' && row.max_pages > 0 ? row.max_pages : 15,
    pages_crawled: typeof row.pages_crawled === 'number' ? row.pages_crawled : 0,
    quarantined_count: typeof row.quarantined_count === 'number' ? row.quarantined_count : 0,
    progress_stage: typeof row.progress_stage === 'string' ? row.progress_stage : null,
    extraction_engine:
      row.extraction_engine === 'gemini_hybrid' || row.extraction_engine === 'html_fallback'
        ? row.extraction_engine
        : null,
    source_tier: row.source_tier as ScrapeJob['source_tier'],
    status: row.status as ScrapeJob['status'],
    retry_count: Number(row.retry_count ?? 0),
    max_retries: Number(row.max_retries ?? 3),
    http_status: typeof row.http_status === 'number' ? row.http_status : null,
    etag: typeof row.etag === 'string' ? row.etag : null,
    last_modified: typeof row.last_modified === 'string' ? row.last_modified : null,
    robots_allowed: typeof row.robots_allowed === 'number' ? row.robots_allowed : null,
    crawl_delay_sec: typeof row.crawl_delay_sec === 'number' ? row.crawl_delay_sec : null,
    created_record_id: typeof row.created_record_id === 'string' ? row.created_record_id : null,
    created_record_ids: createdIds,
    error_message: typeof row.error_message === 'string' ? row.error_message : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function getJobById(jobId: string): ScrapeJob | null {
  const row = db.prepare('SELECT * FROM scrape_jobs WHERE job_id = ?').get(jobId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapDbJobRow(row) : null;
}

export function getAllJobs(): ScrapeJob[] {
  const rows = db
    .prepare('SELECT * FROM scrape_jobs ORDER BY created_at DESC LIMIT 120')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapDbJobRow);
}

export function deleteQueuedJob(jobId: string): { deleted: boolean; reason?: string } {
  const existing = getJobById(jobId);
  if (!existing) return { deleted: false, reason: 'Job not found.' };
  if (existing.status === 'running') {
    return { deleted: false, reason: 'Cannot delete a job while it is actively processing.' };
  }
  db.prepare('DELETE FROM scrape_jobs WHERE job_id = ?').run(jobId);
  return { deleted: true };
}

export function getAllDomainPolicies(): DomainPolicy[] {
  const rows = db.prepare('SELECT * FROM domain_policies ORDER BY domain ASC').all() as Array<
    Omit<DomainPolicy, 'enabled'> & { enabled: number }
  >;
  return rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) }));
}

export function getAllConflicts(): SpecConflict[] {
  return db
    .prepare('SELECT * FROM spec_conflicts ORDER BY detected_at DESC')
    .all() as SpecConflict[];
}

export function getAllRagChunks(): RagChunk[] {
  const rows = db
    .prepare('SELECT * FROM rag_chunks ORDER BY record_id ASC, chunk_index ASC')
    .all() as Array<Omit<RagChunk, 'keywords'> & { keywords_json: string }>;
  return rows.map((r) => ({
    chunk_id: r.chunk_id,
    record_id: r.record_id,
    record_type: r.record_type,
    vehicle_key: r.vehicle_key,
    source_tier: r.source_tier,
    verification_status: r.verification_status,
    chunk_index: r.chunk_index,
    content: r.content,
    keywords: JSON.parse(r.keywords_json) as string[],
    token_estimate: r.token_estimate,
  }));
}

export function getOfflineMode(): boolean {
  const row = db
    .prepare(`SELECT value FROM app_state WHERE key = 'offline_mode'`)
    .get() as { value: string } | undefined;
  return row?.value === 'true';
}

export function setOfflineMode(offline: boolean): void {
  db.prepare(
    `INSERT INTO app_state (key, value) VALUES ('offline_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(offline ? 'true' : 'false');
}

export function getWorkerPaused(): boolean {
  const row = db
    .prepare(`SELECT value FROM app_state WHERE key = 'worker_paused'`)
    .get() as { value: string } | undefined;
  return row?.value === 'true';
}

export function setWorkerPaused(paused: boolean): void {
  db.prepare(
    `INSERT INTO app_state (key, value) VALUES ('worker_paused', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(paused ? 'true' : 'false');
}

export function getMasterPrompt(): string {
  const row = db
    .prepare(`SELECT value FROM app_state WHERE key = 'master_prompt'`)
    .get() as { value: string } | undefined;
  return row?.value?.trim() ? row.value : DEFAULT_MASTER_PROMPT;
}

export function setMasterPrompt(prompt: string): void {
  db.prepare(
    `INSERT INTO app_state (key, value) VALUES ('master_prompt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(prompt.trim());
}

export function resetMasterPrompt(): string {
  setMasterPrompt(DEFAULT_MASTER_PROMPT);
  return DEFAULT_MASTER_PROMPT;
}
