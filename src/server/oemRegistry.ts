import type { OemRegistryEntry, SourceTier } from '../types/automotive';
import { db } from './database';

interface RawOemRegistryRow {
  domain: string;
  label: string;
  manufacturer_family: string;
  source_tier: SourceTier;
  allowed_path_prefixes_json: string;
  requests_per_second: number;
  crawl_delay_sec: number | null;
  enabled: number;
  notes: string;
  updated_by: string | null;
  updated_at: string;
}

const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeDomain(raw: string): string {
  let candidate = raw.trim().toLowerCase();
  if (/^https?:\/\//i.test(candidate)) {
    candidate = new URL(candidate).hostname.toLowerCase();
  }
  candidate = candidate.replace(/^www\./, '').replace(/\/.*$/, '');
  if (!DOMAIN_PATTERN.test(candidate)) {
    throw new Error(`Invalid OEM domain "${raw}". Provide a valid public hostname such as "techinfo.toyota.com".`);
  }
  return candidate;
}

function mapRow(row: RawOemRegistryRow): OemRegistryEntry {
  let prefixes: string[] = ['/'];
  try {
    const parsed = JSON.parse(row.allowed_path_prefixes_json);
    if (Array.isArray(parsed)) {
      prefixes = parsed.filter((p): p is string => typeof p === 'string' && p.startsWith('/'));
    }
  } catch {
    prefixes = ['/'];
  }
  if (prefixes.length === 0) prefixes = ['/'];

  return {
    domain: row.domain,
    label: row.label,
    manufacturer_family: row.manufacturer_family,
    source_tier: row.source_tier,
    allowed_path_prefixes: prefixes,
    requests_per_second: row.requests_per_second,
    crawl_delay_sec: row.crawl_delay_sec,
    enabled: Boolean(row.enabled),
    notes: row.notes,
    updated_by: row.updated_by,
    updated_at: row.updated_at,
  };
}

export function listOemRegistryEntries(): OemRegistryEntry[] {
  const rows = db
    .prepare('SELECT * FROM oem_registry ORDER BY enabled DESC, domain ASC')
    .all() as RawOemRegistryRow[];
  return rows.map(mapRow);
}

export function getOemRegistryEntry(domain: string): OemRegistryEntry | null {
  const clean = domain.trim().toLowerCase().replace(/^www\./, '');
  const row = db
    .prepare('SELECT * FROM oem_registry WHERE domain = ?')
    .get(clean) as RawOemRegistryRow | undefined;
  return row ? mapRow(row) : null;
}

