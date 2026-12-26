import JSZip from 'jszip';
import { slugify } from './hash';
import {
  classifyBrokerForDsarAgent,
  TIER_METADATA,
  type AgentTierCode,
} from './tierClassifier';
import type { BrokerAudit, CapturedPageRecord, EvidenceQuote } from './types';

/**
 * Deterministic filename used for a captured page's frozen HTML proof across manifests, analysis, and ZIP archives.
 */
export function getProofHtmlFilename(page: CapturedPageRecord, index: number): string {
  const fileSlug = slugify(page.pageTitle || page.finalUrl, 40);
  return `${String(index + 1).padStart(2, '0')}_${page.role}_${fileSlug}.html`;
}

function buildFilenameMap(audit: BrokerAudit): Map<string, string> {
  const map = new Map<string, string>();
  audit.capturedPages.forEach((page, i) => {
    map.set(page.id, getProofHtmlFilename(page, i));
  });
  for (const pdf of audit.capturedPdfs ?? []) {
    map.set(pdf.id, pdf.filename);
  }
  return map;
}

function enrichEvidenceWithFilename(
  evidence: EvidenceQuote[],
  filenameByPageId: Map<string, string>,
): EvidenceQuote[] {
  return evidence.map((ev) => {
    if (ev.matchedPageId && filenameByPageId.has(ev.matchedPageId)) {
      return { ...ev, matchedHtmlFilename: filenameByPageId.get(ev.matchedPageId) };
    }
    if (ev.matchedPageRole === 'robots_txt') {
      return { ...ev, matchedHtmlFilename: 'robots.txt' };
    }
    if (ev.matchedPageRole === 'llms_txt') {
      return { ...ev, matchedHtmlFilename: 'llms.txt' };
    }
    return ev;
  });
}

function cleanMdCell(text: string, maxLen = 460): string {
  const s = (text || '').replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
}

/**
 * Generates the primary tiered Markdown report (BROKER_TIERS.md):
 * grouped by AI DSAR Agent feasibility tier (L1a -> L1b -> L2 -> L3 -> L4 -> N/A),
 * one row per Data Broker with its tier and detailed proof-backed note.
 */
