import { normalizeDomain, normalizeUrl } from '../shared/hash';
import type { DiscoveredLink, DiscoveredPdfLink, PageRole } from '../shared/types';

const KNOWN_DSAR_PORTAL_HOSTS = [
  'onetrust.com',
  'trustarc.com',
  'truste.com',
  'transcend.io',
  'ketch.com',
  'datagrail.io',
  'osano.com',
  'wirewheel.io',
  'securiti.ai',
];

/**
 * External regulatory, opt-out alliance, browser, and social/reference domains frequently linked
 * inside Privacy Policies that must NEVER be crawled as a broker's own Depth-2 policy pages.
 */
const EXCLUDED_EXTERNAL_REFERENCE_HOSTS = [
  'gov',
  'ca.gov',
  'ftc.gov',
  'oag.ca.gov',
  'cppa.ca.gov',
  'europa.eu',
  'ico.org.uk',
  'globalprivacycontrol.org',
  'allaboutcookies.org',
  'aboutcookies.org',
  'networkadvertising.org',
  'aboutads.info',
  'youradchoices.com',
  'youronlinechoices.eu',
  'youronlinechoices.com',
  'edaa.eu',
  'privacyshield.gov',
  'dataprivacyframework.gov',
  'bbbprograms.org',
  'bbb.org',
  'trustpilot.com',
  'wikipedia.org',
  'google.com',
  'apple.com',
  'microsoft.com',
  'mozilla.org',
  'adobe.com',
  'facebook.com',
  'meta.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'youtube.com',
  'tiktok.com',
  'amazon.com',
  'cloudflare.com',
  'recaptcha.net',
  'hcaptcha.com',
  'cookiebot.com',
  'cookielaw.org',
  'iab.com',
  'iabeurope.eu',
];

const NOISE_PATH_PATTERN =
  /\/(blog|blogs|news|press|press-releases|careers|jobs|pricing|demo|request-demo|login|signin|sign-in|signup|sign-up|register|cart|checkout|webinar|webinars|events|investors|podcast|videos|case-studies|customers|partners|integrations|solutions|products|shop|store)\b/i;

const NON_ENGLISH_LOCALE_PATH =
  /^\/(fr|de|es|it|pt|nl|ja|ko|zh|zh-cn|zh-tw|ru|pl|sv|da|fi|no|tr|ar|cs|hu|ro|uk|vi|th|id|he|el|fr-fr|fr-ca|de-de|es-es|es-mx|pt-br|it-it)(\/|$)/i;

const NON_HTML_ASSET_EXT =
  /\.(jpg|jpeg|png|gif|svg|webp|ico|mp4|mp3|wav|zip|gz|tar|dmg|exe|doc|docx|xls|xlsx|ppt|pptx|csv|json|xml|css|js|woff|woff2|ttf|eot|pdf)$/i;

interface RoleRule {
  role: PageRole;
  textPatterns: Array<{ re: RegExp; weight: number }>;
  urlPatterns: Array<{ re: RegExp; weight: number }>;
  negativePatterns?: RegExp[];
}

