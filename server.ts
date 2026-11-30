import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  buildCsvDatabaseZipBuffer,
  getCsvDatabaseTree,
  previewCsvFile,
  readCsvFileRaw,
  rebuildCsvDatabaseFromSqlite,
} from './src/server/csvStorageManager';
import {
  DEFAULT_MASTER_PROMPT,
  db,
  deleteQueuedJob,
  getAllConflicts,
  getAllDomainPolicies,
  getAllJobs,
  getAllRagChunks,
  getAllRecords,
  getMasterPrompt,
  getOfflineMode,
  getRecordById,
  initializeDatabase,
  resetMasterPrompt,
  setMasterPrompt,
  setOfflineMode,
  upsertRecord,
} from './src/server/database';
import {
  deleteOemRegistryEntry,
  listOemRegistryEntries,
  matchOemRegistryForUrl,
  upsertOemRegistryEntry,
} from './src/server/oemRegistry';
import {
  buildPythonPackageZipBuffer,
  listPythonPackageFiles,
  readPythonPackageFile,
} from './src/server/pythonPackageService';
import {
  listQuarantineItems,
  promoteQuarantineItem,
  purgeQuarantineItem,
  quarantineCandidateRecord,
} from './src/server/quarantineService';
import { answerDiagnosticQuestion } from './src/server/ragEngine';
import {
  type AuthenticatedRequest,
  listUserRoles,
  requireAdmin,
  requireAuthenticatedUser,
  requireTechnicianOrAdmin,
  setUserRoleByEmail,
} from './src/server/rbacAuth';
import { getAllSchemasList, validateAutomotiveRecord } from './src/server/schemaValidator';
import {
  checkRobotsForUrl,
  enqueueBulkScrapeJobs,
  enqueueScrapeJob,
  executeScrapeJob,
  getCrawlPagesForJob,
  getQueueWorkerStatus,
  pauseQueueWorker,
  resumeQueueWorker,
  triggerQueueWorker,
} from './src/server/scraperEngine';
import {
  ALLOWED_CHAT_MODELS,
  isAllowedChatModel,
  runMultiTurnChat,
  transcribeAudio,
  type ChatHistoryTurn,
} from './src/server/aiFeaturesService';
import { formatGeminiError } from './src/server/geminiClient';
import type { AutomotiveRecord, ExtractMode, RecordType, SourceTier, UserRole } from './src/types/automotive';
import { parseBulkUrlsInput } from './src/utils/bulkUrlParser';

const VALID_RECORD_TYPES: RecordType[] = [
  'vehicle_identification',
  'ecu_pinout',
  'sensor_specification',
  'oscilloscope_waveform',
  'component_specification',
  'dtc_record',
  'diagnostic_procedure',
];

const VALID_SOURCE_TIERS: SourceTier[] = [
  'oem_verified',
  'aftermarket_reference',
  'generic_guidance',
  'ai_interpretation',
];

