import { extractUrlsFromCell, isMultiUrlString } from '../shared/csv';
import {
  getAuditById,
  getLatestAuditByDomain,
  listQueueItems,
  loadSettings,
  saveAudit,
  saveFrozenHtml,
  saveFrozenPdf,
  saveQueueItem,
} from '../shared/db';
import {
  generateId,
  getLocalTimezoneOffsetString,
  normalizeDomain,
  normalizeUrl,
  sha256HexBytes,
  slugify,
} from '../shared/hash';
import {
  syncAuditToLocalServer,
  syncHtmlProofToLocalServer,
  syncPdfProofToLocalServer,
  syncQueueToLocalServer,
} from '../shared/localSync';
import type {
  AuditsUpdatedBroadcast,
  ContentCaptureResponse,
  ContentInspectResponse,
} from '../shared/messaging';
import { analyzeLlmsTxt, analyzeRobotsTxt, isPathDisallowedForAll } from '../shared/robots';
import type {
  BrokerAudit,
  CapturedPageRecord,
  CapturedPdfRecord,
  DiscoveredLink,
  DiscoveredPdfLink,
  ExtensionSettings,
  OptionalSeedUrls,
  PageRole,
} from '../shared/types';
import { runGeminiAnalysis } from './gemini';

const MAX_PDF_BYTES = 10_000_000; // 10 MB safety cap per PDF proof
const MAX_AUTO_PDFS_PER_BROKER = 3;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function isPdfUrl(url: string): boolean {
  try {
    return /\.pdf$/i.test(new URL(normalizeUrl(url)).pathname);
  } catch {
    return /\.pdf(\?|$)/i.test(url);
  }
}

/**
 * Persists a BrokerAudit, syncs any matching CSV QueueItem status, and broadcasts AUDITS_UPDATED
 * so open Dashboard and Side Panel views refresh immediately without manual reload.
 */
export async function persistAuditAndSyncUi(audit: BrokerAudit): Promise<void> {
  await saveAudit(audit);

  // Sync matching queue item(s) so manual fixes in Side Panel update CSV Queue status immediately
  try {
    const queueItems = await listQueueItems();
    const matching = queueItems.filter(
      (q) => q.auditId === audit.id || q.primaryDomain === audit.primaryDomain,
    );
    for (const q of matching) {
      const nextStatus =
        audit.status === 'completed'
          ? 'completed'
          : audit.status === 'needs_attention'
            ? 'needs_attention'
            : audit.status === 'error'
              ? 'error'
              : audit.status === 'capturing' || audit.status === 'analyzing'
                ? 'running'
                : q.status;
      const nextReason = audit.attentionReasons[0] || audit.lastError;
      if (q.status !== nextStatus || q.auditId !== audit.id || q.attentionReason !== nextReason) {
        await saveQueueItem({
          ...q,
          auditId: audit.id,
          status: nextStatus,
          attentionReason: nextReason,
          updatedAtUtc: new Date().toISOString(),
        });
      }
    }
  } catch {
    // Non-fatal in unit test environments
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    const msg: AuditsUpdatedBroadcast = { type: 'AUDITS_UPDATED', auditId: audit.id };
    chrome.runtime.sendMessage(msg).catch(() => {});
  }

  // Mirror audit metadata and queue state to local disk server if enabled (non-fatal if offline)
  try {
    const settings = await loadSettings();
    if (settings.enableLocalServerSync) {
      void syncAuditToLocalServer(audit, settings);
      void listQueueItems()
        .then((items) => syncQueueToLocalServer(items, settings))
        .catch(() => {});
    }
  } catch {
    // Non-fatal
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures the content script is active inside a tab, injecting dist/content.js if necessary.
 */
export async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'CONTENT_PING' });
    if (ping?.ok) return;
  } catch {
    // Not yet injected; inject below
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
}

export async function inspectTab(tabId: number): Promise<ContentInspectResponse> {
  await ensureContentScript(tabId);
  const res = await chrome.tabs.sendMessage(tabId, { type: 'CONTENT_INSPECT_PAGE' });
  if (!res?.ok || !res.data) {
    throw new Error(res?.error || 'Failed to inspect tab.');
  }
  return res.data as ContentInspectResponse;
}

export async function captureTab(
  tabId: number,
  stripFormValues: boolean,
): Promise<ContentCaptureResponse> {
  await ensureContentScript(tabId);
  const res = await chrome.tabs.sendMessage(tabId, {
    type: 'CONTENT_CAPTURE_PAGE',
    stripFormValues,
  });
  if (!res?.ok || !res.data) {
    throw new Error(res?.error || 'Failed to capture tab proof.');
  }
  return res.data as ContentCaptureResponse;
}