const ROLE_RULES: RoleRule[] = [
  {
    role: 'california_privacy_notice',
    textPatterns: [
      { re: /\bcalifornia\s+(privacy|consumer|notice|rights)\b/i, weight: 45 },
      { re: /\bccpa\b|\bcpra\b/i, weight: 38 },
      { re: /\bnotice\s+at\s+collection\b/i, weight: 40 },
      { re: /\bstate\s+privacy\s+(notice|rights|addendum)\b/i, weight: 35 },
      { re: /\bprivacy\s+notice\s+for\s+california\b/i, weight: 45 },
    ],
    urlPatterns: [
      { re: /california[-_]?privacy|ccpa|cpra|notice[-_]?at[-_]?collection|state[-_]?privacy/i, weight: 42 },
    ],
  },
  {
    role: 'dsar_page',
    textPatterns: [
      { re: /\bdo\s+not\s+sell(\s+or\s+share)?\b/i, weight: 50 },
      { re: /\byour\s+privacy\s+choices\b/i, weight: 46 },
      { re: /\bopt[\s-]*out\b/i, weight: 44 },
      { re: /\bdelete\s+my\s+(data|info|information|personal)\b/i, weight: 48 },
      { re: /\bremove\s+my\s+(info|information|data|listing|profile)\b/i, weight: 48 },
      { re: /\bdsar\b|\bdata\s+subject\s+(access|request)\b/i, weight: 50 },
      { re: /\bprivacy\s+request\b|\bexercise\s+your\s+(privacy\s+)?rights\b/i, weight: 42 },
      { re: /\bsubmit\s+a\s+request\b|\brequest\s+data\s+deletion\b/i, weight: 40 },
      { re: /\bauthorized\s+agent\b/i, weight: 38 },
    ],
    urlPatterns: [
      { re: /opt[-_]?out|do[-_]?not[-_]?sell|donotsell|dsar|privacy[-_]?choices|privacy[-_]?request|data[-_]?request|delete|remove|suppress/i, weight: 44 },
    ],
    negativePatterns: [/cookie[-_]?policy|cookie[-_]?settings/i],
  },
  {
    role: 'privacy_policy',
    textPatterns: [
      { re: /^\s*privacy\s+policy\s*$/i, weight: 55 },
      { re: /^\s*privacy\s+notice\s*$/i, weight: 52 },
      { re: /\bprivacy\s+(policy|notice|statement)\b/i, weight: 44 },
      { re: /^\s*privacy\s*$/i, weight: 32 },
    ],
    urlPatterns: [
      { re: /\/privacy[-_]?policy(\b|\/|$)/i, weight: 50 },
      { re: /\/privacy[-_]?notice(\b|\/|$)/i, weight: 46 },
      { re: /\/privacy(\b|\/|$)/i, weight: 36 },
    ],
    negativePatterns: [/california|ccpa|cpra|cookie|opt[-_]?out|do[-_]?not[-_]?sell/i],
  },
  {
    role: 'terms_of_service',
    textPatterns: [
      { re: /^\s*terms\s+of\s+(service|use)\s*$/i, weight: 55 },
      { re: /\bterms\s+of\s+(service|use)\b/i, weight: 46 },
      { re: /\bterms\s*(?:&|and)\s*conditions\b/i, weight: 44 },
      { re: /\bacceptable\s+use\s+policy\b/i, weight: 40 },
      { re: /\buser\s+agreement\b|\blegal\s+terms\b/i, weight: 36 },
      { re: /^\s*terms\s*$/i, weight: 30 },
    ],
    urlPatterns: [
      { re: /\/terms[-_]?of[-_]?(service|use)/i, weight: 50 },
      { re: /\/terms[-_]?and[-_]?conditions/i, weight: 46 },
      { re: /\/(tos|tou|terms|legal[-_]?terms|acceptable[-_]?use)(\b|\/|$)/i, weight: 40 },
    ],
  },
  {
    role: 'other',
    textPatterns: [
      { re: /^\s*(legal|legal\s+(center|hub|notices?|info)|trust\s+center|privacy\s+center)\s*$/i, weight: 44 },
      { re: /\b(ai|artificial\s+intelligence)\s+(policy|terms|principles|addendum|notice)\b/i, weight: 48 },
      { re: /\bdata\s+processing\s+(addendum|agreement)\b|\bdpa\b/i, weight: 36 },
      { re: /\bconsumer\s+health\s+data\s+privacy\b/i, weight: 38 },
      { re: /\bsupplemental\s+privacy\b|\bprivacy\s+addendum\b/i, weight: 42 },
    ],
    urlPatterns: [
      { re: /\/(legal|legal-center|trust-center|privacy-center|ai-policy|acceptable-use|consumer-health-privacy)(\b|\/|$)/i, weight: 38 },
    ],
  },
];

function getAnchorLocation(el: Element): 'footer' | 'nav' | 'header' | 'main' {
  if (el.closest('footer, [role="contentinfo"], [id*="footer" i], [class*="footer" i]')) {
    return 'footer';
  }
  if (el.closest('nav, [role="navigation"]')) {
    return 'nav';
  }
  if (el.closest('header, [role="banner"]')) {
    return 'header';
  }
  return 'main';
}

function getBaseRegistrableDomain(hostname: string): string {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  return parts.slice(-2).join('.');
}

/**
 * Scans links on a page and scores candidates for Privacy Policy, Terms of Service,
 * DSAR / Opt-Out, and California / State Privacy Notice.
 * Automatically selects the highest-scoring link for each category (up to maxAutoSelect).
 */
