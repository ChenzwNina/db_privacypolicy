import { generateId, normalizeDomain, normalizeUrl } from './hash';
import type { QueueItem } from './types';

/**
 * Parses RFC-4180 CSV content into a 2D array of string cells (handling BOM, quotes, and embedded newlines).
 */
export function parseCsvRows(rawCsv: string): string[][] {
  const text = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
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

function findColumnIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_'),
  );
  for (const cand of candidates) {
    const idx = normalized.indexOf(cand);
    if (idx >= 0) return idx;
  }
  for (const cand of candidates) {
    const idx = normalized.findIndex((h) => h.includes(cand));
    if (idx >= 0) return idx;
  }
  return -1;
}

export interface BrokerCsvParseOptions {
  onlyPreciseLocation?: boolean;
}

export interface BrokerCsvParseResult {
  items: QueueItem[];
  skippedRows: number;
  warnings: string[];
  hasPreciseLocationColumn: boolean;
  totalBrokersBeforeFilter: number;
  preciseLocationCount: number;
}

/**
 * Extracts and cleans one or more URLs from a single CSV cell (handling ";", ",", "|", newlines,
 * whitespace, percent-encoded "%20", and common typos like "https//" or "http//").
 */
export function extractUrlsFromCell(rawCell: string): string[] {
  if (!rawCell || !rawCell.trim()) return [];
  let decoded = rawCell;
  try {
    if (/%20|%3B/i.test(decoded)) {
      decoded = decodeURIComponent(decoded);
    }
  } catch {
    // Keep raw string if malformed percent-encoding
  }

  const tokens = decoded
    .split(/[;\r\n|,]+|\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const results: string[] = [];
  const seen = new Set<string>();

  for (const rawToken of tokens) {
    // Fix common typos such as "https//example.com" or "http//example.com"
    let cleaned = rawToken
      .replace(/^https\/\//i, 'https://')
      .replace(/^http\/\//i, 'http://')
      .replace(/^[("'<\[]+|[)"'>\],;.]+$/g, '')
      .trim();

    if (!cleaned) continue;

    // Skip stray words like "and" or "or" that sometimes appear between URLs in registry cells
    if (!cleaned.includes('.')) continue;

    const normalized = normalizeUrl(cleaned);
    try {
      const parsed = new URL(normalized);
      if (!parsed.hostname || !parsed.hostname.includes('.') || /[\s;,]/.test(parsed.hostname)) {
        continue;
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        results.push(normalized);
      }
    } catch {
      continue;
    }
  }

  return results;
}

/**
 * Checks whether a stored URL appears to be a mangled multi-URL cell (e.g., containing ";" or "%20").
 */
export function isMultiUrlString(url?: string): boolean {
  if (!url) return false;
  return /[;,\s]|%20|%3B/i.test(url);
}

function parseBooleanCell(raw?: string): boolean | undefined {
  if (!raw) return undefined;
  const val = raw.trim().toLowerCase();
  if (val === 'yes' || val === 'true' || val === '1' || val === 'y') return true;
  if (val === 'no' || val === 'false' || val === '0' || val === 'n') return false;
  return undefined;
}

/**
 * Parses a researcher-provided CSV of data brokers into QueueItem objects.
 * Supports flexible column names (including official California CPPA Data Broker Registry headers),
 * optional precise geolocation filtering, and expands cells containing multiple URLs (separated by
 * ";", whitespace, commas, or newlines) so every listed domain/URL gets its own queue entry.
 */
export function parseBrokerSeedCsv(
  rawCsv: string,
  options: BrokerCsvParseOptions = {},
): BrokerCsvParseResult {
  const rows = parseCsvRows(rawCsv);
  const warnings: string[] = [];
  if (rows.length < 2) {
    return {
      items: [],
      skippedRows: 0,
      warnings: ['CSV must include a header row and at least one broker row.'],
      hasPreciseLocationColumn: false,
      totalBrokersBeforeFilter: 0,
      preciseLocationCount: 0,
    };
  }

  const headers = rows[0];
  const nameIdx = findColumnIndex(headers, [
    'broker_name',
    'data_broker_name',
    'business_name',
    'company_name',
    'company',
    'name',
    'broker',
  ]);
  const dbaIdx = findColumnIndex(headers, ['dba', 'doing_business_as']);
  const urlIdx = findColumnIndex(headers, [
    'url',
    'primary_website',
    'website',
    'website_url',
    'homepage',
    'homepage_url',
    'domain',
    'site',
  ]);
  const privacyIdx = findColumnIndex(headers, [
    'privacy_url',
    'privacy_policy_url',
    'privacy_policy',
    'privacy',
  ]);
  const tosIdx = findColumnIndex(headers, [
    'tos_url',
    'terms_url',
    'terms_of_service_url',
    'terms',
  ]);
  const dsarIdx = findColumnIndex(headers, [
    'dsar_url',
    'opt_out_url',
    'optout_url',
    'deletion_url',
    'do_not_sell_url',
  ]);
  const preciseLocationIdx = findColumnIndex(headers, [
    'collects_precise_geolocation',
    'collects_precise_location',
    'precise_geolocation',
    'precise_location',
    'geolocation',
  ]);

  const hasPreciseLocationColumn = preciseLocationIdx >= 0;

  if (urlIdx < 0) {
    return {
      items: [],
      skippedRows: rows.length - 1,
      warnings: [
        'Could not find a URL column. Expected a header such as "url", "website", or "domain".',
      ],
      hasPreciseLocationColumn,
      totalBrokersBeforeFilter: 0,
      preciseLocationCount: 0,
    };
  }

  if (nameIdx < 0) {
    warnings.push('No broker name column found; domain names will be used as broker names.');
  }

  const now = new Date().toISOString();
  const seenDomains = new Set<string>();
  const allValidItems: QueueItem[] = [];
  let skippedRows = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rawUrlCell = (r[urlIdx] || '').trim();
    const extractedEntryUrls = extractUrlsFromCell(rawUrlCell);
    if (extractedEntryUrls.length === 0) {
      skippedRows++;
      if (rawUrlCell) {
        warnings.push(`Row ${i + 1}: invalid URL "${rawUrlCell}" skipped.`);
      }
      continue;
    }

    const privacyUrls = privacyIdx >= 0 ? extractUrlsFromCell(r[privacyIdx] || '') : [];
    const tosUrls = tosIdx >= 0 ? extractUrlsFromCell(r[tosIdx] || '') : [];
    const dsarUrls = dsarIdx >= 0 ? extractUrlsFromCell(r[dsarIdx] || '') : [];
    const collectsPreciseLocation = hasPreciseLocationColumn
      ? parseBooleanCell(r[preciseLocationIdx])
      : undefined;
    const dba = dbaIdx >= 0 ? (r[dbaIdx] || '').trim() || undefined : undefined;

    for (const entryUrl of extractedEntryUrls) {
      const primaryDomain = normalizeDomain(entryUrl);
      if (!primaryDomain || !primaryDomain.includes('.')) {
        skippedRows++;
        continue;
      }

      if (seenDomains.has(primaryDomain)) {
        skippedRows++;
        continue;
      }
      seenDomains.add(primaryDomain);

      const brokerName = (nameIdx >= 0 ? (r[nameIdx] || '').trim() : '') || primaryDomain;

      allValidItems.push({
        id: generateId('queue'),
        brokerName,
        dba,
        entryUrl,
        primaryDomain,
        collectsPreciseLocation,
        privacyUrl: privacyUrls[0],
        tosUrl: tosUrls[0],
        dsarUrl: dsarUrls[0],
        privacyUrls: privacyUrls.length > 0 ? privacyUrls : undefined,
        tosUrls: tosUrls.length > 0 ? tosUrls : undefined,
        dsarUrls: dsarUrls.length > 0 ? dsarUrls : undefined,
        status: 'queued',
        addedAtUtc: now,
        updatedAtUtc: now,
      });
    }
  }

  const preciseLocationCount = allValidItems.filter((i) => i.collectsPreciseLocation === true).length;
  const items =
    options.onlyPreciseLocation && hasPreciseLocationColumn
      ? allValidItems.filter((i) => i.collectsPreciseLocation === true)
      : allValidItems;

  return {
    items,
    skippedRows,
    warnings,
    hasPreciseLocationColumn,
    totalBrokersBeforeFilter: allValidItems.length,
    preciseLocationCount,
  };
}

/**
 * Serializes a 2D array of values into an RFC-4180 compliant CSV string.
 */
export function serializeCsv(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