async function startServer() {
  initializeDatabase();
  // Ensure organized Brand/Manufacturer/Model/Year CSV folders exist from startup
  rebuildCsvDatabaseFromSqlite();

  const app = express();
  // Route-scoped higher limits for multi-file JSON batch validation, batch ingestion, audio transcription, and bulk CSV URL uploads
  app.use('/api/validate/batch', express.json({ limit: '25mb' }));
  app.use('/api/records/batch', express.json({ limit: '25mb' }));
  app.use('/api/ai/transcribe', express.json({ limit: '25mb' }));
  app.use('/api/jobs/bulk', express.json({ limit: '10mb' }));
  app.use(express.json({ limit: '5mb' }));

  // 0. RBAC Identity & Role Governance
  app.get('/api/auth/me', requireAuthenticatedUser, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  app.get('/api/admin/roles', requireAdmin, (_req, res) => {
    res.json({ roles: listUserRoles() });
  });

  app.post('/api/admin/roles', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email : '';
      const role = req.body?.role as UserRole;
      const updated = setUserRoleByEmail(email, role, req.authUser?.email ?? 'admin');
      res.json({ updated, roles: listUserRoles() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update user role.' });
    }
  });

  // 1. Overview & metrics
  app.get('/api/overview', (_req, res) => {
    const records = getAllRecords();
    const jobs = getAllJobs();
    const conflicts = getAllConflicts();
    const chunks = getAllRagChunks();
    const oemEntries = listOemRegistryEntries();
    const pendingQuarantine = listQuarantineItems('pending');

    const byType: Record<string, number> = {};
    let oemVerifiedCount = 0;
    for (const r of records) {
      byType[r.record_type] = (byType[r.record_type] ?? 0) + 1;
      if (r.source.source_tier === 'oem_verified') oemVerifiedCount++;
    }

    res.json({
      total_records: records.length,
      oem_verified_records: oemVerifiedCount,
      records_by_type: byType,
      total_rag_chunks: chunks.length,
      open_conflicts: conflicts.filter((c) => c.status === 'open').length,
      total_conflicts: conflicts.length,
      quarantine_pending: pendingQuarantine.length,
      queued_jobs: jobs.filter((j) => j.status === 'queued' || j.status === 'deferred_offline').length,
      completed_jobs: jobs.filter((j) => j.status === 'completed').length,
      failed_jobs: jobs.filter(
        (j) => j.status === 'failed' || j.status === 'blocked_robots' || j.status === 'blocked_registry'
      ).length,
      authorized_domains: oemEntries.filter((e) => e.enabled).length,
      offline_mode: getOfflineMode(),
      gemini_configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // 2. Records CRUD & filtering
  app.get('/api/records', (req, res) => {
    const record_type = typeof req.query.record_type === 'string' ? req.query.record_type : undefined;
    const source_tier = typeof req.query.source_tier === 'string' ? req.query.source_tier : undefined;
    const verification_status =
      typeof req.query.verification_status === 'string' ? req.query.verification_status : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;

    const records = getAllRecords({ record_type, source_tier, verification_status, q });
    res.json({ records, count: records.length });
  });

  app.get('/api/records/:id', (req, res) => {
    const record = getRecordById(req.params.id);
    if (!record) {
      res.status(404).json({ error: 'Record not found.' });
      return;
    }
    res.json({ record });
  });

  app.post('/api/records', requireTechnicianOrAdmin, (req, res) => {
    const validation = validateAutomotiveRecord(req.body);
    if (!validation.valid) {
      const hasPlaceholders = (validation.placeholder_violations?.length ?? 0) > 0;
      const quarantined = quarantineCandidateRecord({
        jobId: null,
        sourceUrl: typeof req.body?.source?.source_url === 'string' ? req.body.source.source_url : null,
        recordType: typeof req.body?.record_type === 'string' ? req.body.record_type : 'unknown',
        rejectionReason: hasPlaceholders ? 'placeholder_detected' : 'schema_invalid',
        errors: validation.errors,
        offendingFields: validation.error_details.map((e) => e.path),
        payload: req.body,
      });
      res.status(400).json({
        error: hasPlaceholders
          ? 'Zero-fabrication placeholder guard rejected this record and moved it to Quarantine.'
          : 'Schema Draft 2020-12 validation failed — record moved to Quarantine.',
        validation,
        quarantine_id: quarantined.quarantine_id,
      });
      return;
    }
    if (validation.duplicate_of) {
      res.status(409).json({
        error: `Duplicate technical record detected (matches ${validation.duplicate_of}).`,
        validation,
      });
      return;
    }

    const record = req.body as AutomotiveRecord;
    record.technical_specifications.normalized_units = validation.normalized_units;
    record.data_quality.completeness = validation.completeness;
    record.data_quality.validation_errors = [];

    if (validation.conflicts.length > 0) {
      record.data_quality.verification_status = 'conflict_flagged';
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO spec_conflicts (
          conflict_id, existing_record_id, incoming_record_id, field_path,
          existing_value, incoming_value, existing_source, incoming_source, status, detected_at
        ) VALUES (
          @conflict_id, @existing_record_id, @incoming_record_id, @field_path,
          @existing_value, @incoming_value, @existing_source, @incoming_source, @status, @detected_at
        )
      `);
      for (const c of validation.conflicts) {
        stmt.run(c);
      }
    }

    upsertRecord(record);
    rebuildCsvDatabaseFromSqlite();
    res.status(201).json({ record, validation });
  });

  // 3. Strict Draft 2020-12 Schema Lab
  app.get('/api/schemas', (_req, res) => {
    res.json({ schemas: getAllSchemasList() });
  });

  app.post('/api/validate', (req, res) => {
    const result = validateAutomotiveRecord(req.body);
    res.json(result);
  });

  app.post('/api/validate/batch', (req, res) => {
    interface RawBatchItem {
      fileName?: string;
      fileSize?: number;
      record?: unknown;
      parseError?: string;
    }
    const items: RawBatchItem[] | null = Array.isArray(req.body?.items)
      ? (req.body.items as RawBatchItem[])
      : null;
    if (!items || items.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty items array of JSON records to validate.' });
      return;
    }
    if (items.length > 200) {
      res.status(400).json({ error: 'Batch limit is 200 records per request.' });
      return;
    }

    const allowedRecordTypes: RecordType[] = [
      'vehicle_identification',
      'ecu_pinout',
      'sensor_specification',
      'oscilloscope_waveform',
      'component_specification',
      'dtc_record',
      'diagnostic_procedure',
    ];
    const requestedSchema = req.body?.targetSchema;
    const overrideRecordType: RecordType | undefined =
      typeof requestedSchema === 'string' && allowedRecordTypes.includes(requestedSchema as RecordType)
        ? (requestedSchema as RecordType)
        : undefined;

    const seenIds = new Set<string>();
    const results = items.map((item, index) => {
      const fileName = typeof item?.fileName === 'string' ? item.fileName : `record_${index + 1}.json`;
      const fileSize = typeof item?.fileSize === 'number' && Number.isFinite(item.fileSize) ? item.fileSize : null;
      if (typeof item?.parseError === 'string' && item.parseError) {
        return {
          index,
          fileName,
          fileSize,
          record_id: `syntax_error_${index + 1}`,
          record_type: 'unknown' as const,
          schema_file: null,
          valid: false,
          errors: [`JSON parse error: ${item.parseError}`],
          error_details: [
            {
              path: '/',
              keyword: 'syntax',
              message: item.parseError,
              schema_path: '#/json-syntax',
            },
          ],
          warnings: [],
          completeness: 0,
          normalized_units: {},
          duplicate_of: null,
          conflicts: [],
        };
      }

      const validation = validateAutomotiveRecord(item?.record, overrideRecordType);
      const recObj = (item?.record && typeof item.record === 'object' ? item.record : {}) as Partial<AutomotiveRecord>;
      const recordId =
        typeof recObj.record_id === 'string' && recObj.record_id ? recObj.record_id : `unnamed_${index + 1}`;
      let duplicateOf = validation.duplicate_of;
      if (!duplicateOf && seenIds.has(recordId)) {
        duplicateOf = `batch:${recordId}`;
      }
      seenIds.add(recordId);

      return {
        index,
        fileName,
        fileSize,
        record_id: recordId,
        ...validation,
        duplicate_of: duplicateOf,
      };
    });

    const summary = {
      total: results.length,
      valid: results.filter((r) => r.valid && !r.duplicate_of).length,
      failed: results.filter((r) => !r.valid).length,
      duplicates: results.filter((r) => Boolean(r.duplicate_of)).length,
      conflicts: results.reduce((acc, r) => acc + r.conflicts.length, 0),
    };

    res.json({ summary, results });
  });

  app.post('/api/records/batch', requireTechnicianOrAdmin, (req, res) => {
    const records = Array.isArray(req.body?.records) ? req.body.records : null;
    if (!records || records.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty records array for batch ingestion.' });
      return;
    }
    if (records.length > 200) {
      res.status(400).json({ error: 'Batch ingestion limit is 200 records per request.' });
      return;
    }

    const ingested: string[] = [];
    const skipped: Array<{ record_id: string; reason: string }> = [];
    let conflictsFlagged = 0;
    let quarantinedCount = 0;

    const insertConflictStmt = db.prepare(`
      INSERT OR IGNORE INTO spec_conflicts (
        conflict_id, existing_record_id, incoming_record_id, field_path,
        existing_value, incoming_value, existing_source, incoming_source, status, detected_at
      ) VALUES (
        @conflict_id, @existing_record_id, @incoming_record_id, @field_path,
        @existing_value, @incoming_value, @existing_source, @incoming_source, @status, @detected_at
      )
    `);

    for (const raw of records) {
      const validation = validateAutomotiveRecord(raw);
      const rec = raw as AutomotiveRecord;
      const recId = rec?.record_id ?? 'unknown';

      if (!validation.valid) {
        const hasPlaceholders = (validation.placeholder_violations?.length ?? 0) > 0;
        quarantineCandidateRecord({
          jobId: null,
          sourceUrl: rec?.source?.source_url ?? null,
          recordType: rec?.record_type ?? 'unknown',
          rejectionReason: hasPlaceholders ? 'placeholder_detected' : 'schema_invalid',
          errors: validation.errors,
          offendingFields: validation.error_details.map((e) => e.path),
          payload: raw,
        });
        quarantinedCount++;
        skipped.push({ record_id: recId, reason: validation.errors[0] ?? 'Quarantined' });
        continue;
      }
      if (validation.duplicate_of) {
        skipped.push({ record_id: recId, reason: `Duplicate of ${validation.duplicate_of}` });
        continue;
      }

      rec.technical_specifications.normalized_units = validation.normalized_units;
      rec.data_quality.completeness = validation.completeness;
      rec.data_quality.validation_errors = [];
      if (validation.conflicts.length > 0) {
        rec.data_quality.verification_status = 'conflict_flagged';
        for (const c of validation.conflicts) {
          insertConflictStmt.run(c);
          conflictsFlagged++;
        }
      }

      upsertRecord(rec);
      ingested.push(rec.record_id);
    }

    if (ingested.length > 0) {
      rebuildCsvDatabaseFromSqlite();
    }

    res.status(201).json({
      ingested_count: ingested.length,
      ingested_ids: ingested,
      skipped_count: skipped.length,
      quarantined_count: quarantinedCount,
      skipped,
      conflicts_flagged: conflictsFlagged,
    });
  });

  // 4. Specification Conflicts Audit (never silently overwrites)
  app.get('/api/conflicts', (_req, res) => {
    res.json({ conflicts: getAllConflicts() });
  });

  app.patch('/api/conflicts/:id', requireAdmin, (req, res) => {
    const status = req.body?.status;
    if (!['open', 'kept_existing', 'accepted_incoming', 'annotated_both'].includes(status)) {
      res.status(400).json({ error: 'Invalid conflict resolution status.' });
      return;
    }
    const result = db
      .prepare('UPDATE spec_conflicts SET status = ? WHERE conflict_id = ?')
      .run(status, req.params.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Conflict entry not found.' });
      return;
    }
    res.json({ updated: true, conflict_id: req.params.id, status });
  });

  // 4b. Quarantine Queue Management (Admin promote/purge, authenticated/public read)
  app.get('/api/quarantine', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const validStatus =
      status === 'pending' || status === 'promoted' || status === 'purged' ? status : 'all';
    res.json({ items: listQuarantineItems(validStatus) });
  });

  app.post('/api/quarantine/:id/promote', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const outcome = promoteQuarantineItem(
        String(req.params.id),
        req.body?.payload,
        req.authUser?.email ?? 'admin'
      );
      if (!outcome.promoted) {
        res.status(400).json({
          error: 'Quarantined record still has Draft 2020-12 or zero-fabrication placeholder violations.',
          errors: outcome.errors ?? [],
          item: outcome.item,
        });
        return;
      }
      res.json({
        promoted: true,
        record: outcome.record,
        item: outcome.item,
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to promote quarantine item.' });
    }
  });

  app.delete('/api/quarantine/:id', requireAdmin, (req: AuthenticatedRequest, res) => {
    const purged = purgeQuarantineItem(String(req.params.id), req.authUser?.email ?? 'admin');
    if (!purged) {
      res.status(404).json({ error: 'Quarantine item not found.' });
      return;
    }
    res.json({ purged: true, quarantine_id: req.params.id });
  });

  // 4c. Strict OEM Registry Allowlist (Admin-Editable)
  app.get('/api/oem-registry', (_req, res) => {
    res.json({ entries: listOemRegistryEntries() });
  });

  app.post('/api/oem-registry/check', (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'Provide a URL to verify against the OEM Registry.' });
      return;
    }
    res.json(matchOemRegistryForUrl(url));
  });

  app.post('/api/oem-registry', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const entry = upsertOemRegistryEntry(
        {
          domain: String(req.body?.domain ?? ''),
          label: String(req.body?.label ?? ''),
          manufacturer_family: String(req.body?.manufacturer_family ?? ''),
          source_tier: req.body?.source_tier,
          allowed_path_prefixes: Array.isArray(req.body?.allowed_path_prefixes)
            ? (req.body.allowed_path_prefixes as string[])
            : typeof req.body?.allowed_path_prefixes === 'string'
              ? req.body.allowed_path_prefixes.split(',').map((s: string) => s.trim())
              : ['/'],
          requests_per_second: req.body?.requests_per_second,
          crawl_delay_sec: req.body?.crawl_delay_sec ?? null,
          enabled: req.body?.enabled !== false,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : '',
        },
        req.authUser?.email ?? 'admin'
      );
      res.status(201).json({ entry, entries: listOemRegistryEntries() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save OEM Registry entry.' });
    }
  });

  app.patch('/api/oem-registry/:domain', requireAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const entry = upsertOemRegistryEntry(
        {
          domain: String(req.params.domain),
          label: String(req.body?.label ?? req.params.domain),
          manufacturer_family: String(req.body?.manufacturer_family ?? 'Automotive OEM'),
          source_tier: req.body?.source_tier,
          allowed_path_prefixes: Array.isArray(req.body?.allowed_path_prefixes)
            ? (req.body.allowed_path_prefixes as string[])
            : typeof req.body?.allowed_path_prefixes === 'string'
              ? req.body.allowed_path_prefixes.split(',').map((s: string) => s.trim())
              : ['/'],
          requests_per_second: req.body?.requests_per_second,
          crawl_delay_sec: req.body?.crawl_delay_sec ?? null,
          enabled: req.body?.enabled,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : '',
        },
        req.authUser?.email ?? 'admin'
      );
      res.json({ entry, entries: listOemRegistryEntries() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update OEM Registry entry.' });
    }
  });

  app.delete('/api/oem-registry/:domain', requireAdmin, (req, res) => {
    const deleted = deleteOemRegistryEntry(String(req.params.domain));
    if (!deleted) {
      res.status(404).json({ error: 'OEM Registry entry not found.' });
      return;
    }
    res.json({ deleted: true, domain: req.params.domain, entries: listOemRegistryEntries() });
  });

  // 5. Offline mode toggle, Master Prompt Config & Continuous Sequential SQLite Queue
  app.get('/api/offline-mode', (_req, res) => {
    res.json({ offline_mode: getOfflineMode() });
  });

  app.post('/api/offline-mode', requireTechnicianOrAdmin, (req, res) => {
    const offline = Boolean(req.body?.offline_mode);
    setOfflineMode(offline);
    if (!offline) {
      db.prepare(
        `UPDATE scrape_jobs SET status = 'queued', progress_stage = 'Online restored — queued', updated_at = ? WHERE status = 'deferred_offline'`
      ).run(new Date().toISOString());
      triggerQueueWorker();
    }
    res.json({ offline_mode: offline, worker: getQueueWorkerStatus() });
  });

  app.get('/api/master-prompt', (_req, res) => {
    res.json({
      master_prompt: getMasterPrompt(),
      default_prompt: DEFAULT_MASTER_PROMPT,
    });
  });

  app.put('/api/master-prompt', requireAdmin, (req, res) => {
    const prompt = typeof req.body?.master_prompt === 'string' ? req.body.master_prompt.trim() : '';
    if (prompt.length < 30 || prompt.length > 8000) {
      res.status(400).json({ error: 'Master Prompt must be between 30 and 8,000 characters.' });
      return;
    }
    setMasterPrompt(prompt);
    res.json({ master_prompt: getMasterPrompt() });
  });

  app.post('/api/master-prompt/reset', requireAdmin, (_req, res) => {
    const prompt = resetMasterPrompt();
    res.json({ master_prompt: prompt });
  });

  app.get('/api/worker/status', (_req, res) => {
    res.json({ worker: getQueueWorkerStatus() });
  });

  app.post('/api/worker/pause', requireTechnicianOrAdmin, (_req, res) => {
    res.json({ worker: pauseQueueWorker() });
  });

  app.post('/api/worker/resume', requireTechnicianOrAdmin, (_req, res) => {
    res.json({ worker: resumeQueueWorker() });
  });

  app.get('/api/jobs', (_req, res) => {
    res.json({
      jobs: getAllJobs(),
      offline_mode: getOfflineMode(),
      worker: getQueueWorkerStatus(),
    });
  });

  app.get('/api/jobs/:id/pages', (req, res) => {
    res.json({ job_id: req.params.id, pages: getCrawlPagesForJob(String(req.params.id)) });
  });

  app.post('/api/jobs', requireTechnicianOrAdmin, (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const extract_mode: ExtractMode =
        req.body?.extract_mode === 'single_category' ? 'single_category' : 'all_categories';
      const max_depth = Math.max(0, Math.min(3, Number(req.body?.max_depth ?? 2)));
      const max_pages = Math.max(1, Math.min(30, Number(req.body?.max_pages ?? 15) || 15));
      const target_record_type = VALID_RECORD_TYPES.includes(req.body?.target_record_type)
        ? (req.body.target_record_type as RecordType)
        : 'sensor_specification';
      const source_tier = VALID_SOURCE_TIERS.includes(req.body?.source_tier)
        ? (req.body.source_tier as SourceTier)
        : undefined;
      const autoStart = req.body?.auto_start !== false;

      if (!url) {
        res.status(400).json({ error: 'A valid http:// or https:// URL is required.' });
        return;
      }

      const { job, duplicate } = enqueueScrapeJob({
        url,
        extract_mode,
        max_depth,
        max_pages,
        target_record_type,
        source_tier,
      });

      if (autoStart && !getOfflineMode()) {
        triggerQueueWorker();
      }

      res.status(201).json({
        duplicate,
        job,
        worker: getQueueWorkerStatus(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to enqueue job.' });
    }
  });

  app.post('/api/jobs/bulk', requireTechnicianOrAdmin, (req, res) => {
    const rawInputs: string[] = [];
    if (Array.isArray(req.body?.urls)) {
      for (const item of req.body.urls as unknown[]) {
        if (typeof item === 'string' && item.trim()) {
          rawInputs.push(item);
        }
      }
    } else if (typeof req.body?.urls === 'string' && req.body.urls.trim()) {
      rawInputs.push(req.body.urls);
    }
    if (typeof req.body?.raw_csv === 'string' && req.body.raw_csv.trim()) {
      rawInputs.push(req.body.raw_csv);
    }

    const parsed = parseBulkUrlsInput(rawInputs.join('\n'), { delimiterMode: 'auto' });
    const cleanUrls = parsed.validUrls;
    if (cleanUrls.length === 0) {
      res.status(400).json({
        error: 'Provide at least one valid http:// or https:// URL.',
        invalid: parsed.invalidEntries.map((x) => x.raw),
      });
      return;
    }
    const extract_mode: ExtractMode =
      req.body?.extract_mode === 'single_category' ? 'single_category' : 'all_categories';
    const max_depth = Math.max(0, Math.min(3, Number(req.body?.max_depth ?? 2)));
    const max_pages = Math.max(1, Math.min(30, Number(req.body?.max_pages ?? 15) || 15));
    const target_record_type = VALID_RECORD_TYPES.includes(req.body?.target_record_type)
      ? (req.body.target_record_type as RecordType)
      : 'sensor_specification';
    const source_tier = VALID_SOURCE_TIERS.includes(req.body?.source_tier)
      ? (req.body.source_tier as SourceTier)
      : undefined;

    const result = enqueueBulkScrapeJobs({
      urls: cleanUrls,
      extract_mode,
      max_depth,
      max_pages,
      target_record_type,
      source_tier,
    });

    if (result.enqueued.length > 0 && !getOfflineMode()) {
      triggerQueueWorker();
    }

    res.status(201).json({
      ...result,
      invalid: [...result.invalid, ...parsed.invalidEntries.map((x) => x.raw)],
      worker: getQueueWorkerStatus(),
    });
  });

  app.delete('/api/jobs/:id', requireTechnicianOrAdmin, (req, res) => {
    const outcome = deleteQueuedJob(String(req.params.id));
    if (!outcome.deleted) {
      res.status(400).json({ error: outcome.reason ?? 'Unable to delete job.' });
      return;
    }
    res.json({ deleted: true, job_id: req.params.id, worker: getQueueWorkerStatus() });
  });

  app.post('/api/jobs/:id/run', requireTechnicianOrAdmin, async (req, res) => {
    try {
      const result = await executeScrapeJob(String(req.params.id));
      triggerQueueWorker();
      res.json({ ...result, worker: getQueueWorkerStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Job execution failed.' });
    }
  });

  app.post('/api/jobs/sync-offline', requireTechnicianOrAdmin, (_req, res) => {
    if (getOfflineMode()) {
      res.status(409).json({ error: 'Disable Offline Mode before synchronizing deferred jobs.' });
      return;
    }
    const info = db
      .prepare(
        `UPDATE scrape_jobs SET status = 'queued', progress_stage = 'Queued for sequential sync', updated_at = ? WHERE status = 'deferred_offline'`
      )
      .run(new Date().toISOString());
    triggerQueueWorker();
    res.json({ synced_count: info.changes, worker: getQueueWorkerStatus() });
  });

  app.post('/api/jobs/resume', requireTechnicianOrAdmin, (_req, res) => {
    const info = db
      .prepare(
        `UPDATE scrape_jobs SET status = 'queued', progress_stage = 'Re-queued for retry', updated_at = ? WHERE status IN ('running', 'failed') AND retry_count < max_retries`
      )
      .run(new Date().toISOString());
    if (!getOfflineMode()) {
      triggerQueueWorker();
    }
    res.json({ resumed_count: info.changes, worker: getQueueWorkerStatus() });
  });

  // 6. Live Robots.txt preflight & Domain rate limits
  app.post('/api/robots/check', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'Provide a URL to inspect robots.txt compliance.' });
      return;
    }
    try {
      const registry = matchOemRegistryForUrl(url);
      const decision = await checkRobotsForUrl(url);
      res.json({ ...decision, oem_registry: registry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'robots.txt check failed.' });
    }
  });

  app.get('/api/domains', (_req, res) => {
    res.json({ domains: getAllDomainPolicies() });
  });

  app.patch('/api/domains/:domain', requireAdmin, (req, res) => {
    const rps = Number(req.body?.requests_per_second);
    const crawlDelay =
      req.body?.crawl_delay_sec === null || req.body?.crawl_delay_sec === ''
        ? null
        : Number(req.body?.crawl_delay_sec);
    const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : 1;

    if (Number.isNaN(rps) || rps < 0.05 || rps > 5) {
      res.status(400).json({ error: 'requests_per_second must be between 0.05 and 5.0.' });
      return;
    }

    const info = db
      .prepare(
        `UPDATE domain_policies SET requests_per_second = ?, crawl_delay_sec = ?, enabled = ? WHERE domain = ?`
      )
      .run(rps, crawlDelay, enabled, req.params.domain);

    if (info.changes === 0) {
      res.status(404).json({ error: 'Domain policy not found.' });
      return;
    }
    res.json({ updated: true, domain: req.params.domain, requests_per_second: rps, crawl_delay_sec: crawlDelay });
  });

  // 7. Local RAG Chunks & Hybrid Diagnostic Q&A
  app.get('/api/rag/chunks', (_req, res) => {
    const chunks = getAllRagChunks();
    res.json({ chunks, count: chunks.length });
  });

  app.post('/api/qa/ask', async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    const mode = req.body?.mode === 'local' ? 'local' : 'hybrid';
    if (!question || question.length < 3) {
      res.status(400).json({ error: 'Enter a diagnostic question (at least 3 characters).' });
      return;
    }
    const result = await answerDiagnosticQuestion({ question, mode });
    res.json(result);
  });

  // 7b. Multi-Turn Gemini Diagnostic Chatbot (Server-Side @google/genai)
  app.post('/api/ai/chat', async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 12000) {
      res.status(400).json({ error: 'Enter a chat message between 1 and 12,000 characters.' });
      return;
    }

    const requestedModel = req.body?.model ?? 'gemini-4-hydrogen';
    if (!isAllowedChatModel(requestedModel)) {
      res.status(400).json({
        error: `Unsupported chat model "${String(requestedModel)}". Allowed models: ${ALLOWED_CHAT_MODELS.join(', ')}.`,
      });
      return;
    }

    const rawHistory: unknown[] = Array.isArray(req.body?.history) ? req.body.history : [];
    const history: ChatHistoryTurn[] = rawHistory
      .filter(
        (item: unknown): item is { role: 'user' | 'model'; text: string } =>
          Boolean(item) &&
          typeof item === 'object' &&
          ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'model') &&
          typeof (item as { text?: unknown }).text === 'string'
      )
      .map((item: { role: 'user' | 'model'; text: string }) => ({ role: item.role, text: item.text }));

    const systemInstruction =
      typeof req.body?.systemInstruction === 'string' ? req.body.systemInstruction : undefined;

    try {
      const result = await runMultiTurnChat({
        model: requestedModel,
        message,
        history,
        systemInstruction,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // 7c. Audio Transcription (gemini-3.5-transcribe via Server-Side @google/genai)
  app.post('/api/ai/transcribe', async (req, res) => {
    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
    const promptHint = typeof req.body?.promptHint === 'string' ? req.body.promptHint : undefined;

    if (!audioBase64.trim() || !mimeType.trim()) {
      res.status(400).json({ error: 'Both audioBase64 and mimeType are required for audio transcription.' });
      return;
    }

    try {
      const result = await transcribeAudio({
        audioBase64,
        mimeType,
        promptHint,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // 8. Batch Export (JSON + RAG JSONL)
  app.get('/api/export/json', (_req, res) => {
    const records = getAllRecords();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="autoelectric_lab_knowledge_base.json"');
    res.send(JSON.stringify(records, null, 2));
  });

  app.get('/api/export/jsonl', (_req, res) => {
    const chunks = getAllRagChunks();
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="autoelectric_lab_rag_chunks.jsonl"');
    res.send(chunks.map((c) => JSON.stringify(c)).join('\n') + (chunks.length > 0 ? '\n' : ''));
  });

  // 8b. Organized Brand / Manufacturer / Model / Year CSV Storage Manager
  app.get('/api/csv-database/tree', (_req, res) => {
    res.json({ tree: getCsvDatabaseTree() });
  });

  app.get('/api/csv-database/preview', (req, res) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      res.json({ preview: previewCsvFile(rel, 100) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to preview CSV file.' });
    }
  });

  app.get('/api/csv-database/download', (req, res) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      const { fileName, content } = readCsvFileRaw(rel);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
      res.send(content);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to download CSV file.' });
    }
  });

  app.get('/api/csv-database/zip', async (_req, res) => {
    try {
      const zipBuffer = await buildCsvDatabaseZipBuffer();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="autoelectric_csv_database.zip"');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build CSV ZIP bundle.' });
    }
  });

  app.post('/api/csv-database/rebuild', requireAdmin, (_req, res) => {
    const tree = rebuildCsvDatabaseFromSqlite();
    res.json({ rebuilt: true, tree });
  });

  // 9. Python 3.11+ Package Studio & ZIP Download
  app.get('/api/python-package/files', (_req, res) => {
    res.json({ files: listPythonPackageFiles() });
  });

  app.get('/api/python-package/file', (req, res) => {
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      res.json(readPythonPackageFile(rel));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read file.' });
    }
  });

  app.get('/api/python-package/download', async (_req, res) => {
    try {
      const zipBuffer = await buildPythonPackageZipBuffer();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="automotive_knowledge_scraper.zip"');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build ZIP bundle.' });
    }
  });

  // Structured JSON error handler for API payload-too-large / malformed JSON errors
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err || typeof err !== 'object') {
      next(err);
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number; message?: string };
    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({
        error: 'Request payload is too large. Split large JSON exports into smaller batches (up to 25 MB per batch) and try again.',
      });
      return;
    }
    if (e.type === 'entity.parse.failed' || e.status === 400 || e.statusCode === 400) {
      res.status(400).json({
        error: 'Malformed JSON request payload.',
      });
      return;
    }
    next(err);
  });

  // Mount Vite middleware in dev or serve dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`AutoElectric Lab Pro server running on http://0.0.0.0:${port}`);
    // Resume any queued jobs stored in SQLite on startup
    triggerQueueWorker();
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
