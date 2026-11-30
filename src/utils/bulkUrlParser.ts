export type BulkDelimiterMode = 'auto' | 'comma' | 'semicolon' | 'newline';

export interface CsvColumnSummary {
  index: number;
  header: string;
  urlCount: number;
}

export interface DuplicateUrlEntry {
  url: string;
  reason: 'Duplicate in pasted batch' | 'Already in scrape queue';
}

export interface InvalidUrlEntry {
  raw: string;
  reason: string;
}

export interface ParsedBulkUrlsResult {
  validUrls: string[];
  duplicates: DuplicateUrlEntry[];
  invalidEntries: InvalidUrlEntry[];
  detectedColumns: CsvColumnSummary[];
  isMultiColumnCsv: boolean;
  totalTokensScanned: number;
}

const HEADER_KEYWORDS = new Set([
  'url',
  'urls',
  'link',
  'links',
  'website',
  'websites',
  'source',
  'source_url',
  'target',
  'target_url',
  'href',
  'address',
  'brand',
  'model',
  'year',
  'notes',
  'category',
  'title',
  'description',
]);

/**
 * RFC 4180 quote-aware line splitter for a specific single-character delimiter.
 */
function parseCsvRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Cleans surrounding quotes, angle brackets, invisible BOM, and trailing punctuation
 * commonly introduced when copying CSV lists or spreadsheet cells.
 */
export function sanitizeCandidateUrl(rawToken: string): {
  cleaned: string;
  url: string | null;
  reason: string | null;
} {
  let token = rawToken
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^["'`(<[\s]+/, '')
    .replace(/["'`)>\].,;:\s]+$/, '')
    .trim();

  if (!token) {
    return { cleaned: '', url: null, reason: 'Empty token' };
  }

  // If someone pasted "Label: https://..." or markdown "[Title](https://...)", extract the embedded http(s) URL
  const embeddedMatch = token.match(/https?:\/\/[^\s"'<>|;,]+/i);
  if (embeddedMatch) {
    token = embeddedMatch[0].replace(/[.,;:)>\]]+$/, '');
  } else if (/^www\.[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(token)) {
    token = `https://${token}`;
  }

  // Skip obvious CSV header names without scaring the user
  if (HEADER_KEYWORDS.has(token.toLowerCase())) {
    return { cleaned: token, url: null, reason: 'CSV column header skipped' };
  }

  if (!/^https?:\/\//i.test(token)) {
    if (/^[a-z]+:\/\//i.test(token)) {
      return {
        cleaned: token,
        url: null,
        reason: 'Unsupported protocol (only http:// and https:// are allowed)',
      };
    }
    return {
      cleaned: token,
      url: null,
      reason: 'Missing http:// or https:// protocol',
    };
  }

  try {
    const parsed = new URL(token);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        cleaned: token,
        url: null,
        reason: 'Only http:// and https:// links are allowed',
      };
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return {
        cleaned: token,
        url: null,
        reason: 'Invalid or incomplete domain host',
      };
    }
    return { cleaned: parsed.toString(), url: parsed.toString(), reason: null };
  } catch {
    return {
      cleaned: token,
      url: null,
      reason: 'Malformed URL syntax',
    };
  }
}

function detectDelimiterForAuto(text: string): string | null {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);
  if (sampleLines.length === 0) return null;

  const counts = {
    ',': 0,
    ';': 0,
    '\t': 0,
    '|': 0,
  };
  for (const line of sampleLines) {
    // Only count delimiters outside quotes
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch in counts) {
        counts[ch as keyof typeof counts] += 1;
      }
    }
  }

  const best = (Object.entries(counts) as Array<[keyof typeof counts, number]>).sort(
    (a, b) => b[1] - a[1]
  )[0];
  return best && best[1] > 0 ? best[0] : null;
}

/**
 * Parses bulk URLs from pasted CSV/comma/semicolon/tab/newline text or uploaded .csv files.
 * Separates clean valid URLs, duplicates, and invalid entries so valid links never get blocked.
 */
