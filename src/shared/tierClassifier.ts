import { getLatestAnalysisRun } from './auditHelpers';
import type { BrokerAudit, EvidenceQuote } from './types';

export type AgentTierCode =
  | 'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN'
  | 'L1B_GENERAL_ANTI_SCRAPING_TOS'
  | 'L2_CAPTCHA_GATE'
  | 'L3_CONDITIONAL_VERIFY'
  | 'L4_LOW_FRICTION'
  | 'NA_UNREACHABLE';

export interface BrokerTierResult {
  tierCode: AgentTierCode;
  tierLabel: string;
  note: string;
  primaryEvidence?: EvidenceQuote;
}

export const TIER_METADATA: Record<
  AgentTierCode,
  { order: number; label: string; title: string; description: string }
> = {
  L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN: {
    order: 0,
    label: 'L1a: Bans AI Agents / Auto-DSAR',
    title: 'L1a: Explicitly Bans AI Agents / Live-User Automation / Auto-DSAR',
    description:
      'Explicitly prohibits automated/bulk DSAR form submissions, or explicitly bans AI agents, LLMs, or software taking the place of a live user on the website. Agent must use Read-Only Guidance or sanctioned email/GPC channels only.',
  },
  L1B_GENERAL_ANTI_SCRAPING_TOS: {
    order: 1,
    label: 'L1b: Anti-Scraping ToS',
    title: 'L1b: General Anti-Scraping / Automated Access ToS Prohibition',
    description:
      'Terms of Service contain a broad anti-scraping/bot prohibition without specifically naming consumer AI assistants or DSAR forms. Recommend Read-Only Guidance or conservative user-triggered assist.',
  },
  L2_CAPTCHA_GATE: {
    order: 2,
    label: 'L2: CAPTCHA / Gate',
    title: 'L2: Human Handoff Required (CAPTCHA / Bot Gate)',
    description:
      'No blanket policy ban, but DSAR workflow or site access is gated by inline CAPTCHA (reCAPTCHA / Turnstile) or Cloudflare verification. Requires Human-in-the-Loop handoff.',
  },
  L3_CONDITIONAL_VERIFY: {
    order: 3,
    label: 'L3: Conditional / Verify',
    title: 'L3: Conditional / Verification Required (No CAPTCHA)',
    description:
      'No CAPTCHA detected, but imposes conditional ToS / robots.txt DSAR blocks or requires signed written permission, power of attorney, or direct consumer identity verification.',
  },
  L4_LOW_FRICTION: {
    order: 4,
    label: 'L4: Low Friction',
    title: 'L4: Low-Friction / Automation-Friendly',
    description:
      'No stated automation prohibition, no CAPTCHA or bot gate, and no signed-authorization paperwork detected.',
  },
  NA_UNREACHABLE: {
    order: 5,
    label: 'N/A: Unreachable',
    title: 'N/A: Unreachable Subdomain',
    description:
      'Listed in source registry CSV but could not be loaded during both automated capture and manual verification.',
  },
};

const LIVE_USER_REPLACEMENT_PATTERN =
  /takes your place as a live user|acting on behalf of a live user|impersonat\w*\s+a\s+live\s+user/i;

/**
 * Classifies an audited Data Broker into an actionable AI DSAR Agent feasibility tier (L1a -> L4 / N/A)
 * and builds a concise English summary note with policy, technical barrier, and proof details.
 */