export function buildBrokerTiersMarkdown(audits: BrokerAudit[]): string {
  const tierOrder: AgentTierCode[] = [
    'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN',
    'L1B_GENERAL_ANTI_SCRAPING_TOS',
    'L2_CAPTCHA_GATE',
    'L3_CONDITIONAL_VERIFY',
    'L4_LOW_FRICTION',
    'NA_UNREACHABLE',
  ];

  const classified = audits.map((audit) => {
    const filenameMap = buildFilenameMap(audit);
    const tier = classifyBrokerForDsarAgent(audit, (id) => (id ? filenameMap.get(id) || '' : ''));
    return { audit, tier };
  });

  classified.sort((a, b) => {
    const ordDiff = TIER_METADATA[a.tier.tierCode].order - TIER_METADATA[b.tier.tierCode].order;
    if (ordDiff !== 0) return ordDiff;
    const nameDiff = a.audit.brokerName.localeCompare(b.audit.brokerName);
    if (nameDiff !== 0) return nameDiff;
    return a.audit.primaryDomain.localeCompare(b.audit.primaryDomain);
  });

  const uniqueEntities = new Set(audits.map((a) => a.brokerName || a.primaryDomain)).size;
  const counts = new Map<AgentTierCode, number>();
  for (const code of tierOrder) {
    counts.set(code, classified.filter((c) => c.tier.tierCode === code).length);
  }
  const unreachableCount = counts.get('NA_UNREACHABLE') || 0;
  const analyzedCount = audits.length - unreachableCount;

  const lines: string[] = [];
  lines.push(
    `# Data Broker AI DSAR Feasibility Tiers (${audits.length} Domains / ${uniqueEntities} Entities)\n`,
  );
  lines.push(`Exported UTC: ${new Date().toISOString()}\n`);
  lines.push(
    'Methodology: 2-round BFS policy discovery (Boolean admission filters + strict 4-tier priority ranking, up to 12 subpages and 3 policy PDFs per broker), offline single-file HTML/PDF proof archiving, and Google Gemini structured analysis with verbatim quote verification.\n',
  );
  lines.push('## Tier Summary\n');
  lines.push('| Tier | Domains | Description |');
  lines.push('| :--- | :---: | :--- |');
  for (const code of tierOrder) {
    const meta = TIER_METADATA[code];
    lines.push(`| **${meta.title}** | **${counts.get(code) || 0}** | ${meta.description} |`);
  }
  lines.push(
    `| **Total** | **${audits.length}** | ${analyzedCount} analyzed active domains (${uniqueEntities} unique broker entities) + ${unreachableCount} unreachable subdomains |\n`,
  );

  for (const code of tierOrder) {
    const meta = TIER_METADATA[code];
    const subset = classified.filter((c) => c.tier.tierCode === code);
    lines.push('---\n');
    lines.push(`## ${meta.title} (${subset.length})\n`);
    lines.push(`_${meta.description}_\n`);
    lines.push('| Data Broker (Tier) | Note |');
    lines.push('| :--- | :--- |');
    for (const { audit, tier } of subset) {
      const brokerCell = `**${cleanMdCell(audit.brokerName, 60)}** (\`${audit.primaryDomain}\`)<br>\`${tier.tierLabel}\``;
      lines.push(`| ${brokerCell} | ${cleanMdCell(tier.note, 460)} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function escapeHtml(str: string): string {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const TIER_PRINT_COLORS: Record<AgentTierCode, { bg: string; fg: string }> = {
  L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN: { bg: '#fee2e2', fg: '#991b1b' },
  L1B_GENERAL_ANTI_SCRAPING_TOS: { bg: '#ffedd5', fg: '#9a3412' },
  L2_CAPTCHA_GATE: { bg: '#fef3c7', fg: '#92400e' },
  L3_CONDITIONAL_VERIFY: { bg: '#dbeafe', fg: '#1e40af' },
  L4_LOW_FRICTION: { bg: '#dcfce7', fg: '#166534' },
  NA_UNREACHABLE: { bg: '#f1f5f9', fg: '#475569' },
};

/**
 * Generates a print-ready HTML document for BROKER_TIERS.pdf (rendered via Chrome native Save as PDF).
 */
export function buildBrokerTiersPrintableHtml(audits: BrokerAudit[]): string {
  const tierOrder: AgentTierCode[] = [
    'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN',
    'L1B_GENERAL_ANTI_SCRAPING_TOS',
    'L2_CAPTCHA_GATE',
    'L3_CONDITIONAL_VERIFY',
    'L4_LOW_FRICTION',
    'NA_UNREACHABLE',
  ];

  const classified = audits.map((audit) => {
    const filenameMap = buildFilenameMap(audit);
    const tier = classifyBrokerForDsarAgent(audit, (id) => (id ? filenameMap.get(id) || '' : ''));
    return { audit, tier };
  });

  classified.sort((a, b) => {
    const ordDiff = TIER_METADATA[a.tier.tierCode].order - TIER_METADATA[b.tier.tierCode].order;
    if (ordDiff !== 0) return ordDiff;
    const nameDiff = a.audit.brokerName.localeCompare(b.audit.brokerName);
    if (nameDiff !== 0) return nameDiff;
    return a.audit.primaryDomain.localeCompare(b.audit.primaryDomain);
  });

  const uniqueEntities = new Set(audits.map((a) => a.brokerName || a.primaryDomain)).size;
  const counts = new Map<AgentTierCode, number>();
  for (const code of tierOrder) {
    counts.set(code, classified.filter((c) => c.tier.tierCode === code).length);
  }
  const unreachableCount = counts.get('NA_UNREACHABLE') || 0;
  const analyzedCount = audits.length - unreachableCount;

  const summaryRows = tierOrder
    .map((code) => {
      const meta = TIER_METADATA[code];
      const colors = TIER_PRINT_COLORS[code];
      return `<tr>
        <td><span class="pill" style="background:${colors.bg};color:${colors.fg}">${escapeHtml(meta.title)}</span></td>
        <td class="num"><strong>${counts.get(code) || 0}</strong></td>
        <td>${escapeHtml(meta.description)}</td>
      </tr>`;
    })
    .join('');

  const sections = tierOrder
    .map((code) => {
      const meta = TIER_METADATA[code];
      const colors = TIER_PRINT_COLORS[code];
      const subset = classified.filter((c) => c.tier.tierCode === code);
      const rowsHtml = subset
        .map(
          ({ audit, tier }) => `<tr>
            <td>
              <div class="broker-name">${escapeHtml(audit.brokerName)}</div>
              <div class="domain">${escapeHtml(audit.primaryDomain)}</div>
              <span class="pill" style="background:${colors.bg};color:${colors.fg}">${escapeHtml(tier.tierLabel)}</span>
            </td>
            <td class="note-col">${escapeHtml(tier.note.replace(/`/g, ''))}</td>
          </tr>`,
        )
        .join('');
      return `<section>
        <h2>${escapeHtml(meta.title)} (${subset.length})</h2>
        <p class="tier-desc">${escapeHtml(meta.description)}</p>
        <table>
          <thead><tr><th style="width:29%">Data Broker (Tier)</th><th>Note</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </section>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>BROKER_TIERS</title>
<style>
  @page { size: letter portrait; margin: 12mm 11mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 9.5pt; line-height: 1.4; color: #0f172a; margin: 0; }
  h1 { font-size: 16pt; margin: 0 0 4px 0; }
  .meta { font-size: 8.5pt; color: #475569; margin-bottom: 12px; }
  h2 { font-size: 11.5pt; margin: 16px 0 4px 0; padding-bottom: 4px; border-bottom: 1.5px solid #cbd5e1; break-after: avoid; }
  .tier-desc { font-size: 8.5pt; color: #475569; margin: 0 0 8px 0; break-after: avoid; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; table-layout: fixed; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 1px solid #e2e8f0; padding: 5px 7px; vertical-align: top; text-align: left; word-wrap: break-word; overflow-wrap: anywhere; }
  th { background: #f1f5f9; font-size: 8.5pt; font-weight: 700; color: #334155; }
  .num { text-align: center; width: 56px; }
  .broker-name { font-weight: 700; font-size: 9pt; margin-bottom: 2px; }
  .domain { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 8pt; color: #475569; margin-bottom: 4px; }
  .note-col { font-size: 8.5pt; color: #1e293b; }
  .pill { display: inline-block; padding: 1.5px 6px; border-radius: 999px; font-size: 7.5pt; font-weight: 700; }
</style>
</head>
<body>
  <h1>Data Broker AI DSAR Feasibility Tiers (${audits.length} Domains / ${uniqueEntities} Entities)</h1>
  <div class="meta">Exported UTC: ${new Date().toISOString()} &middot; ${analyzedCount} analyzed active domains + ${unreachableCount} unreachable subdomains<br/>Methodology: 2-round BFS policy discovery (Boolean admission filters + strict 4-tier priority ranking, up to 12 subpages &amp; 3 PDFs/broker), frozen HTML/PDF proofs, and Google Gemini structured analysis.</div>
  <h2>Tier Summary</h2>
  <table>
    <thead><tr><th style="width:36%">Tier</th><th class="num">Domains</th><th>Description</th></tr></thead>
    <tbody>${summaryRows}</tbody>
  </table>
  ${sections}
</body>
</html>`;
}

/**
 * Enriches an audit's analysisRuns with deterministic exported HTML filenames for every evidence quote.
 */
function enrichAuditWithFilenames(audit: BrokerAudit): BrokerAudit {
  const filenameMap = buildFilenameMap(audit);
  return {
    ...audit,
    analysisRuns: audit.analysisRuns.map((run) => ({
      ...run,
      pageAccess: {
        ...run.pageAccess,
        evidence: enrichEvidenceWithFilename(run.pageAccess.evidence, filenameMap),
      },
      dsarAssistance: {
        ...run.dsarAssistance,
        evidence: enrichEvidenceWithFilename(run.dsarAssistance.evidence, filenameMap),
      },
    })),
  };
}

/**
 * Builds a Proof Archive ZIP containing BROKER_TIERS.md and per-broker folders with
 * frozen single-file HTML proofs, archived raw PDF proofs, proof-manifest.json, robots.txt,
 * llms.txt, and analysis.json.
 */
export async function buildProofArchiveZip(
  audits: BrokerAudit[],
  getHtmlByPageId: (pageId: string) => Promise<string | undefined>,
  getPdfBase64ById?: (pdfId: string) => Promise<string | undefined>,
): Promise<Blob> {
  const zip = new JSZip();

  zip.file('BROKER_TIERS.md', buildBrokerTiersMarkdown(audits));

  for (const audit of audits) {
    const tsFolder = audit.createdAtUtc.replace(/[:.]/g, '-');
    const brokerDir = zip.folder(`brokers/${slugify(audit.primaryDomain, 64)}/${tsFolder}`);
    if (!brokerDir) continue;

    const manifestPages: Array<Record<string, unknown>> = [];

    const enrichedAudit = enrichAuditWithFilenames(audit);
    for (let i = 0; i < audit.capturedPages.length; i++) {
      const page = audit.capturedPages[i];
      const htmlFilename = getProofHtmlFilename(page, i);
      const htmlContent = await getHtmlByPageId(page.id);

      if (htmlContent) {
        brokerDir.file(htmlFilename, htmlContent);
      }

      manifestPages.push({
        pageId: page.id,
        role: page.role,
        filename: htmlContent ? htmlFilename : null,
        requestedUrl: page.requestedUrl,
        finalUrl: page.finalUrl,
        pageTitle: page.pageTitle,
        capturedAtUtc: page.capturedAtUtc,
        localTimezoneOffset: page.localTimezoneOffset,
        userAgent: page.userAgent,
        viewport: page.viewport,
        htmlSha256: page.htmlSha256,
        htmlByteLength: page.htmlByteLength,
        captureMethod: page.captureMethod,
        depth: page.depth ?? null,
        discoveredFromUrl: page.discoveredFromUrl ?? null,
        challengeDetected: page.challengeDetected,
        challengeVendor: page.challengeVendor,
        isInterstitialBlock: page.isInterstitialBlock,
        dsarFormCaptcha: page.dsarFormCaptcha,
        dsarPortalVendor: page.dsarPortalVendor,
      });
    }

    const manifestPdfs: Array<Record<string, unknown>> = [];
    for (const pdf of audit.capturedPdfs ?? []) {
      const base64 = getPdfBase64ById ? await getPdfBase64ById(pdf.id) : undefined;
      if (base64) {
        brokerDir.file(pdf.filename, base64, { base64: true });
      }
      manifestPdfs.push({
        pdfId: pdf.id,
        role: pdf.role,
        filename: base64 ? pdf.filename : null,
        url: pdf.url,
        title: pdf.title,
        sourcePageUrl: pdf.sourcePageUrl,
        capturedAtUtc: pdf.capturedAtUtc,
        localTimezoneOffset: pdf.localTimezoneOffset,
        sha256: pdf.sha256,
        byteLength: pdf.byteLength,
      });
    }

    if (audit.robotsTxt?.present) {
      brokerDir.file('robots.txt', audit.robotsTxt.rawText);
    }
    if (audit.llmsTxt?.present) {
      brokerDir.file('llms.txt', audit.llmsTxt.rawText);
    }

    const proofManifest = {
      schemaVersion: '1.0.0',
      auditId: audit.id,
      brokerName: audit.brokerName,
      primaryDomain: audit.primaryDomain,
      entryUrl: audit.entryUrl,
      createdAtUtc: audit.createdAtUtc,
      updatedAtUtc: audit.updatedAtUtc,
      robotsTxt: audit.robotsTxt
        ? {
            url: audit.robotsTxt.url,
            fetchedAtUtc: audit.robotsTxt.fetchedAtUtc,
            present: audit.robotsTxt.present,
            sha256: audit.robotsTxt.sha256,
            blocksAllBots: audit.robotsTxt.blocksAllBots,
            blockedAiBots: audit.robotsTxt.blockedAiBots,
            dsarPathsBlocked: audit.robotsTxt.dsarPathsBlocked,
          }
        : null,
      llmsTxt: audit.llmsTxt
        ? {
            url: audit.llmsTxt.url,
            fetchedAtUtc: audit.llmsTxt.fetchedAtUtc,
            present: audit.llmsTxt.present,
            sha256: audit.llmsTxt.sha256,
          }
        : null,
      pages: manifestPages,
      pdfs: manifestPdfs,
    };

    brokerDir.file('proof-manifest.json', JSON.stringify(proofManifest, null, 2));
    brokerDir.file(
      'analysis.json',
      JSON.stringify(
        {
          auditId: audit.id,
          brokerName: audit.brokerName,
          primaryDomain: audit.primaryDomain,
          status: audit.status,
          attentionReasons: audit.attentionReasons,
          humanOverride: enrichedAudit.humanOverride,
          analysisRuns: enrichedAudit.analysisRuns,
        },
        null,
        2,
      ),
    );
  }

  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
