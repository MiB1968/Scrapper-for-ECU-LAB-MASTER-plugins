import * as cheerio from 'cheerio';
import dns from 'dns/promises';
import net from 'net';
import type {
  AutomotiveRecord,
  CrawlDocumentType,
  CrawlPageRecord,
  ExtractMode,
  QueueWorkerStatus,
  RecordType,
  ScrapeJob,
  SourceTier,
} from '../types/automotive';
import { rebuildCsvDatabaseFromSqlite } from './csvStorageManager';
import {
  db,
  getJobById,
  getMasterPrompt,
  getOfflineMode,
  getWorkerPaused,
  setWorkerPaused,
  upsertRecord,
} from './database';
import {
  type CrawledPageContent,
  detectDocumentType,
  extractRecordsWithMasterPrompt,
  parseMultiFormatDocument,
} from './masterExtractor';
import { matchOemRegistryForUrl } from './oemRegistry';
import { quarantineCandidateRecord } from './quarantineService';
import { validateAutomotiveRecord } from './schemaValidator';

const USER_AGENT = 'AutoElectricLabProBot/1.0 (+https://autoelectriclab.pro/responsible-scraper)';

// In-memory per-domain request timestamp tracker for rate limiting
const domainLastRequestMs = new Map<string, number>();

// Single-flight sequential background worker state
let workerLoopActive = false;
let activeJobId: string | null = null;

interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelay: number | null;
}

function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Validates that a user-supplied URL uses http(s) and resolves only to public routable IPs.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format. Provide a complete http:// or https:// URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked protocol "${parsed.protocol}". Only http: and https: URLs are allowed.`);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`Blocked local or internal host "${hostname}".`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private or reserved IP address "${hostname}".`);
    }
    return parsed;
  }

  try {
    const addresses = await dns.lookup(hostname, { all: true });
    if (addresses.length === 0) {
      throw new Error(`Unable to resolve hostname "${hostname}".`);
    }
    for (const addr of addresses) {
      if (isPrivateOrReservedIp(addr.address)) {
        throw new Error(`Blocked host "${hostname}" because it resolves to a private or reserved network address.`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Blocked')) {
      throw err;
    }
    throw new Error(`DNS resolution failed for "${hostname}". Verify connectivity or switch to Offline Queue mode.`);
  }

  return parsed;
}

export function parseRobotsTxt(robotsContent: string): RobotsRules {
  const lines = robotsContent.split(/\r?\n/);
  let currentGroupMatches = false;
  const specificRules: RobotsRules = { disallow: [], allow: [], crawlDelay: null };
  const wildcardRules: RobotsRules = { disallow: [], allow: [], crawlDelay: null };
  let activeTarget: RobotsRules | null = null;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const field = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (field === 'user-agent') {
      const ua = value.toLowerCase();
      if (ua.includes('autoelectriclabprobot')) {
        activeTarget = specificRules;
        currentGroupMatches = true;
      } else if (ua === '*') {
        activeTarget = wildcardRules;
        currentGroupMatches = true;
      } else {
        activeTarget = null;
        currentGroupMatches = false;
      }
    } else if (currentGroupMatches && activeTarget) {
      if (field === 'disallow' && value) {
        activeTarget.disallow.push(value);
      } else if (field === 'allow' && value) {
        activeTarget.allow.push(value);
      } else if (field === 'crawl-delay') {
        const parsed = parseFloat(value);
        if (!Number.isNaN(parsed) && parsed >= 0) {
          activeTarget.crawlDelay = parsed;
        }
      }
    }
  }

  const hasSpecific =
    specificRules.disallow.length > 0 || specificRules.allow.length > 0 || specificRules.crawlDelay !== null;
  return hasSpecific ? specificRules : wildcardRules;
}

export function isPathAllowedByRobots(pathname: string, rules: RobotsRules): boolean {
  let longestAllow = -1;
  let longestDisallow = -1;

  for (const pattern of rules.allow) {
    if (pathname.startsWith(pattern) && pattern.length > longestAllow) {
      longestAllow = pattern.length;
    }
  }
  for (const pattern of rules.disallow) {
    if (pattern === '/' && pattern.length > longestDisallow) {
      longestDisallow = 1;
    } else if (pathname.startsWith(pattern) && pattern.length > longestDisallow) {
      longestDisallow = pattern.length;
    }
  }

  if (longestDisallow === -1) return true;
  return longestAllow >= longestDisallow;
}

export async function assertAuthorizedOemUrl(rawUrl: string): Promise<{
  parsed: URL;
  registryEntry: NonNullable<ReturnType<typeof matchOemRegistryForUrl>['entry']>;
}> {
  const reg = matchOemRegistryForUrl(rawUrl);
  if (!reg.authorized || !reg.entry) {
    throw new Error(reg.reason);
  }
  const parsed = await assertSafePublicUrl(rawUrl);
  return { parsed, registryEntry: reg.entry };
}