/**
 * Waits for a Chrome tab to finish loading (status === 'complete') with a hard timeout.
 */
export function waitForTabComplete(tabId: number, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };

    const onUpdated = (updatedId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        cleanup();
      }
    };

    const timer = setTimeout(cleanup, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);

    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === 'complete') {
          cleanup();
        }
      },
      () => cleanup(),
    );
  });
}

async function fetchTextWithTimeout(url: string, timeoutMs = 8000): Promise<{ status: number; text: string }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    clearTimeout(timer);
    const text = await res.text();
    return { status: res.status, text };
  } catch {
    return { status: 0, text: '' };
  }
}

/**
 * Fetches and parses /robots.txt and /llms.txt from the broker's origin.
 */
export async function fetchMachineReadableFiles(entryUrl: string) {
  let origin: string;
  try {
    origin = new URL(normalizeUrl(entryUrl)).origin;
  } catch {
    return { robotsTxt: undefined, llmsTxt: undefined };
  }

  const robotsUrl = `${origin}/robots.txt`;
  const llmsUrl = `${origin}/llms.txt`;

  const [robotsRaw, llmsRaw] = await Promise.all([
    fetchTextWithTimeout(robotsUrl),
    fetchTextWithTimeout(llmsUrl),
  ]);

  const [robotsTxt, llmsTxt] = await Promise.all([
    analyzeRobotsTxt(robotsUrl, robotsRaw.status, robotsRaw.text),
    analyzeLlmsTxt(llmsUrl, llmsRaw.status, llmsRaw.text),
  ]);

  return { robotsTxt, llmsTxt };
}

/**
 * Creates a fresh BrokerAudit record or loads an existing one for the domain.
 */
export async function getOrCreateAudit(params: {
  auditId?: string;
  brokerName?: string;
  entryUrl: string;
  optionalSeedUrls?: OptionalSeedUrls;
}): Promise<BrokerAudit> {
  if (params.auditId) {
    const existing = await getAuditById(params.auditId);
    if (existing) return existing;
  }

  const normalizedEntry = normalizeUrl(params.entryUrl);
  const primaryDomain = normalizeDomain(normalizedEntry);
  const existingByDomain = await getLatestAuditByDomain(primaryDomain);
  if (existingByDomain) {
    // Sanitize any stale multi-URL links or seed URLs saved by an earlier extension version
    const needsSeedUpdate = Boolean(params.optionalSeedUrls);
    const hasStaleMultiLinks = existingByDomain.discoveredLinks.some((l) => isMultiUrlString(l.url));
    if (needsSeedUpdate || hasStaleMultiLinks) {
      const cleanedLinks = existingByDomain.discoveredLinks.filter((l) => !isMultiUrlString(l.url));
      const cleanedReasons = existingByDomain.attentionReasons.filter((r) => !isMultiUrlString(r));
      const updatedExisting: BrokerAudit = {
        ...existingByDomain,
        optionalSeedUrls: params.optionalSeedUrls ?? existingByDomain.optionalSeedUrls,
        discoveredLinks: cleanedLinks,
        attentionReasons: cleanedReasons,
        updatedAtUtc: new Date().toISOString(),
      };
      await saveAudit(updatedExisting);
      return updatedExisting;
    }
    return existingByDomain;
  }

  const now = new Date().toISOString();
  const audit: BrokerAudit = {
    id: generateId('audit'),
    brokerName: params.brokerName?.trim() || primaryDomain,
    primaryDomain,
    entryUrl: normalizedEntry,
    optionalSeedUrls: params.optionalSeedUrls,
    status: 'pending',
    attentionReasons: [],
    createdAtUtc: now,
    updatedAtUtc: now,
    discoveredLinks: [],
    capturedPages: [],
    analysisRuns: [],
    humanOverride: {
      reviewStatus: 'unreviewed',
      notes: '',
    },
    accessChallengeVendor: 'none',
    dsarFormCaptcha: false,
    dsarFormCaptchaVendor: 'none',
    dsarPortalVendor: 'none',
    manualInterventionRequired: false,
  };

  await saveAudit(audit);
  return audit;
}

/**
 * Merges newly discovered links with optional seed URLs (from CSV) without duplicating URLs.
 */
