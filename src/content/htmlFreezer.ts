import { getLocalTimezoneOffsetString, sha256Hex } from '../shared/hash';

export interface FreezeHtmlOptions {
  stripFormValues: boolean;
  includeProvenanceBanner?: boolean;
  maxSingleAssetBytes?: number;
  maxTotalAssetBytes?: number;
}

export interface FreezeHtmlResult {
  frozenHtml: string;
  sha256: string;
  byteLength: number;
  capturedAtUtc: string;
  localTimezoneOffset: string;
}

const DEFAULT_MAX_SINGLE_ASSET_BYTES = 1_500_000; // 1.5 MB per asset
const DEFAULT_MAX_TOTAL_ASSET_BYTES = 12_000_000; // 12 MB total embedded assets

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode blob as data URI.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

async function fetchAsDataUri(
  url: string,
  maxBytes: number,
  budget: { remaining: number },
): Promise<string | null> {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) {
    return url.startsWith('data:') ? url : null;
  }
  if (budget.remaining <= 0) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const response = await fetch(url, {
      credentials: 'include',
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) return null;

    const blob = await response.blob();
    if (blob.size === 0 || blob.size > maxBytes || blob.size > budget.remaining) {
      return null;
    }

    budget.remaining -= blob.size;
    return await blobToDataUri(blob);
  } catch {
    return null;
  }
}

/**
 * Rewrites relative url(...) references inside CSS text to absolute URLs and optionally inlines small assets.
 */
async function processCssText(
  cssText: string,
  baseUrl: string,
  maxSingleAssetBytes: number,
  budget: { remaining: number },
  inlineAssets: boolean,
): Promise<string> {
  const urlRegex = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  const matches = Array.from(cssText.matchAll(urlRegex));
  if (matches.length === 0) return cssText;

  const replacementCache = new Map<string, string>();

  for (const m of matches) {
    const rawTarget = (m[2] || '').trim();
    if (!rawTarget || rawTarget.startsWith('data:') || rawTarget.startsWith('#')) {
      continue;
    }
    if (replacementCache.has(rawTarget)) continue;

    let absUrl: string;
    try {
      absUrl = new URL(rawTarget, baseUrl).toString();
    } catch {
      continue;
    }

    if (inlineAssets && budget.remaining > 0) {
      const dataUri = await fetchAsDataUri(absUrl, Math.min(maxSingleAssetBytes, 500_000), budget);
      if (dataUri) {
        replacementCache.set(rawTarget, dataUri);
        continue;
      }
    }
    replacementCache.set(rawTarget, absUrl);
  }

  return cssText.replace(urlRegex, (fullMatch, _quote, rawTarget: string) => {
    const trimmed = (rawTarget || '').trim();
    const replaced = replacementCache.get(trimmed);
    if (!replaced) return fullMatch;
    return `url("${replaced}")`;
  });
}

/**
 * Collects all active stylesheets (CSSOM rules, adoptedStyleSheets, and fetched external CSS)
 * so dynamic CSS-in-JS and external stylesheets remain intact when opened completely offline.
 */
async function collectFrozenStyles(
  doc: Document,
  pageUrl: string,
  maxSingleAssetBytes: number,
  budget: { remaining: number },
): Promise<{ inlinedBlocks: string[]; inlinedHrefs: Set<string> }> {
  const inlinedBlocks: string[] = [];
  const inlinedHrefs = new Set<string>();

  const sheets = Array.from(doc.styleSheets || []);
  for (const sheet of sheets) {
    const href = sheet.href || '';
    const baseUrl = href || pageUrl;

    try {
      const rules = sheet.cssRules;
      if (rules && rules.length > 0) {
        const rawCss = Array.from(rules)
          .map((r) => r.cssText)
          .join('\n');
        const processed = await processCssText(
          rawCss,
          baseUrl,
          maxSingleAssetBytes,
          budget,
          true,
        );
        inlinedBlocks.push(processed);
        if (href) inlinedHrefs.add(href);
        continue;
      }
    } catch {
      // Cross-origin stylesheet throws SecurityError on cssRules access; fall back to fetch
    }

    if (href) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const res = await fetch(href, { credentials: 'include', signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
          const rawCss = await res.text();
          if (rawCss.trim()) {
            const processed = await processCssText(
              rawCss,
              href,
              maxSingleAssetBytes,
              budget,
              true,
            );
            inlinedBlocks.push(processed);
            inlinedHrefs.add(href);
          }
        }
      } catch {
        // Leave original link with rewritten absolute href if blocked by CORS
      }
    }
  }

  // Also capture adoptedStyleSheets (used by some modern web components & frameworks)
  const adopted = (doc as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets;
  if (Array.isArray(adopted)) {
    for (const sheet of adopted) {
      try {
        const rawCss = Array.from(sheet.cssRules)
          .map((r) => r.cssText)
          .join('\n');
        if (rawCss.trim()) {
          inlinedBlocks.push(rawCss);
        }
      } catch {
        // Ignore unreadable adopted sheet
      }
    }
  }

  return { inlinedBlocks, inlinedHrefs };
}