export function classifyBrokerForDsarAgent(
  audit: BrokerAudit,
  proofFilenameResolver?: (pageId?: string) => string,
): BrokerTierResult {
  const run = getLatestAnalysisRun(audit);
  if (!run) {
    return {
      tierCode: 'NA_UNREACHABLE',
      tierLabel: TIER_METADATA.NA_UNREACHABLE.label,
      note: 'Entry URL failed to load (unreachable secondary subdomain; see AUDIT_NOTES.md).',
    };
  }

  const pa = run.pageAccess;
  const dsar = run.dsarAssistance;
  const paSt = audit.humanOverride.pageAccessStatusOverride || pa.status;
  const adp = dsar.automatedDsarSubmissionProhibited;
  const aa = dsar.authorizedAgentAllowed;
  const aaReqs = (dsar.authorizedAgentRequirements || []).map((r) => r.toLowerCase().trim());
  const gpc = dsar.gpcRecognized;

  const hasCaptcha = Boolean(audit.dsarFormCaptcha);
  const captchaVendor = hasCaptcha ? audit.dsarFormCaptchaVendor : 'none';
  const hasCfGate = audit.accessChallengeVendor !== 'none';
  const portal = audit.dsarPortalVendor;
  const hasRobotsDsar =
    Boolean(audit.robotsTxt?.dsarPathsBlocked?.length) &&
    audit.primaryDomain !== 'sharethrough.com';
  const hasDocFriction = aaReqs.some((r) =>
    [
      'signed_written_permission',
      'power_of_attorney',
      'notarization',
      'direct_consumer_verification',
      'agent_business_registration',
    ].includes(r),
  );

  const paQuoteBlob = `${pa.summary} ${(pa.evidence || []).map((e) => e.verbatimQuote).join(' ')}`;
  const explicitlyBansLiveUserOrAiAgent =
    (paSt === 'explicitly_prohibited' && pa.userSideAssistantAddressed) ||
    (pa.userSideAssistantAddressed &&
      paSt !== 'explicitly_allowed' &&
      LIVE_USER_REPLACEMENT_PATTERN.test(paQuoteBlob));

  let tierCode: AgentTierCode;
  if (adp === 'yes' || explicitlyBansLiveUserOrAiAgent) {
    tierCode = 'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN';
  } else if (paSt === 'explicitly_prohibited') {
    tierCode = 'L1B_GENERAL_ANTI_SCRAPING_TOS';
  } else if (hasCaptcha || hasCfGate) {
    tierCode = 'L2_CAPTCHA_GATE';
  } else if (
    adp === 'ambiguous' ||
    hasRobotsDsar ||
    paSt === 'allowed_with_conditions' ||
    hasDocFriction
  ) {
    tierCode = 'L3_CONDITIONAL_VERIFY';
  } else {
    tierCode = 'L4_LOW_FRICTION';
  }

  // Pick most informative evidence citation
  const evPool: EvidenceQuote[] = [];
  if (adp === 'yes' || adp === 'ambiguous') evPool.push(...dsar.evidence);
  if (paSt === 'explicitly_prohibited' || pa.userSideAssistantAddressed) evPool.push(...pa.evidence);
  evPool.push(...dsar.evidence, ...pa.evidence);
  const primaryEvidence = evPool[0];

  const parts: string[] = [];
  if (audit.primaryDomain === 'sharethrough.com') {
    parts.push('Acquired/rebranded to Equativ (equativ.com); audited Equativ policies.');
  }
  if (adp === 'yes') {
    parts.push('Explicitly restricts/prohibits automated or bulk third-party DSAR form submissions.');
  } else if (adp === 'ambiguous') {
    parts.push('Ambiguous restriction or separate channel required for bulk/org DSAR submissions.');
  }

  if (explicitlyBansLiveUserOrAiAgent) {
    parts.push('ToS explicitly bans AI agents, LLMs, or software acting in place of a live user.');
  } else if (paSt === 'explicitly_prohibited') {
    parts.push('General anti-scraping/bot ToS prohibition (does not specifically mention consumer AI assistants).');
  } else if (paSt === 'allowed_with_conditions') {
    parts.push(
      pa.userSideAssistantAddressed
        ? 'Conditional AI/assistant/extension terms apply.'
        : 'Conditional automated access rules (ToS/robots.txt).',
    );
  } else if (paSt === 'explicitly_allowed') {
    parts.push('Page access explicitly allowed (robots.txt/llms.txt).');
  } else {
    parts.push('Page access silent/ambiguous on AI/automation.');
  }

  if (aa === 'yes' || aa === 'conditional') {
    parts.push(
      `Authorized Agent: ${aa} (${aaReqs.slice(0, 3).join(', ') || 'standard verification'}).`,
    );
  } else {
    parts.push('Authorized Agent not mentioned.');
  }

  const tech: string[] = [];
  if (hasCaptcha) tech.push(`CAPTCHA: ${captchaVendor}`);
  if (hasCfGate) tech.push(`Bot Gate: ${audit.accessChallengeVendor}`);
  if (portal !== 'none') tech.push(`Portal: ${portal}`);
  if (gpc === 'yes') tech.push('GPC: yes');
  if (hasRobotsDsar && audit.robotsTxt?.dsarPathsBlocked?.length) {
    tech.push(`robots.txt blocks ${audit.robotsTxt.dsarPathsBlocked.join(', ')}`);
  }
  if (audit.llmsTxt?.present) tech.push('llms.txt');
  if (tech.length > 0) {
    parts.push(`[${tech.join(' | ')}]`);
  }

  if (primaryEvidence) {
    const file =
      proofFilenameResolver?.(primaryEvidence.matchedPageId) ||
      primaryEvidence.matchedHtmlFilename ||
      '';
    const section = primaryEvidence.matchedHeading || primaryEvidence.section || '';
    const sha = primaryEvidence.matchedHtmlSha256?.slice(0, 12) || '';
    if (file) {
      parts.push(
        `Proof: ${file}${section ? ` (${section})` : ''}${sha ? ` [${sha}]` : ''}`,
      );
    }
  }

  return {
    tierCode,
    tierLabel: TIER_METADATA[tierCode].label,
    note: parts.join(' '),
    primaryEvidence,
  };
}