export function discoverPolicyLinks(
  doc: Document,
  pageUrl: string,
  maxAutoSelect = 4,
): DiscoveredLink[] {
  const pageDomain = normalizeDomain(pageUrl);
  const pageBaseDomain = getBaseRegistrableDomain(pageDomain);
  const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'));

  const bestByUrl = new Map<string, DiscoveredLink>();

  for (const anchor of anchors) {
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:')
    ) {
      continue;
    }

    let resolvedUrl: string;
    try {
      const parsed = new URL(rawHref, pageUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      parsed.hash = '';
      resolvedUrl = normalizeUrl(parsed.toString());
    } catch {
      continue;
    }

    const linkText = (
      anchor.innerText ||
      anchor.textContent ||
      anchor.getAttribute('aria-label') ||
      anchor.getAttribute('title') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!linkText && !/privacy|terms|tos|opt[-_]?out|dsar|ccpa|delete/i.test(resolvedUrl)) {
      continue;
    }

    const linkDomain = normalizeDomain(resolvedUrl);
    const linkBaseDomain = getBaseRegistrableDomain(linkDomain);
    const isSameSite = linkBaseDomain === pageBaseDomain;
    const isKnownDsarPortal = KNOWN_DSAR_PORTAL_HOSTS.some(
      (h) => linkDomain === h || linkDomain.endsWith(`.${h}`),
    );

    // Skip unrelated third-party outbound links unless they are known DSAR/privacy portals
    if (!isSameSite && !isKnownDsarPortal) {
      continue;
    }

    const location = getAnchorLocation(anchor);
    const locationBoost =
      location === 'footer' ? 18 : location === 'nav' ? 10 : location === 'header' ? 8 : 2;

    let bestRole: PageRole | null = null;
    let bestScore = 0;

    for (const rule of ROLE_RULES) {
      let score = 0;
      for (const tp of rule.textPatterns) {
        if (tp.re.test(linkText)) {
          score = Math.max(score, tp.weight);
        }
      }
      for (const up of rule.urlPatterns) {
        if (up.re.test(resolvedUrl)) {
          score += up.weight;
          break;
        }
      }

      if (score === 0) continue;

      if (rule.negativePatterns?.some((neg) => neg.test(linkText) || neg.test(resolvedUrl))) {
        score -= 22;
      }

      if (isSameSite) score += 10;
      if (rule.role === 'dsar_page' && isKnownDsarPortal) score += 28;
      score += locationBoost;

      // Penalize very long promotional anchor text
      if (linkText.length > 80) score -= 12;

      if (score > bestScore) {
        bestScore = score;
        bestRole = rule.role;
      }
    }

    if (!bestRole || bestScore < 35) continue;

    const existing = bestByUrl.get(resolvedUrl);
    if (!existing || bestScore > existing.score) {
      bestByUrl.set(resolvedUrl, {
        url: resolvedUrl,
        text: linkText || resolvedUrl,
        role: bestRole,
        score: bestScore,
        location,
        autoSelected: false,
        depth: 1,
        discoveredFromUrl: pageUrl,
      });
    }
  }

  const allCandidates = Array.from(bestByUrl.values()).sort((a, b) => b.score - a.score);

  // Auto-select top candidate for each core role in priority order (Depth-1)
  const roleOrder: PageRole[] = [
    'privacy_policy',
    'terms_of_service',
    'dsar_page',
    'california_privacy_notice',
    'other',
  ];

  let selectedCount = 0;
  const selectedUrls = new Set<string>();

  for (const role of roleOrder) {
    if (selectedCount >= maxAutoSelect) break;
    const match = allCandidates.find((c) => c.role === role && !selectedUrls.has(c.url));
    if (match) {
      match.autoSelected = true;
      selectedUrls.add(match.url);
      selectedCount++;
    }
  }

  return allCandidates.slice(0, 20);
}

function isExcludedExternalReferenceHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '');
  return EXCLUDED_EXTERNAL_REFERENCE_HOSTS.some(
    (blocked) => lower === blocked || lower.endsWith(`.${blocked}`),
  );
}