export function parseBulkUrlsInput(
  rawText: string,
  options?: {
    delimiterMode?: BulkDelimiterMode;
    selectedColumnIndex?: number | 'all';
    existingQueueUrls?: Set<string>;
  }
): ParsedBulkUrlsResult {
  const delimiterMode = options?.delimiterMode ?? 'auto';
  const selectedColumn = options?.selectedColumnIndex ?? 'all';
  const existingQueueUrls = options?.existingQueueUrls ?? new Set<string>();

  const normalizedInput = rawText.replace(/^\uFEFF/, '').trim();
  if (!normalizedInput) {
    return {
      validUrls: [],
      duplicates: [],
      invalidEntries: [],
      detectedColumns: [],
      isMultiColumnCsv: false,
      totalTokensScanned: 0,
    };
  }

  const rawLines = normalizedInput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Determine active CSV delimiter
  let activeDelimiter: string | null = null;
  if (delimiterMode === 'comma') activeDelimiter = ',';
  else if (delimiterMode === 'semicolon') activeDelimiter = ';';
  else if (delimiterMode === 'newline') activeDelimiter = null;
  else activeDelimiter = detectDelimiterForAuto(normalizedInput);

  // Build tabular matrix preserving exact column alignment when a CSV delimiter is active
  const rows: string[][] = rawLines.map((line) => {
    if (!activeDelimiter) {
      return [line];
    }
    return parseCsvRow(line, activeDelimiter);
  });

  // Helper to split a single cell if it contains multiple links separated by ; , | or whitespace
  const expandCellTokens = (cell: string): string[] => {
    const trimmed = cell.trim();
    if (!trimmed) return [];
    const urlLikeMatches = trimmed.match(/(?:https?:\/\/|www\.)/gi) ?? [];
    if (urlLikeMatches.length > 1) {
      return trimmed.split(/[;,\s|]+/).filter(Boolean);
    }
    return [trimmed];
  };

  // Detect whether this looks like a structured multi-column CSV (with headers + metadata columns)
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const firstRow = rows[0] ?? [];
  const firstRowLooksLikeHeader =
    rows.length >= 2 &&
    maxCols >= 2 &&
    firstRow.every((cell) => !/^https?:\/\//i.test(cell.trim()) && !/^www\./i.test(cell.trim())) &&
    firstRow.some((cell) => HEADER_KEYWORDS.has(cell.trim().toLowerCase()) || cell.trim().length > 0);

  const dataRows = firstRowLooksLikeHeader ? rows.slice(1) : rows;
  const detectedColumns: CsvColumnSummary[] = [];

  if (maxCols >= 2 && rows.length >= 2 && firstRowLooksLikeHeader) {
    for (let colIdx = 0; colIdx < maxCols; colIdx++) {
      let urlCount = 0;
      for (const r of dataRows) {
        const cell = r[colIdx] ?? '';
        for (const subToken of expandCellTokens(cell)) {
          if (sanitizeCandidateUrl(subToken).url) {
            urlCount += 1;
          }
        }
      }
      detectedColumns.push({
        index: colIdx,
        header: firstRow[colIdx]?.trim() || `Column ${colIdx + 1}`,
        urlCount,
      });
    }
  }

  const isMultiColumnCsv = detectedColumns.length >= 2 && detectedColumns.some((c) => c.urlCount > 0);

  // Extract candidate tokens respecting column selection (if multi-column CSV)
  const candidateTokens: string[] = [];
  if (isMultiColumnCsv) {
    const targetIndices =
      selectedColumn === 'all'
        ? detectedColumns.filter((c) => c.urlCount > 0).map((c) => c.index)
        : [selectedColumn];

    for (const r of dataRows) {
      for (const idx of targetIndices) {
        const cell = (r[idx] ?? '').trim();
        if (cell) candidateTokens.push(...expandCellTokens(cell));
      }
    }
  } else {
    for (const r of rows) {
      for (const cell of r) {
        const trimmed = cell.trim();
        if (trimmed) candidateTokens.push(...expandCellTokens(trimmed));
      }
    }
  }

  const validUrls: string[] = [];
  const seenBatch = new Set<string>();
  const duplicates: DuplicateUrlEntry[] = [];
  const invalidEntries: InvalidUrlEntry[] = [];

  for (const token of candidateTokens) {
    const res = sanitizeCandidateUrl(token);
    if (!res.url) {
      if (res.cleaned && res.reason !== 'CSV column header skipped') {
        invalidEntries.push({
          raw: res.cleaned.slice(0, 140),
          reason: res.reason ?? 'Invalid URL',
        });
      }
      continue;
    }

    const dedupeKey = res.url.toLowerCase();
    if (seenBatch.has(dedupeKey)) {
      duplicates.push({ url: res.url, reason: 'Duplicate in pasted batch' });
      continue;
    }
    if (existingQueueUrls.has(dedupeKey)) {
      duplicates.push({ url: res.url, reason: 'Already in scrape queue' });
      seenBatch.add(dedupeKey);
      continue;
    }

    seenBatch.add(dedupeKey);
    validUrls.push(res.url);
  }

  return {
    validUrls,
    duplicates,
    invalidEntries,
    detectedColumns,
    isMultiColumnCsv,
    totalTokensScanned: candidateTokens.length,
  };
}
