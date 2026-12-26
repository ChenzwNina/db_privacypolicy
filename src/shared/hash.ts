/**
 * Computes a lowercase hex SHA-256 digest for any UTF-8 string using Web Crypto API.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  return sha256HexBytes(bytes);
}

/**
 * Computes a lowercase hex SHA-256 digest for raw binary bytes (e.g., PDF proofs).
 */
export async function sha256HexBytes(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer as ArrayBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Extracts a normalized root-like hostname (stripping leading "www.") for grouping broker audits.
 */
export function normalizeDomain(urlOrHost: string): string {
  try {
    const withScheme = /^https?:\/\//i.test(urlOrHost.trim())
      ? urlOrHost.trim()
      : `https://${urlOrHost.trim()}`;
    const parsed = new URL(withScheme);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return urlOrHost
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0];
  }
}

/**
 * Normalizes a URL string, ensuring an https:// scheme if missing and stripping trailing hash fragments.
 */
export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return withScheme;
  }
}

/**
 * Creates a filesystem-safe slug for exported proof filenames.
 */
export function slugify(input: string, maxLength = 48): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (cleaned || 'page').slice(0, maxLength);
}

/**
 * Generates a compact unique identifier with a readable prefix.
 */
export function generateId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Formats local timezone offset as "+HH:MM" or "-HH:MM".
 */
export function getLocalTimezoneOffsetString(date = new Date()): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, '0');
  const mins = String(abs % 60).padStart(2, '0');
  return `${sign}${hours}:${mins}`;
}