/**
 * Strips potentially sensitive user-typed form input values before archiving HTML.
 */
function stripSensitiveFormValues(root: Element): void {
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('input'));
  for (const input of inputs) {
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    if (['submit', 'button', 'reset', 'image'].includes(type)) continue;
    if (type === 'checkbox' || type === 'radio') {
      input.removeAttribute('checked');
    } else if (type !== 'hidden') {
      input.removeAttribute('value');
      input.setAttribute('data-audit-pii-stripped', 'true');
    }
  }

  const textareas = Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'));
  for (const ta of textareas) {
    ta.textContent = '';
    ta.setAttribute('data-audit-pii-stripped', 'true');
  }

  const options = Array.from(root.querySelectorAll<HTMLOptionElement>('select option[selected]'));
  for (const opt of options) {
    opt.removeAttribute('selected');
  }
}

/**
 * Removes executable scripts, inline event handlers, and javascript: links so the archived proof
 * is permanently frozen and safe to open offline in any browser.
 */
function neutralizeScriptsAndHandlers(root: Element): void {
  const removeSelectors = [
    'script',
    'link[rel="modulepreload"]',
    'link[rel="preload"][as="script"]',
    'meta[http-equiv="refresh" i]',
    'meta[http-equiv="content-security-policy" i]',
  ];
  for (const sel of removeSelectors) {
    root.querySelectorAll(sel).forEach((el) => el.remove());
  }

  const allElements = Array.from(root.querySelectorAll('*'));
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if ((name === 'href' || name === 'src' || name === 'action') && /^\s*javascript:/i.test(attr.value)) {
        el.setAttribute(attr.name, '#');
      }
    }
  }
}

/**
 * Freezes a live DOM Document into a self-contained, offline-viewable single-file HTML proof
 * with embedded styles, inlined images, stripped scripts, strict CSP lock, provenance metadata,
 * collapsible capture banner, and SHA-256 integrity hash.
 */