const DEPTH2_RULES: Array<{
  role: PageRole;
  textRe: RegExp;
  urlRe: RegExp;
  weight: number;
}> = [
  {
    role: 'dsar_page',
    textRe:
      /\b(authorized\s+agent|do\s+not\s+sell|your\s+privacy\s+choices|opt[\s-]*out|delete\s+my\s+(data|info|information)|remove\s+my|dsar|data\s+subject\s+(access|request|rights)|privacy\s+(request|portal|rights\s+form)|submit\s+a\s+request|exercise\s+your\s+rights)\b/i,
    urlRe:
      /authorized[-_]?agent|do[-_]?not[-_]?sell|donotsell|privacy[-_]?choices|opt[-_]?out|optout|dsar|data[-_]?request|privacy[-_]?request|privacy[-_]?portal|delete|remove|suppress/i,
    weight: 60,
  },
  {
    role: 'california_privacy_notice',
    textRe:
      /\b(california\s+(privacy|consumer|notice|rights)|ccpa|cpra|notice\s+at\s+collection|state\s+privacy\s+(notice|rights|addendum|policy)|u\.?s\.?\s+state\s+privacy|supplemental\s+privacy|consumer\s+health\s+data)\b/i,
    urlRe:
      /california[-_]?privacy|ccpa|cpra|notice[-_]?at[-_]?collection|state[-_]?privacy|us[-_]?state|supplemental[-_]?privacy|consumer[-_]?health/i,
    weight: 54,
  },
  {
    role: 'terms_of_service',
    textRe:
      /\b(terms\s+of\s+(service|use)|terms\s*(?:&|and)\s*conditions|acceptable\s+use|user\s+agreement|website\s+terms|legal\s+terms|ai\s+(policy|terms|addendum)|automated\s+access)\b/i,
    urlRe:
      /terms[-_]?of[-_]?(service|use)|terms[-_]?and[-_]?conditions|acceptable[-_]?use|user[-_]?agreement|ai[-_]?policy|\/(tos|tou|terms)(\b|\/|$)/i,
    weight: 52,
  },
  {
    role: 'privacy_policy',
    textRe:
      /\b(privacy\s+(policy|notice|statement|addendum|center|hub)|consumer\s+privacy|product\s+privacy|platform\s+privacy|data\s+privacy\s+(policy|notice)|services\s+privacy)\b/i,
    urlRe:
      /privacy[-_]?(policy|notice|statement|addendum|center)|consumer[-_]?privacy|platform[-_]?privacy|product[-_]?privacy|\/privacy(\b|\/|$)/i,
    weight: 48,
  },
  {
    role: 'other',
    textRe:
      /\b(legal\s+(center|notices?|hub|policies)|trust\s+center|data\s+processing\s+(addendum|agreement)|subprocessors?|privacy\s+faq|rights\s+faq)\b/i,
    urlRe: /\/(legal|legal-center|trust-center|dpa|data-processing|privacy-faq)(\b|\/|$)/i,
    weight: 38,
  },
];

/**
 * Extracts high-relevance Depth-2 HTML links from a captured Depth-1 policy/legal/DSAR page,
 * aggressively filtering out external regulatory/opt-out-alliance links, non-English locale duplicates,
 * marketing/blog noise, and non-HTML assets.
 */