export function mergeDiscoveredLinks(
  existing: DiscoveredLink[],
  discovered: DiscoveredLink[],
  seedUrls?: OptionalSeedUrls,
  maxAutoSelect = 4,
): DiscoveredLink[] {
  const map = new Map<string, DiscoveredLink>();

  for (const link of existing) {
    if (isMultiUrlString(link.url)) {
      for (const splitUrl of extractUrlsFromCell(link.url)) {
        map.set(splitUrl, { ...link, url: splitUrl });
      }
    } else {
      map.set(normalizeUrl(link.url), link);
    }
  }

  for (const link of discovered) {
    const urls = isMultiUrlString(link.url)
      ? extractUrlsFromCell(link.url)
      : [normalizeUrl(link.url)];
    for (const norm of urls) {
      const prev = map.get(norm);
      if (!prev || link.score > prev.score) {
        map.set(norm, { ...link, url: norm });
      }
    }
  }

  const expandSeedList = (arr?: string[], single?: string): string[] => {
    const raw = arr?.length ? arr : single ? [single] : [];
    const out: string[] = [];
    for (const item of raw) {
      if (!item) continue;
      if (isMultiUrlString(item)) {
        out.push(...extractUrlsFromCell(item));
      } else {
        out.push(normalizeUrl(item));
      }
    }
    return out;
  };

  const seedEntries: Array<{ url?: string; role: PageRole; label: string }> = [
    ...expandSeedList(seedUrls?.privacyUrls, seedUrls?.privacyUrl).map((u) => ({
      url: u,
      role: 'privacy_policy' as PageRole,
      label: 'Seed CSV: Privacy Policy',
    })),
    ...expandSeedList(seedUrls?.tosUrls, seedUrls?.tosUrl).map((u) => ({
      url: u,
      role: 'terms_of_service' as PageRole,
      label: 'Seed CSV: Terms of Service',
    })),
    ...expandSeedList(seedUrls?.dsarUrls, seedUrls?.dsarUrl).map((u) => ({
      url: u,
      role: 'dsar_page' as PageRole,
      label: 'Seed CSV: DSAR / Opt-Out Page',
    })),
  ];

  for (const seed of seedEntries) {
    if (!seed.url) continue;
    const norm = normalizeUrl(seed.url);
    map.set(norm, {
      url: norm,
      text: seed.label,
      role: seed.role,
      score: 120,
      location: 'seed_csv',
      autoSelected: true,
    });
  }

  const all = Array.from(map.values()).sort((a, b) => b.score - a.score);

  // Re-ensure top candidate per core role is auto-selected
  const roleOrder: PageRole[] = [
    'privacy_policy',
    'terms_of_service',
    'dsar_page',
    'california_privacy_notice',
    'other',
  ];
  const depth1Cap = Math.min(maxAutoSelect, 5);
  const selectedUrls = new Set<string>(
    all.filter((l) => l.location === 'seed_csv' || l.location === 'manual').map((l) => l.url),
  );

  for (const link of all) {
    if (link.location !== 'seed_csv' && link.location !== 'manual') {
      link.autoSelected = false;
    }
  }

  for (const role of roleOrder) {
    if (selectedUrls.size >= depth1Cap) break;
    const alreadyHasRole = all.some((l) => selectedUrls.has(l.url) && l.role === role);
    if (alreadyHasRole) continue;
    const match = all.find((l) => l.role === role && !selectedUrls.has(l.url));
    if (match) {
      match.autoSelected = true;
      selectedUrls.add(match.url);
    }
  }

  return all;
}

/**
 * Optionally downloads a captured frozen single-file HTML proof to Chrome's Downloads directory.
 */