export async function freezeDocumentToSingleFileHtml(
  doc: Document,
  pageUrl: string,
  options: FreezeHtmlOptions,
): Promise<FreezeHtmlResult> {
  const now = new Date();
  const capturedAtUtc = now.toISOString();
  const localTimezoneOffset = getLocalTimezoneOffsetString(now);
  const maxSingleAssetBytes = options.maxSingleAssetBytes ?? DEFAULT_MAX_SINGLE_ASSET_BYTES;
  const budget = { remaining: options.maxTotalAssetBytes ?? DEFAULT_MAX_TOTAL_ASSET_BYTES };

  // Snapshot rendered canvas pixels before cloning (cloning clears canvas pixel buffers)
  const liveCanvases = Array.from(doc.querySelectorAll<HTMLCanvasElement>('canvas'));
  const canvasSnapshots = liveCanvases.map((c) => {
    try {
      return c.toDataURL('image/png');
    } catch {
      return null;
    }
  });

  // Collect computed stylesheets from the live document
  const { inlinedBlocks, inlinedHrefs } = await collectFrozenStyles(
    doc,
    pageUrl,
    maxSingleAssetBytes,
    budget,
  );

  // Clone entire documentElement so we never disturb the live page
  const clone = doc.documentElement.cloneNode(true) as HTMLElement;

  // Replace cloned canvases with static <img> snapshots
  const clonedCanvases = Array.from(clone.querySelectorAll('canvas'));
  clonedCanvases.forEach((clonedCanvas, idx) => {
    const dataUrl = canvasSnapshots[idx];
    if (dataUrl) {
      const img = doc.createElement('img');
      img.setAttribute('src', dataUrl);
      if (clonedCanvas.getAttribute('class')) img.setAttribute('class', clonedCanvas.getAttribute('class')!);
      if (clonedCanvas.getAttribute('style')) img.setAttribute('style', clonedCanvas.getAttribute('style')!);
      clonedCanvas.replaceWith(img);
    }
  });

  // Strip scripts and event handlers
  neutralizeScriptsAndHandlers(clone);

  // Strip potentially sensitive user-typed form values if enabled (default true)
  if (options.stripFormValues) {
    stripSensitiveFormValues(clone);
  }

  // Ensure <head> exists
  let head = clone.querySelector('head');
  if (!head) {
    head = doc.createElement('head');
    clone.prepend(head);
  }

  // Remove <link rel="stylesheet"> elements that were successfully inlined; rewrite others to absolute
  const styleLinks = Array.from(clone.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet" i]'));
  for (const link of styleLinks) {
    const rawHref = link.getAttribute('href') || '';
    let absHref = rawHref;
    try {
      absHref = new URL(rawHref, pageUrl).toString();
    } catch {
      // keep raw
    }
    if (inlinedHrefs.has(absHref)) {
      link.remove();
    } else if (absHref) {
      link.setAttribute('href', absHref);
    }
  }

  // Remove existing inline <style> tags if we already captured them via CSSOM to avoid duplicate styles
  if (inlinedBlocks.length > 0) {
    clone.querySelectorAll('style').forEach((s) => s.remove());
    const combinedStyle = doc.createElement('style');
    combinedStyle.setAttribute('data-dsar-audit-frozen-styles', 'true');
    combinedStyle.textContent = inlinedBlocks.join('\n\n/* --- next stylesheet --- */\n\n');
    head.appendChild(combinedStyle);
  }

  // Inline <img> sources as data URIs (best-effort within byte budget)
  const imgs = Array.from(clone.querySelectorAll<HTMLImageElement>('img'));
  const imgDataCache = new Map<string, string>();
  for (const img of imgs) {
    const rawSrc = img.getAttribute('src') || img.getAttribute('data-src') || '';
    if (!rawSrc || rawSrc.startsWith('data:')) continue;
    let absSrc: string;
    try {
      absSrc = new URL(rawSrc, pageUrl).toString();
    } catch {
      continue;
    }

    let dataUri = imgDataCache.get(absSrc) ?? null;
    if (!dataUri) {
      dataUri = await fetchAsDataUri(absSrc, maxSingleAssetBytes, budget);
      if (dataUri) imgDataCache.set(absSrc, dataUri);
    }

    if (dataUri) {
      img.setAttribute('src', dataUri);
      img.removeAttribute('srcset');
      img.removeAttribute('loading');
    } else {
      img.setAttribute('src', absSrc);
      img.removeAttribute('srcset');
    }
  }

  // Rewrite relative <a href> links to absolute URLs for reference inspection
  for (const a of Array.from(clone.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
    try {
      a.setAttribute('href', new URL(href, pageUrl).toString());
    } catch {
      // keep original
    }
  }

  // Inject strict offline CSP + charset + provenance metadata at the top of <head>
  const metaFragment = doc.createElement('div');
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 0;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 0;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

  metaFragment.innerHTML = [
    `<meta charset="UTF-8">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data:; frame-src 'none'; script-src 'none';">`,
    `<meta name="dsar-audit:format" content="frozen-single-file-html-v1">`,
    `<meta name="dsar-audit:source-url" content="${escapeHtmlAttr(pageUrl)}">`,
    `<meta name="dsar-audit:captured-at-utc" content="${escapeHtmlAttr(capturedAtUtc)}">`,
    `<meta name="dsar-audit:local-timezone-offset" content="${escapeHtmlAttr(localTimezoneOffset)}">`,
    `<meta name="dsar-audit:viewport" content="${viewportW}x${viewportH}">`,
    `<meta name="dsar-audit:user-agent" content="${escapeHtmlAttr(ua)}">`,
    `<meta name="dsar-audit:pii-stripped" content="${String(options.stripFormValues)}">`,
  ].join('\n');

  const metaNodes = Array.from(metaFragment.children);
  for (let i = metaNodes.length - 1; i >= 0; i--) {
    head.prepend(metaNodes[i]);
  }

  // Prepend collapsible provenance banner at top of <body>
  if (options.includeProvenanceBanner !== false) {
    const body = clone.querySelector('body');
    if (body) {
      const banner = doc.createElement('details');
      banner.setAttribute('open', '');
      banner.setAttribute('data-dsar-audit-banner', 'true');
      banner.setAttribute(
        'style',
        'all:initial;display:block;position:relative;z-index:2147483647;background:#0f172a;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;font-size:12px;line-height:1.45;padding:8px 14px;border-bottom:2px solid #3b82f6;box-sizing:border-box;',
      );
      banner.innerHTML = `
        <summary style="cursor:pointer;font-weight:600;color:#93c5fd;list-style:revert;">
          ARCHIVED WEB PROOF (Frozen Offline HTML — Scripts Disabled) — Captured UTC: ${escapeHtmlText(capturedAtUtc)}
        </summary>
        <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:12px;color:#e2e8f0;word-break:break-all;">
          <span><strong>Source URL:</strong> ${escapeHtmlText(pageUrl)}</span>
          <span><strong>Timezone Offset:</strong> ${escapeHtmlText(localTimezoneOffset)}</span>
          <span><strong>Viewport:</strong> ${viewportW}x${viewportH}</span>
          <span><strong>Form Values Stripped:</strong> ${options.stripFormValues ? 'Yes' : 'No'}</span>
        </div>
      `;
      body.prepend(banner);
    }
  }

  const frozenHtml = `<!DOCTYPE html>\n<!-- DSAR & AI Policy Auditor Frozen Proof | Source: ${pageUrl.replace(/--/g, '%2D%2D')} | Captured UTC: ${capturedAtUtc} -->\n${clone.outerHTML}`;
  const sha256 = await sha256Hex(frozenHtml);
  const byteLength = new TextEncoder().encode(frozenHtml).byteLength;

  return {
    frozenHtml,
    sha256,
    byteLength,
    capturedAtUtc,
    localTimezoneOffset,
  };
}