export function discoverDepth2PolicyLinks(
  doc: Document,
  pageUrl: string,
  maxCandidates = 16,
): DiscoveredLink[] {
  const pageNorm = normalizeUrl(pageUrl);
  const pageDomain = normalizeDomain(pageUrl);
  const pageBaseDomain = getBaseRegistrableDomain(pageDomain);
  let pagePath = '/';
  try {
    pagePath = new URL(pageNorm).pathname;
  } catch {
    // ignore
  }
  const sourceIsNonEnglishLocale = NON_ENGLISH_LOCALE_PATH.test(pagePath);

  const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'));
  const bestByUrl = new Map<string, DiscoveredLink>();

  for (const anchor of anchors) {
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:')
    ) {
      continue;
    }

    let parsed: URL;
    let resolvedUrl: string;
    try {
      parsed = new URL(rawHref, pageUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      parsed.hash = '';
      // Strip common analytics tracking params to avoid duplicate captures
      for (const param of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid']) {
        parsed.searchParams.delete(param);
      }
      resolvedUrl = normalizeUrl(parsed.toString());
    } catch {
      continue;
    }

    if (resolvedUrl === pageNorm) continue;
    if (NON_HTML_ASSET_EXT.test(parsed.pathname)) continue;
    if (!sourceIsNonEnglishLocale && NON_ENGLISH_LOCALE_PATH.test(parsed.pathname)) continue;

    const linkDomain = normalizeDomain(resolvedUrl);
    const linkBaseDomain = getBaseRegistrableDomain(linkDomain);
    const isSameSite = linkBaseDomain === pageBaseDomain;
    const isKnownDsarPortal = KNOWN_DSAR_PORTAL_HOSTS.some(
      (h) => linkDomain === h || linkDomain.endsWith(`.${h}`),
    );

    if (!isSameSite && !isKnownDsarPortal && isExcludedExternalReferenceHost(linkDomain)) {
      continue;
    }

    const linkText = (
      anchor.innerText ||
      anchor.textContent ||
      anchor.getAttribute('aria-label') ||
      anchor.getAttribute('title') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (linkText.length > 110) continue;

    // Skip obvious marketing/noise URLs unless link text explicitly signals legal/privacy/DSAR
    const combinedCheck = `${linkText} ${parsed.pathname}`;
    if (
      NOISE_PATH_PATTERN.test(parsed.pathname) &&
      !/privacy|terms|tos|dsar|opt[-_]?out|ccpa|cpra|agent|acceptable[-_]?use|ai[-_]?policy/i.test(combinedCheck)
    ) {
      continue;
    }
    if (/cookie[-_]?policy|cookie[-_]?settings|cookie[-_]?preferences/i.test(combinedCheck)) {
      continue;
    }

    let bestRole: PageRole | null = null;
    let bestScore = 0;

    for (const rule of DEPTH2_RULES) {
      const textHit = rule.textRe.test(linkText);
      const urlHit = rule.urlRe.test(resolvedUrl);
      if (!textHit && !urlHit) continue;

      // For off-domain links (e.g., parent company legal hub), require BOTH strong text & URL match or known DSAR portal
      if (!isSameSite && !isKnownDsarPortal && !(textHit && urlHit)) {
        continue;
      }

      let score = rule.weight;
      if (textHit && urlHit) score += 20;
      if (isSameSite) score += 12;
      if (rule.role === 'dsar_page' && isKnownDsarPortal) score += 28;

      const loc = getAnchorLocation(anchor);
      // Inside a Depth-1 policy document, links in main body or nav/footer are all meaningful
      if (loc === 'main') score += 8;
      else if (loc === 'footer') score += 6;

      if (score > bestScore) {
        bestScore = score;
        bestRole = rule.role;
      }
    }

    if (!bestRole || bestScore < 48) continue;

    const existing = bestByUrl.get(resolvedUrl);
    if (!existing || bestScore > existing.score) {
      bestByUrl.set(resolvedUrl, {
        url: resolvedUrl,
        text: linkText || resolvedUrl,
        role: bestRole,
        score: bestScore,
        location: getAnchorLocation(anchor),
        autoSelected: false,
        depth: 2,
        discoveredFromUrl: pageUrl,
      });
    }
  }

  return Array.from(bestByUrl.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCandidates);
}

const PDF_POLICY_INCLUDE =
  /\b(privacy|terms|tos|tou|dsar|opt[\s_-]*out|authorized[\s_-]*agent|auth[\s_-]*agent|ccpa|cpra|delete|deletion|data[\s_-]*subject|notice[\s_-]*at[\s_-]*collection|acceptable[\s_-]*use|consumer[\s_-]*rights)\b/i;

const PDF_POLICY_EXCLUDE =
  /\b(supplier|purchase[\s_-]*order|brochure|whitepaper|case[\s_-]*study|datasheet|press[\s_-]*release|annual[\s_-]*report|media[\s_-]*kit|advertiser|publisher)\b/i;

/**
 * Discovers policy, terms, DSAR, and authorized-agent PDF links embedded on a page (for Depth-2 archiving).
 */
export function discoverPolicyPdfLinks(doc: Document, pageUrl: string): DiscoveredPdfLink[] {
  const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'));
  const seen = new Set<string>();
  const results: DiscoveredPdfLink[] = [];

  for (const anchor of anchors) {
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) continue;

    let resolvedUrl: string;
    try {
      const parsed = new URL(rawHref, pageUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!/\.pdf$/i.test(parsed.pathname)) continue;
      parsed.hash = '';
      resolvedUrl = normalizeUrl(parsed.toString());
    } catch {
      continue;
    }

    if (seen.has(resolvedUrl)) continue;

    const text = (
      anchor.innerText ||
      anchor.textContent ||
      anchor.getAttribute('aria-label') ||
      anchor.getAttribute('title') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim();

    const combined = `${text} ${decodeURIComponent(resolvedUrl)}`;
    if (!PDF_POLICY_INCLUDE.test(combined)) continue;
    if (PDF_POLICY_EXCLUDE.test(combined) && !/privacy|ccpa|cpra|agent|dsar|opt[\s_-]*out/i.test(combined)) {
      continue;
    }

    let role: DiscoveredPdfLink['role'] = 'other';
    if (/authorized[\s_-]*agent|auth[\s_-]*agent/i.test(combined)) {
      role = 'authorized_agent_form';
    } else if (/dsar|opt[\s_-]*out|delete|deletion|data[\s_-]*request|privacy[\s_-]*request/i.test(combined)) {
      role = 'dsar_page';
    } else if (/terms|tos|tou|acceptable[\s_-]*use/i.test(combined)) {
      role = 'terms_of_service';
    } else if (/privacy|ccpa|cpra|notice/i.test(combined)) {
      role = 'privacy_policy';
    }

    seen.add(resolvedUrl);
    results.push({
      url: resolvedUrl,
      text: text || resolvedUrl.split('/').pop() || 'Policy PDF',
      sourcePageUrl: pageUrl,
      role,
    });
  }

  return results.slice(0, 6);
}