async function safeFetchPublic(
  rawUrl: string,
  init: RequestInit,
  timeoutMs: number,
  maxRedirects = 3,
  enforceOemRegistry = true
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (enforceOemRegistry) {
      await assertAuthorizedOemUrl(currentUrl);
    } else {
      await assertSafePublicUrl(currentUrl);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        ...init,
        signal: controller.signal,
        redirect: 'manual',
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return { response: res, finalUrl: currentUrl };
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      return { response: res, finalUrl: currentUrl };
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error('Too many redirects while fetching remote URL.');
}

export async function checkRobotsForUrl(rawUrl: string): Promise<{
  domain: string;
  allowed: boolean;
  crawl_delay_sec: number | null;
  robots_url: string;
  rules_count: number;
  note: string;
}> {
  const parsed = await assertSafePublicUrl(rawUrl);
  const robotsUrl = `${parsed.protocol}//${parsed.host}/robots.txt`;
  const domain = parsed.hostname.replace(/^www\./, '');

  try {
    const { response: res } = await safeFetchPublic(
      robotsUrl,
      { headers: { 'User-Agent': USER_AGENT } },
      7000,
      3,
      false
    );

    let rules: RobotsRules = { disallow: [], allow: [], crawlDelay: null };
    let note = 'robots.txt fetched and evaluated.';

    if (res.status === 200) {
      const body = await res.text();
      rules = parseRobotsTxt(body);
    } else if (res.status === 404) {
      note = 'No robots.txt found (HTTP 404); applying conservative default domain rate limit.';
    } else if (res.status === 401 || res.status === 403) {
      rules = { disallow: ['/'], allow: [], crawlDelay: null };
      note = `robots.txt returned HTTP ${res.status}; crawling halted out of caution.`;
    } else {
      note = `robots.txt returned HTTP ${res.status}; conservative rate limit enforced.`;
    }

    const allowed = isPathAllowedByRobots(parsed.pathname || '/', rules);
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO domain_policies (
        domain, name, source_tier, requests_per_second, crawl_delay_sec,
        robots_status, last_robots_check, robots_rules_json, license_note, enabled
      ) VALUES (?, ?, 'aftermarket_reference', 0.5, ?, ?, ?, ?, 'Verify website terms of service & copyright before ingestion', 1)
      ON CONFLICT(domain) DO UPDATE SET
        crawl_delay_sec = COALESCE(excluded.crawl_delay_sec, domain_policies.crawl_delay_sec),
        robots_status = excluded.robots_status,
        last_robots_check = excluded.last_robots_check,
        robots_rules_json = excluded.robots_rules_json
    `).run(
      domain,
      `${domain} (Public Technical Source)`,
      rules.crawlDelay,
      allowed ? 'allowed' : 'disallowed',
      now,
      JSON.stringify(rules)
    );

    return {
      domain,
      allowed,
      crawl_delay_sec: rules.crawlDelay,
      robots_url: robotsUrl,
      rules_count: rules.disallow.length + rules.allow.length,
      note,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'robots.txt lookup failed';
    return {
      domain,
      allowed: false,
      crawl_delay_sec: null,
      robots_url: robotsUrl,
      rules_count: 0,
      note: `Unable to verify robots.txt (${msg}); crawling paused to preserve compliance.`,
    };
  }
}

async function waitForDomainRateLimit(domain: string, crawlDelaySec: number | null): Promise<void> {
  const policy = db
    .prepare('SELECT requests_per_second, crawl_delay_sec FROM domain_policies WHERE domain = ?')
    .get(domain) as { requests_per_second: number; crawl_delay_sec: number | null } | undefined;

  const rps = policy?.requests_per_second && policy.requests_per_second > 0 ? policy.requests_per_second : 0.5;
  const minDelayMs = Math.max(
    Math.ceil(1000 / rps),
    Math.ceil((crawlDelaySec ?? policy?.crawl_delay_sec ?? 1.0) * 1000)
  );

  const lastMs = domainLastRequestMs.get(domain) ?? 0;
  const elapsed = Date.now() - lastMs;
  if (elapsed < minDelayMs) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(minDelayMs - elapsed, 3000)));
  }
  domainLastRequestMs.set(domain, Date.now());
}

/**
 * Discovers relevant same-family automotive technical links & technical documents (HTML, PDF, JSON, CSV)
 * restricted strictly to authorized OEM Registry URLs.
 */
function discoverSameFamilyLinks(html: string, currentUrl: string, maxLinks: number): string[] {
  if (maxLinks <= 0) return [];
  const base = new URL(currentUrl);
  const $ = cheerio.load(html);

  const TECH_RE =
    /(pinout|wiring|ecu|ecm|pcm|sensor|ckp|cmp|maf|map|tps|ect|o2|waveform|scope|oscilloscope|dtc|obd|p0\d{3}|spec|test|procedure|diagram|voltage|resistance|injector|coil|can-bus|troubleshooting|manual|service|bulletin|tsb|connector|harness)/i;
  const SKIP_EXT_RE = /\.(jpg|jpeg|png|gif|webp|svg|zip|rar|7z|mp4|mp3|avi|mov|css|js|ico|woff|woff2|ttf)(\?|$)/i;
  const SKIP_PATH_RE = /(login|signin|signup|register|cart|checkout|privacy|terms|contact|about|cookie|wp-admin|forum\/post|search\?)/i;

  const scored = new Map<string, number>();
  const baseRootDomain = base.hostname.toLowerCase().replace(/^www\./, '');
  const baseDir = base.pathname.split('/').slice(0, -1).join('/');

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')?.trim();
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) return;
    try {
      const resolved = new URL(href, currentUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
      const targetHost = resolved.hostname.toLowerCase().replace(/^www\./, '');
      // Restrict recursive discovery to same host or same OEM domain family
      if (targetHost !== baseRootDomain && !targetHost.endsWith(`.${baseRootDomain}`)) return;
      resolved.hash = '';
      const clean = resolved.toString();
      if (clean === currentUrl || SKIP_EXT_RE.test(resolved.pathname) || SKIP_PATH_RE.test(resolved.pathname)) return;

      // Enforce OEM Registry allowlist & path prefix rules on discovered links
      const reg = matchOemRegistryForUrl(clean);
      if (!reg.authorized) return;

      const anchorText = $(el).text().replace(/\s+/g, ' ').trim();
      let score = 1;
      if (TECH_RE.test(resolved.pathname)) score += 4;
      if (TECH_RE.test(anchorText)) score += 3;
      if (/\.(pdf|json|csv|tsv)$/i.test(resolved.pathname)) score += 3;
      if (baseDir && resolved.pathname.startsWith(baseDir)) score += 2;

      const prev = scored.get(clean) ?? 0;
      if (score > prev) scored.set(clean, score);
    } catch {
      // Ignore malformed href
    }
  });

  return Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxLinks)
    .map(([u]) => u);
}

function recordCrawlPage(entry: {
  job_id: string;
  url: string;
  parent_url: string | null;
  depth: number;
  document_type: CrawlDocumentType;
  status: CrawlPageRecord['status'];
  http_status: number | null;
  title: string | null;
  records_extracted?: number;
  quarantined_count?: number;
  error_message?: string | null;
}): void {
  const pageId = `pg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(`
    INSERT INTO crawl_pages (
      page_id, job_id, url, parent_url, depth, document_type, status,
      http_status, title, records_extracted, quarantined_count, error_message, crawled_at
    ) VALUES (
      @page_id, @job_id, @url, @parent_url, @depth, @document_type, @status,
      @http_status, @title, @records_extracted, @quarantined_count, @error_message, @crawled_at
    )
  `).run({
    page_id: pageId,
    job_id: entry.job_id,
    url: entry.url,
    parent_url: entry.parent_url,
    depth: entry.depth,
    document_type: entry.document_type,
    status: entry.status,
    http_status: entry.http_status,
    title: entry.title,
    records_extracted: entry.records_extracted ?? 0,
    quarantined_count: entry.quarantined_count ?? 0,
    error_message: entry.error_message ?? null,
    crawled_at: new Date().toISOString(),
  });
}

export function getCrawlPagesForJob(jobId: string): CrawlPageRecord[] {
  return db
    .prepare('SELECT * FROM crawl_pages WHERE job_id = ? ORDER BY depth ASC, crawled_at ASC')
    .all(jobId) as CrawlPageRecord[];
}

function updateJobProgress(jobId: string, stage: string, pagesCrawled?: number): void {
  if (typeof pagesCrawled === 'number') {
    db.prepare(`UPDATE scrape_jobs SET progress_stage = ?, pages_crawled = ?, updated_at = ? WHERE job_id = ?`).run(
      stage,
      pagesCrawled,
      new Date().toISOString(),
      jobId
    );
  } else {
    db.prepare(`UPDATE scrape_jobs SET progress_stage = ?, updated_at = ? WHERE job_id = ?`).run(
      stage,
      new Date().toISOString(),
      jobId
    );
  }
}

export function enqueueScrapeJob(params: {
  url: string;
  target_record_type?: RecordType;
  extract_mode?: ExtractMode;
  max_depth?: number;
  max_pages?: number;
  source_tier?: SourceTier;
}): { job: ScrapeJob; duplicate: boolean } {
  const cleanUrl = params.url.trim();
  const existingRow = db
    .prepare(`SELECT job_id FROM scrape_jobs WHERE url = ? AND status IN ('queued', 'running', 'deferred_offline')`)
    .get(cleanUrl) as { job_id: string } | undefined;

  if (existingRow) {
    const existing = getJobById(existingRow.job_id);
    if (existing) return { job: existing, duplicate: true };
  }

  let domain = 'unknown';
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http:// and https:// URLs are supported.');
    }
    domain = parsed.hostname.replace(/^www\./, '');
  } catch {
    throw new Error('Invalid URL provided to scraping queue. Include http:// or https://.');
  }

  // Strict OEM Registry Gate on enqueue
  const registryCheck = matchOemRegistryForUrl(cleanUrl);
  if (!registryCheck.authorized || !registryCheck.entry) {
    quarantineCandidateRecord({
      jobId: null,
      sourceUrl: cleanUrl,
      recordType: params.target_record_type ?? 'unknown',
      rejectionReason: 'unauthorized_domain',
      errors: [registryCheck.reason],
      offendingFields: ['source.source_url'],
      payload: { submitted_url: cleanUrl, domain, reason: registryCheck.reason },
    });
    throw new Error(registryCheck.reason);
  }

  const isOffline = getOfflineMode();
  const now = new Date().toISOString();
  const extractMode: ExtractMode = params.extract_mode === 'single_category' ? 'single_category' : 'all_categories';
  const maxDepth = Math.max(0, Math.min(3, Math.round(params.max_depth ?? 2)));
  const maxPages = Math.max(1, Math.min(30, Math.round(params.max_pages ?? 15)));
  const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const promptSnapshot = getMasterPrompt();

  db.prepare(`
    INSERT INTO scrape_jobs (
      job_id, url, domain, target_record_type, extract_mode, max_depth, max_pages, pages_crawled,
      quarantined_count, progress_stage, extraction_engine, source_tier, status,
      retry_count, max_retries, http_status, etag, last_modified,
      robots_allowed, crawl_delay_sec, created_record_id, created_record_ids_json,
      error_message, master_prompt_snapshot, created_at, updated_at
    ) VALUES (
      @job_id, @url, @domain, @target_record_type, @extract_mode, @max_depth, @max_pages, 0,
      0, @progress_stage, NULL, @source_tier, @status,
      0, 3, NULL, NULL, NULL,
      NULL, NULL, NULL, '[]',
      @error_message, @master_prompt_snapshot, @created_at, @updated_at
    )
  `).run({
    job_id: jobId,
    url: cleanUrl,
    domain,
    target_record_type: params.target_record_type ?? 'sensor_specification',
    extract_mode: extractMode,
    max_depth: maxDepth,
    max_pages: maxPages,
    progress_stage: isOffline
      ? 'Deferred (Offline Mode)'
      : `Queued (OEM Authorized · Depth ${maxDepth} · Max ${maxPages} pages)`,
    source_tier: params.source_tier ?? registryCheck.entry.source_tier,
    status: isOffline ? 'deferred_offline' : 'queued',
    error_message: isOffline ? 'Queued while Offline Mode is enabled — will synchronize when online.' : null,
    master_prompt_snapshot: promptSnapshot,
    created_at: now,
    updated_at: now,
  });

  const job = getJobById(jobId)!;
  return { job, duplicate: false };
}