export async function downloadFrozenHtmlFile(
  audit: BrokerAudit,
  page: CapturedPageRecord,
  frozenHtml: string,
): Promise<void> {
  const ts = page.capturedAtUtc.replace(/[:.]/g, '-');
  const filename = `dsar-proofs/${slugify(audit.primaryDomain, 60)}/${ts}_${page.role}_${slugify(page.pageTitle || 'page', 32)}.html`;
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(frozenHtml)}`;
  await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false,
    conflictAction: 'uniquify',
  });
}

export async function downloadFrozenPdfFile(
  audit: BrokerAudit,
  pdf: CapturedPdfRecord,
  base64Data: string,
): Promise<void> {
  const ts = pdf.capturedAtUtc.replace(/[:.]/g, '-');
  const filename = `dsar-proofs/${slugify(audit.primaryDomain, 60)}/${ts}_${pdf.filename}`;
  const dataUrl = `data:application/pdf;base64,${base64Data}`;
  await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false,
    conflictAction: 'uniquify',
  });
}

function mergeDiscoveredPdfLinks(
  existing: DiscoveredPdfLink[] = [],
  incoming: DiscoveredPdfLink[] = [],
): DiscoveredPdfLink[] {
  const map = new Map<string, DiscoveredPdfLink>();
  for (const item of existing) map.set(normalizeUrl(item.url), item);
  for (const item of incoming) {
    const norm = normalizeUrl(item.url);
    if (!map.has(norm)) {
      map.set(norm, { ...item, url: norm });
    }
  }
  return Array.from(map.values()).slice(0, 12);
}

/**
 * Fetches and archives a raw PDF policy/DSAR document as a SHA-256 timestamped binary proof.
 */
export async function capturePdfProofForAudit(
  audit: BrokerAudit,
  pdfLink: DiscoveredPdfLink,
  settings: ExtensionSettings,
  respectRobots = true,
): Promise<{ audit: BrokerAudit; pdf?: CapturedPdfRecord; skippedByRobots?: boolean; error?: string }> {
  const normalizedPdfUrl = normalizeUrl(pdfLink.url);

  if (respectRobots && settings.respectRobotsTxt && isPathDisallowedForAll(audit.robotsTxt, normalizedPdfUrl)) {
    const reasons = new Set<string>(audit.attentionReasons);
    reasons.add(`Skipped PDF ${normalizedPdfUrl} (${pdfLink.role}) per robots.txt — manual visit optional.`);
    const updated: BrokerAudit = {
      ...audit,
      manualInterventionRequired: true,
      attentionReasons: Array.from(reasons),
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(updated);
    return { audit: updated, skippedByRobots: true };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const res = await fetch(normalizedPdfUrl, {
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { audit, error: `HTTP ${res.status} fetching PDF ${normalizedPdfUrl}` };
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0) {
      return { audit, error: `Empty response when fetching PDF ${normalizedPdfUrl}` };
    }
    if (buffer.byteLength > MAX_PDF_BYTES) {
      return {
        audit,
        error: `PDF ${normalizedPdfUrl} exceeds ${Math.round(MAX_PDF_BYTES / 1_000_000)} MB limit`,
      };
    }

    // Verify %PDF- header so HTML soft-404 pages are never archived as PDFs
    const headerStr = new TextDecoder('ascii').decode(new Uint8Array(buffer.slice(0, 8)));
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!headerStr.startsWith('%PDF-') && !contentType.includes('application/pdf')) {
      return { audit, error: `URL did not return valid PDF bytes: ${normalizedPdfUrl}` };
    }

    const now = new Date();
    const capturedAtUtc = now.toISOString();
    const localTimezoneOffset = getLocalTimezoneOffsetString(now);
    const sha256 = await sha256HexBytes(buffer);
    const base64Data = arrayBufferToBase64(buffer);
    const pdfId = generateId('pdf');

    const rawName = decodeURIComponent(normalizedPdfUrl.split('/').pop() || 'document.pdf').replace(
      /\.pdf$/i,
      '',
    );
    const pdfIndex = (audit.capturedPdfs ?? []).length + 1;
    const filename = `${String(pdfIndex).padStart(2, '0')}_pdf_${pdfLink.role}_${slugify(rawName, 40)}.pdf`;

    const pdfRecord: CapturedPdfRecord = {
      id: pdfId,
      auditId: audit.id,
      role: pdfLink.role,
      url: normalizedPdfUrl,
      filename,
      title: pdfLink.text || rawName,
      sourcePageUrl: pdfLink.sourcePageUrl,
      capturedAtUtc,
      localTimezoneOffset,
      sha256,
      byteLength: buffer.byteLength,
    };

    await saveFrozenPdf({
      pdfId,
      auditId: audit.id,
      base64Data,
      sha256,
      capturedAtUtc,
    });

    if (settings.autoDownloadHtml) {
      try {
        await downloadFrozenPdfFile(audit, pdfRecord, base64Data);
      } catch {
        // Non-fatal
      }
    }

    const existingPdfs = (audit.capturedPdfs ?? []).filter((p) => p.url !== normalizedPdfUrl);
    existingPdfs.push(pdfRecord);

    const reasons = new Set<string>(audit.attentionReasons);
    for (const reason of Array.from(reasons)) {
      if (reason.includes(normalizedPdfUrl)) reasons.delete(reason);
    }

    const updatedAudit: BrokerAudit = {
      ...audit,
      capturedPdfs: existingPdfs,
      attentionReasons: Array.from(reasons),
      updatedAtUtc: new Date().toISOString(),
    };
    await persistAuditAndSyncUi(updatedAudit);
    if (settings.enableLocalServerSync) {
      await syncPdfProofToLocalServer(updatedAudit, pdfRecord, base64Data, settings);
    }
    return { audit: updatedAudit, pdf: pdfRecord };
  } catch (err) {
    return {
      audit,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Persists a captured page and its frozen HTML proof blob, updating BrokerAudit aggregate signals.
 */
export async function attachCapturedPageToAudit(
  audit: BrokerAudit,
  requestedUrl: string,
  role: PageRole,
  capture: ContentCaptureResponse,
  captureMethod: CapturedPageRecord['captureMethod'],
  settings: ExtensionSettings,
  provenance?: { depth?: 1 | 2; discoveredFromUrl?: string },
): Promise<{ audit: BrokerAudit; page: CapturedPageRecord }> {
  const pageId = generateId('page');
  const effectiveRole: PageRole =
    capture.isInterstitialBlock && role !== 'blocked_page_proof' ? 'blocked_page_proof' : role;

  const pageRecord: CapturedPageRecord = {
    id: pageId,
    auditId: audit.id,
    role: effectiveRole,
    requestedUrl: normalizeUrl(requestedUrl),
    finalUrl: capture.finalUrl,
    pageTitle: capture.pageTitle,
    capturedAtUtc: capture.capturedAtUtc,
    localTimezoneOffset: capture.localTimezoneOffset,
    userAgent: capture.userAgent,
    viewport: capture.viewport,
    extractedText: capture.extractedText,
    wordCount: capture.wordCount,
    formDisclaimers: capture.formDisclaimers,
    metaRobots: capture.metaRobots,
    challengeDetected: capture.challengeDetected,
    challengeVendor: capture.challengeVendor,
    isInterstitialBlock: capture.isInterstitialBlock,
    dsarFormCaptcha: capture.dsarFormCaptcha,
    dsarFormCaptchaVendor: capture.dsarFormCaptchaVendor,
    dsarPortalVendor: capture.dsarPortalVendor,
    htmlSha256: capture.htmlSha256,
    htmlByteLength: capture.htmlByteLength,
    captureMethod,
    depth: provenance?.depth,
    discoveredFromUrl: provenance?.discoveredFromUrl,
  };

  await saveFrozenHtml({
    pageId,
    auditId: audit.id,
    html: capture.frozenHtml,
    sha256: capture.htmlSha256,
    capturedAtUtc: capture.capturedAtUtc,
  });

  if (settings.autoDownloadHtml) {
    try {
      await downloadFrozenHtmlFile(audit, pageRecord, capture.frozenHtml);
    } catch {
      // Non-fatal if download permission/folder fails
    }
  }

  // Replace previous capture of the exact same finalUrl+role if re-captured cleanly
  const filteredPages = audit.capturedPages.filter(
    (p) => !(p.finalUrl === pageRecord.finalUrl && p.role === pageRecord.role),
  );
  filteredPages.push(pageRecord);

  const attentionReasons = new Set(audit.attentionReasons);
  let accessChallengeVendor = audit.accessChallengeVendor;
  let manualInterventionRequired = audit.manualInterventionRequired;

  if (capture.isInterstitialBlock) {
    accessChallengeVendor = capture.challengeVendor;
    manualInterventionRequired = true;
    attentionReasons.add(
      `Bot challenge (${capture.challengeVendor}) blocked ${requestedUrl} — manual visit required.`,
    );
  } else {
    // If the user manually captured a clean page for a URL that previously had a challenge, clear its warning
    for (const reason of Array.from(attentionReasons)) {
      if (reason.includes(requestedUrl) || reason.includes(capture.finalUrl)) {
        attentionReasons.delete(reason);
      }
    }
  }

  const dsarFormCaptcha = audit.dsarFormCaptcha || capture.dsarFormCaptcha;
  const dsarFormCaptchaVendor =
    audit.dsarFormCaptchaVendor !== 'none'
      ? audit.dsarFormCaptchaVendor
      : capture.dsarFormCaptchaVendor;
  const dsarPortalVendor =
    audit.dsarPortalVendor !== 'none' ? audit.dsarPortalVendor : capture.dsarPortalVendor;

  const updatedAudit: BrokerAudit = {
    ...audit,
    capturedPages: filteredPages,
    discoveredLinks: mergeDiscoveredLinks(
      audit.discoveredLinks,
      capture.discoveredLinks,
      audit.optionalSeedUrls,
      settings.maxPagesPerBroker,
    ),
    discoveredPdfLinks: mergeDiscoveredPdfLinks(
      audit.discoveredPdfLinks,
      capture.discoveredPdfLinks,
    ),
    accessChallengeVendor,
    dsarFormCaptcha,
    dsarFormCaptchaVendor,
    dsarPortalVendor,
    manualInterventionRequired,
    attentionReasons: Array.from(attentionReasons),
    updatedAtUtc: new Date().toISOString(),
  };

  await persistAuditAndSyncUi(updatedAudit);
  if (settings.enableLocalServerSync) {
    const pageIdx = updatedAudit.capturedPages.findIndex((p) => p.id === pageRecord.id);
    await syncHtmlProofToLocalServer(
      updatedAudit,
      pageRecord,
      pageIdx >= 0 ? pageIdx : updatedAudit.capturedPages.length - 1,
      capture.frozenHtml,
      settings,
    );
  }
  return { audit: updatedAudit, page: pageRecord };
}

export interface BackgroundTabCaptureResult {
  captured?: ContentCaptureResponse;
  interstitialBlocked: boolean;
  challengeVendor?: string;
  skippedByRobots: boolean;
  error?: string;
  keptOpenTabId?: number;
}

/**
 * Opens a URL in a quiet background tab, waits for render settle, captures the frozen HTML proof,
 * and closes the tab. Never bypasses CAPTCHAs or bot challenges.
 */
export async function captureUrlInQuietTab(
  url: string,
  settings: ExtensionSettings,
  robotsTxt?: BrokerAudit['robotsTxt'],
  keepTabOpenOnChallenge = false,
): Promise<BackgroundTabCaptureResult> {
  if (settings.respectRobotsTxt && isPathDisallowedForAll(robotsTxt, url)) {
    return {
      interstitialBlocked: false,
      skippedByRobots: true,
    };
  }

  let tabId: number | undefined;
  let shouldKeepOpen = false;

  try {
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = tab.id;
    if (tabId === undefined) {
      return {
        interstitialBlocked: false,
        skippedByRobots: false,
        error: 'Chrome failed to create background tab.',
      };
    }

    await waitForTabComplete(tabId, 20_000);
    // Allow client-side SPA frameworks to settle DOM and CSSOM
    await sleep(1500);

    const captured = await captureTab(tabId, settings.stripFormValuesOnFreeze);

    if (captured.isInterstitialBlock) {
      if (keepTabOpenOnChallenge) {
        shouldKeepOpen = true;
        await chrome.tabs.update(tabId, { active: true });
      }
      return {
        captured,
        interstitialBlocked: true,
        challengeVendor: captured.challengeVendor,
        skippedByRobots: false,
        keptOpenTabId: shouldKeepOpen ? tabId : undefined,
      };
    }

    return {
      captured,
      interstitialBlocked: false,
      skippedByRobots: false,
    };
  } catch (err) {
    return {
      interstitialBlocked: false,
      skippedByRobots: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (tabId !== undefined && !shouldKeepOpen) {
      chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

/**
 * Captures relevant subpages in a 2-round Breadth-First Search (BFS):
 *   Round 1: Capture all selected Depth-1 policy/ToS/DSAR pages; after each capture, extract
 *            relevant Depth-2 links (filtering out noise & third-party references) into a queue.
 *   Round 2: Capture queued Depth-2 pages in descending relevance score order until the combined
 *            total of Depth-1 + Depth-2 pages reaches settings.maxPagesPerBroker (default 12).
 *   Finally: Archive any relevant policy/DSAR PDFs discovered across Round 1 & Round 2 pages.
 */
export async function captureLinksForAudit(
  auditId: string,
  links: Array<{ url: string; role: PageRole }>,
  keepTabOpenOnChallenge = false,
): Promise<{ audit: BrokerAudit; encounteredChallengeTabId?: number }> {
  const settings = await loadSettings();
  const existingAudit = await getAuditById(auditId);
  if (!existingAudit) throw new Error('Audit record not found.');
  let audit: BrokerAudit = {
    ...existingAudit,
    discoveredLinks: mergeDiscoveredLinks(
      existingAudit.discoveredLinks,
      [],
      existingAudit.optionalSeedUrls,
      settings.maxPagesPerBroker,
    ),
    attentionReasons: existingAudit.attentionReasons.filter((r) => !isMultiUrlString(r)),
    status: 'capturing',
    updatedAtUtc: new Date().toISOString(),
  };
  await saveAudit(audit);

  if (!audit.robotsTxt || !audit.llmsTxt) {
    const mr = await fetchMachineReadableFiles(audit.entryUrl);
    audit = {
      ...audit,
      robotsTxt: audit.robotsTxt ?? mr.robotsTxt,
      llmsTxt: audit.llmsTxt ?? mr.llmsTxt,
      updatedAtUtc: new Date().toISOString(),
    };
    await saveAudit(audit);
  }

  let encounteredChallengeTabId: number | undefined;
  const maxTotalPages = Math.max(1, settings.maxPagesPerBroker);

  // Track all normalized URLs visited or scheduled so we never duplicate a page across Round 1 & Round 2
  const visitedUrls = new Set<string>([normalizeUrl(audit.entryUrl)]);
  const round1Targets: Array<{ url: string; role: PageRole }> = [];
  const round1Scheduled = new Set<string>();

  for (const item of links) {
    const urls = isMultiUrlString(item.url)
      ? extractUrlsFromCell(item.url)
      : [normalizeUrl(item.url)];
    for (const cleanUrl of urls) {
      if (!cleanUrl || round1Scheduled.has(cleanUrl)) continue;
      round1Scheduled.add(cleanUrl);
      round1Targets.push({ url: cleanUrl, role: item.role });
    }
  }

  const cappedRound1 = round1Targets.slice(0, maxTotalPages);
  const depth2QueueMap = new Map<
    string,
    { url: string; role: PageRole; score: number; discoveredFromUrl: string; text: string }
  >();

  let capturedSubpagesCount = 0;
  let totalFetchesDone = 0;

  const processSingleTarget = async (
    target: { url: string; role: PageRole },
    depth: 1 | 2,
    discoveredFromUrl: string,
  ): Promise<boolean> => {
    const normTarget = normalizeUrl(target.url);
    visitedUrls.add(normTarget);

    if (totalFetchesDone > 0 && settings.politeDelayMs > 0) {
      await sleep(settings.politeDelayMs);
    }
    totalFetchesDone++;

    // Direct PDF link (e.g., Privacy Policy or Authorized Agent form hosted as PDF)
    if (isPdfUrl(normTarget)) {
      const pdfRole: DiscoveredPdfLink['role'] =
        target.role === 'privacy_policy' ||
        target.role === 'terms_of_service' ||
        target.role === 'dsar_page'
          ? target.role
          : 'other';
      const pdfRes = await capturePdfProofForAudit(
        audit,
        {
          url: normTarget,
          text: target.role,
          sourcePageUrl: discoveredFromUrl,
          role: pdfRole,
        },
        settings,
        true,
      );
      audit = pdfRes.audit;
      if (pdfRes.pdf) {
        capturedSubpagesCount++;
      } else if (pdfRes.error) {
        const reasons = new Set<string>(audit.attentionReasons);
        reasons.add(`Failed to archive PDF ${normTarget}: ${pdfRes.error}`);
        audit = {
          ...audit,
          attentionReasons: Array.from(reasons),
          updatedAtUtc: new Date().toISOString(),
        };
        await saveAudit(audit);
      }
      return true;
    }

    const res = await captureUrlInQuietTab(
      normTarget,
      settings,
      audit.robotsTxt,
      keepTabOpenOnChallenge,
    );

    if (res.skippedByRobots) {
      const reasons = new Set<string>(audit.attentionReasons);
      reasons.add(
        `Skipped ${normTarget} (${target.role}, depth ${depth}) per robots.txt — manual visit optional.`,
      );
      audit = {
        ...audit,
        manualInterventionRequired: true,
        attentionReasons: Array.from(reasons),
        updatedAtUtc: new Date().toISOString(),
      };
      await saveAudit(audit);
      return true;
    }

    if (res.error) {
      const reasons = new Set<string>(audit.attentionReasons);
      reasons.add(`Failed to capture ${normTarget}: ${res.error}`);
      audit = {
        ...audit,
        attentionReasons: Array.from(reasons),
        updatedAtUtc: new Date().toISOString(),
      };
      await saveAudit(audit);
      return true;
    }

    if (res.captured) {
      visitedUrls.add(normalizeUrl(res.captured.finalUrl));
      const attached = await attachCapturedPageToAudit(
        audit,
        normTarget,
        target.role,
        res.captured,
        'background_tab',
        settings,
        { depth, discoveredFromUrl },
      );
      audit = attached.audit;
      capturedSubpagesCount++;

      if (res.interstitialBlocked && res.keptOpenTabId !== undefined) {
        encounteredChallengeTabId = res.keptOpenTabId;
        return false; // Halt BFS so user can verify the open challenge tab
      }

      // After each clean Round-1 capture, scan its relevant Depth-2 links and enqueue them at the back
      if (depth === 1 && !res.interstitialBlocked && Array.isArray(res.captured.discoveredDepth2Links)) {
        for (const d2 of res.captured.discoveredDepth2Links) {
          const d2Url = normalizeUrl(d2.url);
          if (!d2Url || visitedUrls.has(d2Url) || round1Scheduled.has(d2Url)) continue;
          const prev = depth2QueueMap.get(d2Url);
          if (!prev || d2.score > prev.score) {
            depth2QueueMap.set(d2Url, {
              url: d2Url,
              role: d2.role,
              score: d2.score,
              discoveredFromUrl: res.captured.finalUrl,
              text: d2.text,
            });
          }
        }
      }
    }

    return true;
  };

  // --- ROUND 1: Capture all selected Depth-1 pages ---
  let shouldContinue = true;
  for (const target of cappedRound1) {
    if (capturedSubpagesCount >= maxTotalPages) break;
    shouldContinue = await processSingleTarget(target, 1, audit.entryUrl);
    if (!shouldContinue) break;
  }

  // --- ROUND 2: Capture relevant Depth-2 pages discovered from Round-1 pages (up to maxTotalPages total) ---
  if (shouldContinue && capturedSubpagesCount < maxTotalPages && depth2QueueMap.size > 0) {
    const remainingSlots = maxTotalPages - capturedSubpagesCount;
    const round2Targets = Array.from(depth2QueueMap.values())
      .filter((item) => !visitedUrls.has(item.url))
      .sort((a, b) => b.score - a.score)
      .slice(0, remainingSlots);

    // Record queued Depth-2 links in discoveredLinks for full transparency
    const mergedWithDepth2 = [...audit.discoveredLinks];
    const existingDiscUrls = new Set(mergedWithDepth2.map((l) => normalizeUrl(l.url)));
    for (const d2 of round2Targets) {
      if (!existingDiscUrls.has(d2.url)) {
        existingDiscUrls.add(d2.url);
        mergedWithDepth2.push({
          url: d2.url,
          text: d2.text,
          role: d2.role,
          score: d2.score,
          location: 'main',
          autoSelected: true,
          depth: 2,
          discoveredFromUrl: d2.discoveredFromUrl,
        });
      }
    }
    audit = { ...audit, discoveredLinks: mergedWithDepth2, updatedAtUtc: new Date().toISOString() };
    await saveAudit(audit);

    for (const d2Target of round2Targets) {
      if (capturedSubpagesCount >= maxTotalPages) break;
      if (visitedUrls.has(d2Target.url)) continue;
      shouldContinue = await processSingleTarget(
        { url: d2Target.url, role: d2Target.role },
        2,
        d2Target.discoveredFromUrl,
      );
      if (!shouldContinue) break;
    }
  }

  // --- PDF ARCHIVING: Archive up to MAX_AUTO_PDFS_PER_BROKER policy/DSAR PDFs found across Round 1 & Round 2 ---
  const alreadyCapturedPdfUrls = new Set((audit.capturedPdfs ?? []).map((p) => p.url));
  const pendingPdfs = (audit.discoveredPdfLinks ?? [])
    .filter((link) => !alreadyCapturedPdfUrls.has(normalizeUrl(link.url)))
    .slice(0, Math.max(0, MAX_AUTO_PDFS_PER_BROKER - alreadyCapturedPdfUrls.size));

  for (const pdfLink of pendingPdfs) {
    if (settings.politeDelayMs > 0) {
      await sleep(Math.min(1000, settings.politeDelayMs));
    }
    const pdfRes = await capturePdfProofForAudit(audit, pdfLink, settings, true);
    audit = pdfRes.audit;
  }

  audit = {
    ...audit,
    status: audit.attentionReasons.length > 0 ? 'needs_attention' : 'pending',
    updatedAtUtc: new Date().toISOString(),
  };
  await persistAuditAndSyncUi(audit);
  return { audit, encounteredChallengeTabId };
}

/**
 * Executes Google Gemini analysis on an audit's captured snapshots and updates status/attention flags.
 */
export async function analyzeAuditWithGemini(auditId: string): Promise<BrokerAudit> {
  const settings = await loadSettings();
  const existingAudit = await getAuditById(auditId);
  if (!existingAudit) throw new Error('Audit record not found.');
  let audit: BrokerAudit = existingAudit;

  audit = {
    ...audit,
    status: 'analyzing',
    lastError: undefined,
    updatedAtUtc: new Date().toISOString(),
  };
  await saveAudit(audit);

  try {
    const run = await runGeminiAnalysis(audit, settings);
    // Drop any legacy mangled multi-URL failure strings once analyzed with clean proofs
    const attentionReasons = new Set(
      audit.attentionReasons.filter((r) => !isMultiUrlString(r)),
    );

    const unverifiedCount = [
      ...run.pageAccess.evidence,
      ...run.dsarAssistance.evidence,
    ].filter((q) => q.verificationStatus === 'unverified').length;

    if (unverifiedCount > 0) {
      attentionReasons.add(
        `${unverifiedCount} LLM quote(s) could not be automatically verified — review manually.`,
      );
    }

    // Preserve manualInterventionRequired as a historical research metric,
    // but only mark status as needs_attention when unresolved warnings or low confidence remain.
    const needsAttention = attentionReasons.size > 0 || run.confidence === 'low';

    audit = {
      ...audit,
      analysisRuns: [...audit.analysisRuns, run],
      latestAnalysisRunId: run.id,
      attentionReasons: Array.from(attentionReasons),
      status: needsAttention ? 'needs_attention' : 'completed',
      updatedAtUtc: new Date().toISOString(),
    };
    await persistAuditAndSyncUi(audit);
    return audit;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    audit = {
      ...audit,
      status: 'error',
      lastError: message,
      updatedAtUtc: new Date().toISOString(),
    };
    await persistAuditAndSyncUi(audit);
    throw err;
  }
}
