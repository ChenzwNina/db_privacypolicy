import type { AnalysisRun, BrokerAudit, QueueItem } from './types';

export function getLatestAnalysisRun(audit: BrokerAudit): AnalysisRun | undefined {
  if (!audit.analysisRuns.length) return undefined;
  if (audit.latestAnalysisRunId) {
    const found = audit.analysisRuns.find((r) => r.id === audit.latestAnalysisRunId);
    if (found) return found;
  }
  return audit.analysisRuns[audit.analysisRuns.length - 1];
}

export function getReadableProofCount(audit: BrokerAudit): number {
  const htmlCount = audit.capturedPages.filter(
    (p) => !p.isInterstitialBlock && p.role !== 'blocked_page_proof',
  ).length;
  return htmlCount + (audit.capturedPdfs?.length ?? 0);
}

/**
 * Determines whether a BrokerAudit needs a new Gemini analysis run by comparing currently saved
 * readable pages & PDF proofs against the latest AnalysisRun's sourcePageIds & sourcePdfIds.
 */
export function getGeminiRunNeed(audit: BrokerAudit): {
  needed: boolean;
  reason?: string;
  newProofCount: number;
} {
  const readablePageIds = audit.capturedPages
    .filter((p) => !p.isInterstitialBlock && p.role !== 'blocked_page_proof' && p.wordCount > 0)
    .map((p) => p.id);
  const pdfIds = (audit.capturedPdfs ?? []).map((p) => p.id);
  const hasMachineReadable = Boolean(audit.robotsTxt?.present || audit.llmsTxt?.present);

  if (readablePageIds.length === 0 && pdfIds.length === 0 && !hasMachineReadable) {
    return { needed: false, newProofCount: 0 };
  }

  const latest = getLatestAnalysisRun(audit);
  if (!latest) {
    return {
      needed: true,
      reason: `Not analyzed yet (${readablePageIds.length} HTML, ${pdfIds.length} PDF)`,
      newProofCount: readablePageIds.length + pdfIds.length,
    };
  }

  const analyzedPageIds = new Set(latest.sourcePageIds || []);
  const analyzedPdfIds = new Set(latest.sourcePdfIds || []);

  const newPages = readablePageIds.filter((id) => !analyzedPageIds.has(id)).length;
  const newPdfs = pdfIds.filter((id) => !analyzedPdfIds.has(id)).length;
  const totalNew = newPages + newPdfs;

  if (totalNew > 0) {
    return {
      needed: true,
      reason: `+${totalNew} newly captured proof(s) since last Gemini run`,
      newProofCount: totalNew,
    };
  }

  return { needed: false, newProofCount: 0 };
}

export interface ManualReviewTargetUrl {
  url: string;
  label: string;
  reason: string;
}

const INLINE_URL_RE = /https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/gi;

/**
 * Returns whether a broker currently requires researcher manual review (blocked page, skipped
 * robots.txt URL, failed capture, error, or newly captured proofs pending Gemini re-analysis).
 */
export function brokerNeedsManualReview(audit?: BrokerAudit, queueItem?: QueueItem): boolean {
  if (audit) {
    if (audit.status === 'needs_attention' || audit.status === 'error') return true;
    if (audit.attentionReasons.length > 0) return true;
    if (getGeminiRunNeed(audit).needed) return true;
    if (getReadableProofCount(audit) === 0 && audit.humanOverride.reviewStatus !== 'verified') {
      return true;
    }
    return false;
  }
  if (queueItem) {
    return queueItem.status === 'needs_attention' || queueItem.status === 'error';
  }
  return false;
}

/**
 * Extracts deduplicated target URLs that the researcher should open manually for proof capture
 * and verification, along with concise explanations of why each URL needs attention.
 */
export function extractManualReviewUrls(
  audit?: BrokerAudit,
  queueItem?: QueueItem,
): ManualReviewTargetUrl[] {
  const targets: ManualReviewTargetUrl[] = [];
  const seen = new Set<string>();

  const add = (url: string | undefined, label: string, reason: string) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    const clean = url.replace(/[.,;:!?)]+$/, '');
    if (seen.has(clean)) return;
    seen.add(clean);
    targets.push({ url: clean, label, reason });
  };

  // 1. Exact URLs cited in attentionReasons (robots.txt skips, blocked subpages, failed loads)
  const reasons = [
    ...(audit?.attentionReasons ?? []),
    ...(queueItem?.attentionReason ? [queueItem.attentionReason] : []),
  ];
  for (const reason of reasons) {
    const matches = reason.match(INLINE_URL_RE) || [];
    for (const rawUrl of matches) {
      let label = 'Page Requiring Manual Capture';
      if (/robots\.txt/i.test(reason)) label = 'Skipped per robots.txt';
      else if (/challenge|cloudflare|perimeterx|datadome|akamai|bot/i.test(reason))
        label = 'Blocked by Bot Challenge';
      else if (/failed to load|failed to capture/i.test(reason)) label = 'Failed Auto-Capture';
      add(rawUrl, label, reason);
    }
  }

  // 2. Any captured blocked_page_proof records
  for (const page of audit?.capturedPages ?? []) {
    if (page.isInterstitialBlock || page.role === 'blocked_page_proof') {
      add(
        page.requestedUrl || page.finalUrl,
        `Bot Gate (${page.challengeVendor})`,
        'Open page, pass verification manually, then click "Save Proof & Re-Analyze" in Side Panel.',
      );
    }
  }

  // 3. Entry URL & seed URLs if no specific URL was extracted yet or zero readable proofs exist
  const zeroProofs = !audit || getReadableProofCount(audit) === 0;
  if (targets.length === 0 || zeroProofs) {
    const entryUrl = audit?.entryUrl || queueItem?.entryUrl;
    add(
      entryUrl,
      'Broker Entry Website',
      zeroProofs
        ? 'No readable policy pages captured yet — open site manually to locate Privacy Policy / Terms / DSAR pages.'
        : 'Open broker site if additional policy pages need manual capture.',
    );

    const seedPrivacy = audit?.optionalSeedUrls?.privacyUrls ?? queueItem?.privacyUrls ?? [];
    for (const u of seedPrivacy) {
      add(u, 'Registry Privacy URL', 'Listed in data broker CSV as privacy rights URL.');
    }
    if (audit?.optionalSeedUrls?.privacyUrl || queueItem?.privacyUrl) {
      add(
        audit?.optionalSeedUrls?.privacyUrl || queueItem?.privacyUrl,
        'Registry Privacy URL',
        'Listed in data broker CSV as privacy rights URL.',
      );
    }
    const seedDsar = audit?.optionalSeedUrls?.dsarUrls ?? queueItem?.dsarUrls ?? [];
    for (const u of seedDsar) {
      add(u, 'Registry DSAR URL', 'Listed in data broker CSV as DSAR / opt-out URL.');
    }
    if (audit?.optionalSeedUrls?.dsarUrl || queueItem?.dsarUrl) {
      add(
        audit?.optionalSeedUrls?.dsarUrl || queueItem?.dsarUrl,
        'Registry DSAR URL',
        'Listed in data broker CSV as DSAR / opt-out URL.',
      );
    }
  }

  return targets;
}