export function enqueueBulkScrapeJobs(params: {
  urls: string[];
  extract_mode?: ExtractMode;
  max_depth?: number;
  max_pages?: number;
  target_record_type?: RecordType;
  source_tier?: SourceTier;
}): {
  enqueued: ScrapeJob[];
  duplicates: string[];
  invalid: Array<{ url: string; reason: string }>;
} {
  const enqueued: ScrapeJob[] = [];
  const duplicates: string[] = [];
  const invalid: Array<{ url: string; reason: string }> = [];

  for (const raw of params.urls.slice(0, 25)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const { job, duplicate } = enqueueScrapeJob({
        url: trimmed,
        extract_mode: params.extract_mode,
        max_depth: params.max_depth,
        max_pages: params.max_pages,
        target_record_type: params.target_record_type,
        source_tier: params.source_tier,
      });
      if (duplicate) {
        duplicates.push(trimmed);
      } else {
        enqueued.push(job);
      }
    } catch (err) {
      invalid.push({ url: trimmed, reason: err instanceof Error ? err.message : 'Invalid URL' });
    }
  }

  return { enqueued, duplicates, invalid };
}

export async function executeScrapeJob(jobId: string): Promise<{
  job: ScrapeJob;
  record: AutomotiveRecord | null;
  records: AutomotiveRecord[];
  validation_errors: string[];
}> {
  const rawRow = db.prepare('SELECT * FROM scrape_jobs WHERE job_id = ?').get(jobId) as
    | (Record<string, unknown> & { master_prompt_snapshot?: string | null })
    | undefined;
  const job = getJobById(jobId);
  if (!job || !rawRow) {
    throw new Error(`Scrape job "${jobId}" not found.`);
  }

  if (getOfflineMode()) {
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE scrape_jobs SET status = 'deferred_offline', progress_stage = 'Deferred (Offline Mode)', error_message = ?, updated_at = ? WHERE job_id = ?`
    ).run(
      'Offline Mode active: job stored safely in SQLite queue for synchronization when online.',
      now,
      jobId
    );
    return {
      job: getJobById(jobId)!,
      record: null,
      records: [],
      validation_errors: [],
    };
  }

  activeJobId = jobId;
  const startTs = new Date().toISOString();
  db.prepare(
    `UPDATE scrape_jobs SET status = 'running', pages_crawled = 0, progress_stage = 'Validating URL & checking robots.txt', error_message = NULL, updated_at = ? WHERE job_id = ?`
  ).run(startTs, jobId);

  try {
    // Clear previous crawl page entries if this is a retry
    db.prepare('DELETE FROM crawl_pages WHERE job_id = ?').run(jobId);

    // 1. Strict OEM Registry + Public Network Address verification on root seed URL
    let rootRegistryEntry: NonNullable<ReturnType<typeof matchOemRegistryForUrl>['entry']>;
    try {
      const verified = await assertAuthorizedOemUrl(job.url);
      rootRegistryEntry = verified.registryEntry;
    } catch (authErr) {
      const reason = authErr instanceof Error ? authErr.message : 'Blocked by OEM Registry.';
      recordCrawlPage({
        job_id: jobId,
        url: job.url,
        parent_url: null,
        depth: 0,
        document_type: detectDocumentType(job.url, null),
        status: 'blocked_registry',
        http_status: null,
        title: null,
        error_message: reason,
      });
      db.prepare(`
        UPDATE scrape_jobs
        SET status = 'blocked_registry', progress_stage = 'Blocked by Strict OEM Registry',
            error_message = ?, updated_at = ?
        WHERE job_id = ?
      `).run(reason, new Date().toISOString(), jobId);
      return {
        job: getJobById(jobId)!,
        record: null,
        records: [],
        validation_errors: [reason],
      };
    }

    // 2. Responsible robots.txt verification on root URL
    const rootRobots = await checkRobotsForUrl(job.url);
    if (!rootRobots.allowed) {
      recordCrawlPage({
        job_id: jobId,
        url: job.url,
        parent_url: null,
        depth: 0,
        document_type: detectDocumentType(job.url, null),
        status: 'skipped_robots',
        http_status: null,
        title: null,
        error_message: rootRobots.note,
      });
      db.prepare(`
        UPDATE scrape_jobs
        SET status = 'blocked_robots', robots_allowed = 0, crawl_delay_sec = ?,
            progress_stage = 'Halted by robots.txt', error_message = ?, updated_at = ?
        WHERE job_id = ?
      `).run(rootRobots.crawl_delay_sec, rootRobots.note, new Date().toISOString(), jobId);
      return {
        job: getJobById(jobId)!,
        record: null,
        records: [],
        validation_errors: [],
      };
    }

    // 3. Persistent BFS Recursive Same-Family Crawl (Depth 0 .. job.max_depth, capped at job.max_pages)
    const maxDepth = Math.max(0, Math.min(3, job.max_depth ?? 2));
    const maxPages = Math.max(1, Math.min(30, job.max_pages ?? 15));
    const visited = new Set<string>();
    const frontier: Array<{ url: string; parentUrl: string | null; depth: number }> = [
      { url: job.url, parentUrl: null, depth: 0 },
    ];

    const crawledPages: CrawledPageContent[] = [];
    let rootHttpStatus: number | null = null;
    let rootEtag: string | null = null;
    let rootLastModified: string | null = null;

    while (frontier.length > 0 && crawledPages.length < maxPages) {
      const current = frontier.shift()!;
      const normalizedKey = current.url.replace(/#.*$/, '');
      if (visited.has(normalizedKey)) continue;
      visited.add(normalizedKey);

      const pageNum = crawledPages.length + 1;
      updateJobProgress(
        jobId,
        `Depth ${current.depth}/${maxDepth} · Fetching page ${pageNum}/${maxPages} (${job.domain})`,
        crawledPages.length
      );

      // Verify Strict OEM Registry & public IP at every hop
      try {
        await assertAuthorizedOemUrl(current.url);
      } catch (hopErr) {
        recordCrawlPage({
          job_id: jobId,
          url: current.url,
          parent_url: current.parentUrl,
          depth: current.depth,
          document_type: detectDocumentType(current.url, null),
          status: 'blocked_registry',
          http_status: null,
          title: null,
          error_message: hopErr instanceof Error ? hopErr.message : 'Blocked by OEM Registry',
        });
        continue;
      }

      // Check robots.txt for child hops
      let hopCrawlDelay = rootRobots.crawl_delay_sec ?? rootRegistryEntry.crawl_delay_sec;
      if (current.depth > 0) {
        const hopRobots = await checkRobotsForUrl(current.url);
        if (!hopRobots.allowed) {
          recordCrawlPage({
            job_id: jobId,
            url: current.url,
            parent_url: current.parentUrl,
            depth: current.depth,
            document_type: detectDocumentType(current.url, null),
            status: 'skipped_robots',
            http_status: null,
            title: null,
            error_message: hopRobots.note,
          });
          continue;
        }
        hopCrawlDelay = hopRobots.crawl_delay_sec ?? hopCrawlDelay;
      }

      await waitForDomainRateLimit(job.domain, hopCrawlDelay);

      const cached = db
        .prepare('SELECT etag, last_modified FROM url_cache WHERE url = ?')
        .get(current.url) as { etag: string | null; last_modified: string | null } | undefined;

      const reqHeaders: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/json,text/csv,application/pdf;q=0.9,*/*;q=0.8',
      };
      if (maxPages === 1 && current.depth === 0 && cached?.etag) reqHeaders['If-None-Match'] = cached.etag;
      if (maxPages === 1 && current.depth === 0 && cached?.last_modified) {
        reqHeaders['If-Modified-Since'] = cached.last_modified;
      }

      try {
        const { response: res, finalUrl } = await safeFetchPublic(
          current.url,
          { headers: reqHeaders },
          current.depth === 0 ? 14000 : 10000,
          3,
          true
        );

        if (current.depth === 0) {
          rootHttpStatus = res.status;
          rootEtag = res.headers.get('etag');
          rootLastModified = res.headers.get('last-modified');
        }

        if (res.status === 304 && current.depth === 0 && maxPages === 1) {
          recordCrawlPage({
            job_id: jobId,
            url: finalUrl,
            parent_url: null,
            depth: 0,
            document_type: detectDocumentType(finalUrl, res.headers.get('content-type')),
            status: 'cached_304',
            http_status: 304,
            title: 'Unchanged (HTTP 304)',
          });
          db.prepare(`
            UPDATE scrape_jobs
            SET status = 'completed', http_status = 304, robots_allowed = 1, crawl_delay_sec = ?,
                progress_stage = 'HTTP 304 — cached content unchanged',
                error_message = 'HTTP 304 Not Modified — content unchanged since cached ETag/Last-Modified.',
                updated_at = ?
            WHERE job_id = ?
          `).run(hopCrawlDelay, new Date().toISOString(), jobId);
          return {
            job: getJobById(jobId)!,
            record: null,
            records: [],
            validation_errors: [],
          };
        }

        if (res.status === 429 && current.depth === 0) {
          const retryAfter = res.headers.get('retry-after') ?? '60';
          recordCrawlPage({
            job_id: jobId,
            url: finalUrl,
            parent_url: null,
            depth: 0,
            document_type: 'html',
            status: 'failed',
            http_status: 429,
            title: null,
            error_message: `HTTP 429 Rate Limited (Retry-After: ${retryAfter}s)`,
          });
          db.prepare(`
            UPDATE scrape_jobs
            SET status = 'failed', http_status = 429, retry_count = retry_count + 1, robots_allowed = 1,
                progress_stage = 'Rate limited (HTTP 429)',
                error_message = ?, updated_at = ?
            WHERE job_id = ?
          `).run(
            `HTTP 429 Rate Limited (Retry-After: ${retryAfter}s). Job scheduled for backoff retry.`,
            new Date().toISOString(),
            jobId
          );
          return {
            job: getJobById(jobId)!,
            record: null,
            records: [],
            validation_errors: [],
          };
        }

        if (!res.ok) {
          recordCrawlPage({
            job_id: jobId,
            url: finalUrl,
            parent_url: current.parentUrl,
            depth: current.depth,
            document_type: detectDocumentType(finalUrl, res.headers.get('content-type')),
            status: 'failed',
            http_status: res.status,
            title: null,
            error_message: `Upstream HTTP ${res.status} ${res.statusText}`,
          });
          if (current.depth === 0) {
            throw new Error(`Upstream HTTP ${res.status} ${res.statusText}`);
          }
          continue;
        }

        const contentType = res.headers.get('content-type');
        const arrayBuf = await res.arrayBuffer();
        const bodyBuffer = Buffer.from(arrayBuf.slice(0, 2 * 1024 * 1024)); // Cap at 2MB per document
        const parsedPage = parseMultiFormatDocument({
          url: finalUrl,
          domain: job.domain,
          contentType,
          bodyBuffer,
        });

        db.prepare(`
          INSERT INTO url_cache (url, etag, last_modified, content_hash, fetched_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(url) DO UPDATE SET
            etag = excluded.etag,
            last_modified = excluded.last_modified,
            fetched_at = excluded.fetched_at
        `).run(
          finalUrl,
          res.headers.get('etag'),
          res.headers.get('last-modified'),
          String(bodyBuffer.length),
          new Date().toISOString()
        );

        crawledPages.push(parsedPage);
        recordCrawlPage({
          job_id: jobId,
          url: finalUrl,
          parent_url: current.parentUrl,
          depth: current.depth,
          document_type: parsedPage.documentType,
          status: 'crawled',
          http_status: res.status,
          title: parsedPage.title,
        });
        updateJobProgress(
          jobId,
          `Depth ${current.depth}/${maxDepth} · Crawled ${crawledPages.length}/${maxPages} (${parsedPage.documentType.toUpperCase()})`,
          crawledPages.length
        );

        // Expand BFS frontier for HTML documents within maxDepth
        if (parsedPage.documentType === 'html' && current.depth < maxDepth && crawledPages.length < maxPages) {
          const remainingBudget = maxPages - crawledPages.length;
          const discovered = discoverSameFamilyLinks(
            bodyBuffer.toString('utf-8'),
            finalUrl,
            Math.min(remainingBudget * 2, 16)
          );
          for (const childUrl of discovered) {
            const cleanChild = childUrl.replace(/#.*$/, '');
            if (!visited.has(cleanChild)) {
              frontier.push({ url: cleanChild, parentUrl: finalUrl, depth: current.depth + 1 });
            }
          }
        }
      } catch (fetchErr) {
        const msg = fetchErr instanceof Error ? fetchErr.message : 'Fetch error';
        recordCrawlPage({
          job_id: jobId,
          url: current.url,
          parent_url: current.parentUrl,
          depth: current.depth,
          document_type: detectDocumentType(current.url, null),
          status: 'failed',
          http_status: null,
          title: null,
          error_message: msg,
        });
        if (current.depth === 0) {
          throw fetchErr;
        }
      }
    }

    if (crawledPages.length === 0) {
      throw new Error('No crawlable technical documents were retrieved from the target URL.');
    }

    // 4. Run Hybrid Master Prompt All-Category Extraction with Field-Level Provenance
    const activePrompt =
      typeof rawRow.master_prompt_snapshot === 'string' && rawRow.master_prompt_snapshot.trim()
        ? rawRow.master_prompt_snapshot
        : getMasterPrompt();

    updateJobProgress(
      jobId,
      job.extract_mode === 'all_categories'
        ? `Master Prompt extracting all 7 categories (${crawledPages.length} document${crawledPages.length > 1 ? 's' : ''})...`
        : `Extracting ${job.target_record_type}...`,
      crawledPages.length
    );

    const extraction = await extractRecordsWithMasterPrompt({
      pages: crawledPages,
      rootUrl: job.url,
      domain: job.domain,
      sourceTier: job.source_tier,
      extractMode: job.extract_mode,
      targetRecordType: job.target_record_type,
      masterPrompt: activePrompt,
    });

    // 5. Strict Draft 2020-12 Validation + Placeholder Guard + Quarantine Routing + Auto CSV Sync
    updateJobProgress(
      jobId,
      `Validating ${extraction.records.length} record(s) against Draft 2020-12 & Zero-Fabrication Guard...`,
      crawledPages.length
    );

    const savedRecords: AutomotiveRecord[] = [];
    const createdIds: string[] = [];
    const allErrors: string[] = [];
    let duplicatesSkipped = 0;
    let conflictsFlagged = 0;
    let quarantinedCount = 0;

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

    for (const candidate of extraction.records) {
      const validation = validateAutomotiveRecord(candidate);
      candidate.data_quality.completeness = validation.completeness;
      candidate.data_quality.validation_errors = validation.errors;
      candidate.technical_specifications.normalized_units = validation.normalized_units;

      if (validation.conflicts.length > 0) {
        candidate.data_quality.verification_status = 'conflict_flagged';
        for (const c of validation.conflicts) {
          insertConflict.run(c);
          conflictsFlagged++;
        }
      }

      if (!validation.valid) {
        const hasPlaceholders = (validation.placeholder_violations?.length ?? 0) > 0;
        quarantineCandidateRecord({
          jobId,
          sourceUrl: candidate.source.source_url ?? job.url,
          recordType: candidate.record_type,
          rejectionReason: hasPlaceholders ? 'placeholder_detected' : 'schema_invalid',
          errors: validation.errors,
          offendingFields: [
            ...validation.error_details.map((e) => e.path),
            ...(validation.placeholder_violations ?? []).map((p) => p.field_path),
          ],
          payload: candidate,
        });
        quarantinedCount++;
        allErrors.push(`${candidate.record_type}: ${validation.errors[0] ?? 'Quarantined'}`);
        continue;
      }

      if (validation.duplicate_of) {
        duplicatesSkipped++;
        createdIds.push(validation.duplicate_of);
        continue;
      }

      upsertRecord(candidate);
      savedRecords.push(candidate);
      createdIds.push(candidate.record_id);
    }

    // Automatically rebuild organized Brand/Manufacturer/Model/Year CSV folders when new records are ingested
    if (savedRecords.length > 0) {
      rebuildCsvDatabaseFromSqlite();
    }

    // Update page extraction counters on root crawl page
    db.prepare(
      `UPDATE crawl_pages SET records_extracted = ?, quarantined_count = ? WHERE job_id = ? AND depth = 0`
    ).run(savedRecords.length, quarantinedCount, jobId);

    const summaryParts: string[] = [
      `${savedRecords.length} record(s) saved across ${crawledPages.length} page(s)`,
    ];
    if (quarantinedCount > 0) summaryParts.push(`${quarantinedCount} quarantined`);
    if (duplicatesSkipped > 0) summaryParts.push(`${duplicatesSkipped} duplicate(s) skipped`);
    if (conflictsFlagged > 0) summaryParts.push(`${conflictsFlagged} OEM conflict(s) flagged`);

    const noticeMsg = [
      extraction.notice ?? null,
      allErrors.length > 0 ? `Quarantined: ${allErrors.slice(0, 2).join('; ')}` : null,
    ]
      .filter(Boolean)
      .join(' | ');

    db.prepare(`
      UPDATE scrape_jobs
      SET status = 'completed', http_status = ?, etag = ?, last_modified = ?,
          robots_allowed = 1, crawl_delay_sec = ?, pages_crawled = ?, quarantined_count = ?,
          extraction_engine = ?, progress_stage = ?,
          created_record_id = ?, created_record_ids_json = ?,
          error_message = ?, updated_at = ?
      WHERE job_id = ?
    `).run(
      rootHttpStatus ?? 200,
      rootEtag,
      rootLastModified,
      rootRobots.crawl_delay_sec ?? rootRegistryEntry.crawl_delay_sec,
      crawledPages.length,
      quarantinedCount,
      extraction.engine,
      summaryParts.join(' · '),
      createdIds[0] ?? null,
      JSON.stringify(Array.from(new Set(createdIds))),
      noticeMsg || null,
      new Date().toISOString(),
      jobId
    );

    return {
      job: getJobById(jobId)!,
      record: savedRecords[0] ?? null,
      records: savedRecords,
      validation_errors: allErrors,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected scraping failure';
    db.prepare(`
      UPDATE scrape_jobs
      SET status = 'failed', retry_count = retry_count + 1,
          progress_stage = 'Failed — eligible for retry', error_message = ?, updated_at = ?
      WHERE job_id = ?
    `).run(message, new Date().toISOString(), jobId);

    return {
      job: getJobById(jobId)!,
      record: null,
      records: [],
      validation_errors: [],
    };
  } finally {
    if (activeJobId === jobId) {
      activeJobId = null;
    }
  }
}

/**
 * Single-flight continuous sequential background queue worker.
 * Automatically processes queued websites one after another while the user continues adding more URLs.
 */
export function triggerQueueWorker(): void {
  if (workerLoopActive) return;
  if (getOfflineMode() || getWorkerPaused()) return;

  workerLoopActive = true;
  void (async () => {
    try {
      while (!getOfflineMode() && !getWorkerPaused()) {
        const nextRow = db
          .prepare(`SELECT job_id FROM scrape_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`)
          .get() as { job_id: string } | undefined;

        if (!nextRow) break;

        try {
          await executeScrapeJob(nextRow.job_id);
        } catch (err) {
          console.error(`Sequential queue worker error on job ${nextRow.job_id}:`, err);
        }

        // Brief yield between consecutive websites to stay responsive
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      workerLoopActive = false;
      activeJobId = null;
    }
  })();
}

export function pauseQueueWorker(): QueueWorkerStatus {
  setWorkerPaused(true);
  return getQueueWorkerStatus();
}

export function resumeQueueWorker(): QueueWorkerStatus {
  setWorkerPaused(false);
  triggerQueueWorker();
  return getQueueWorkerStatus();
}

export function getQueueWorkerStatus(): QueueWorkerStatus {
  const activeJob = activeJobId ? getJobById(activeJobId) : null;
  const queuedCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM scrape_jobs WHERE status = 'queued'`).get() as { cnt: number }
  ).cnt;
  const completedCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM scrape_jobs WHERE status = 'completed'`).get() as { cnt: number }
  ).cnt;

  return {
    running: workerLoopActive || Boolean(activeJob),
    paused: getWorkerPaused(),
    offline_mode: getOfflineMode(),
    active_job_id: activeJob?.job_id ?? null,
    active_url: activeJob?.url ?? null,
    active_stage: activeJob?.progress_stage ?? null,
    queued_count: queuedCount,
    completed_count: completedCount,
  };
}