export function upsertOemRegistryEntry(
  input: {
    domain: string;
    label: string;
    manufacturer_family: string;
    source_tier?: SourceTier;
    allowed_path_prefixes?: string[];
    requests_per_second?: number;
    crawl_delay_sec?: number | null;
    enabled?: boolean;
    notes?: string;
  },
  actorEmail: string
): OemRegistryEntry {
  const domain = normalizeDomain(input.domain);
  const label = input.label.trim().slice(0, 140);
  const family = input.manufacturer_family.trim().slice(0, 120);
  if (!label) throw new Error('OEM Registry label is required.');
  if (!family) throw new Error('Manufacturer family is required.');

  const allowedTiers: SourceTier[] = [
    'oem_verified',
    'aftermarket_reference',
    'generic_guidance',
    'ai_interpretation',
  ];
  const sourceTier: SourceTier =
    input.source_tier && allowedTiers.includes(input.source_tier) ? input.source_tier : 'oem_verified';

  const rps = Number(input.requests_per_second ?? 0.5);
  if (Number.isNaN(rps) || rps < 0.05 || rps > 5) {
    throw new Error('requests_per_second must be between 0.05 and 5.0.');
  }

  const crawlDelay =
    input.crawl_delay_sec === null || input.crawl_delay_sec === undefined
      ? null
      : Number(input.crawl_delay_sec);
  if (crawlDelay !== null && (Number.isNaN(crawlDelay) || crawlDelay < 0 || crawlDelay > 60)) {
    throw new Error('crawl_delay_sec must be between 0 and 60 seconds.');
  }

  const prefixes = (input.allowed_path_prefixes ?? ['/'])
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => (p.startsWith('/') ? p : `/${p}`))
    .slice(0, 20);
  const safePrefixes = prefixes.length > 0 ? prefixes : ['/'];
  const enabledInt = input.enabled === false ? 0 : 1;
  const notes = (input.notes ?? '').trim().slice(0, 400);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO oem_registry (
      domain, label, manufacturer_family, source_tier, allowed_path_prefixes_json,
      requests_per_second, crawl_delay_sec, enabled, notes, updated_by, updated_at
    ) VALUES (
      @domain, @label, @manufacturer_family, @source_tier, @allowed_path_prefixes_json,
      @requests_per_second, @crawl_delay_sec, @enabled, @notes, @updated_by, @updated_at
    )
    ON CONFLICT(domain) DO UPDATE SET
      label = excluded.label,
      manufacturer_family = excluded.manufacturer_family,
      source_tier = excluded.source_tier,
      allowed_path_prefixes_json = excluded.allowed_path_prefixes_json,
      requests_per_second = excluded.requests_per_second,
      crawl_delay_sec = excluded.crawl_delay_sec,
      enabled = excluded.enabled,
      notes = excluded.notes,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run({
    domain,
    label,
    manufacturer_family: family,
    source_tier: sourceTier,
    allowed_path_prefixes_json: JSON.stringify(safePrefixes),
    requests_per_second: rps,
    crawl_delay_sec: crawlDelay,
    enabled: enabledInt,
    notes,
    updated_by: actorEmail,
    updated_at: now,
  });

  // Synchronize rate limit into domain_policies table for seamless crawler scheduling
  db.prepare(`
    INSERT INTO domain_policies (
      domain, name, source_tier, requests_per_second, crawl_delay_sec,
      robots_status, last_robots_check, license_note, enabled
    ) VALUES (?, ?, ?, ?, ?, 'unchecked', NULL, ?, ?)
    ON CONFLICT(domain) DO UPDATE SET
      name = excluded.name,
      source_tier = excluded.source_tier,
      requests_per_second = excluded.requests_per_second,
      crawl_delay_sec = COALESCE(excluded.crawl_delay_sec, domain_policies.crawl_delay_sec),
      enabled = excluded.enabled
  `).run(domain, label, sourceTier, rps, crawlDelay, notes || 'Authorized OEM Registry entry', enabledInt);

  return getOemRegistryEntry(domain)!;
}

export function deleteOemRegistryEntry(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/^www\./, '');
  const info = db.prepare('DELETE FROM oem_registry WHERE domain = ?').run(clean);
  return info.changes > 0;
}

/**
 * Matches a parsed URL against the Strict OEM Registry allowlist (exact domain or subdomain + enabled + path prefix).
 */
export function matchOemRegistryForUrl(rawUrl: string): {
  authorized: boolean;
  entry: OemRegistryEntry | null;
  reason: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      authorized: false,
      entry: null,
      reason: 'Invalid URL format. Provide a full http:// or https:// URL.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      authorized: false,
      entry: null,
      reason: `Unsupported protocol "${parsed.protocol}". Only http: and https: are allowed.`,
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const entries = listOemRegistryEntries();

  // Prefer longest matching suffix (most specific OEM domain match)
  const matching = entries
    .filter((entry) => host === entry.domain || host.endsWith(`.${entry.domain}`))
    .sort((a, b) => b.domain.length - a.domain.length);

  if (matching.length === 0) {
    return {
      authorized: false,
      entry: null,
      reason: `Blocked by Strict OEM Registry: "${host}" is not an authorized OEM or public automotive domain. An Admin must add it in the OEM Registry.`,
    };
  }

  const best = matching[0];
  if (!best.enabled) {
    return {
      authorized: false,
      entry: best,
      reason: `Blocked by Strict OEM Registry: "${best.domain}" is currently disabled by an Admin.`,
    };
  }

  const pathname = parsed.pathname || '/';
  const prefixAllowed =
    best.allowed_path_prefixes.length === 0 ||
    best.allowed_path_prefixes.some((prefix) => prefix === '/' || pathname.startsWith(prefix));

  if (!prefixAllowed) {
    return {
      authorized: false,
      entry: best,
      reason: `Blocked by Strict OEM Registry path rule: "${pathname}" is outside allowed prefixes (${best.allowed_path_prefixes.join(', ')}) for "${best.domain}".`,
    };
  }

  return {
    authorized: true,
    entry: best,
    reason: `Authorized via OEM Registry (${best.label} · ${best.manufacturer_family}).`,
  };
}
