import { normalizeDomain, normalizeUrl } from '../shared/hash';
import type { DiscoveredLink, DiscoveredPdfLink, PageRole } from '../shared/types';

/**
 * Deterministic Link & Policy PDF Discovery (Boolean Admission Filters + 4-Tier Priority Ranking)
 *
 * Stage 1 — Boolean Admission Filters (pass/drop):
 *   - Valid http/https HTML URL (strips #hash and utm/fbclid/gclid tracking params; excludes static assets).
 *   - Same-language filter (if current page is English, skips non-English locale paths and subdomains).
 *   - Domain & portal scope (same registrable site, whitelisted 3rd-party DSAR portals, or in Depth 2
 *     a non-blacklisted external domain only when BOTH anchor text and URL match a legal/privacy rule).
 *   - Noise exclusions (cookie-only settings/policies, marketing/blog/hiring paths, >110-char anchors).
 *
 * Stage 2 — 4-Tier Priority Ordering (strictly lexicographic, no arbitrary magic weights):
 *   - Tier 1 (Highest): DSAR / Opt-Out / Authorized Agent / Whitelisted 3rd-Party DSAR Portals
 *   - Tier 2:           California / State Privacy Notices & Terms of Service / AI Terms
 *   - Tier 3:           General / Consumer / Product Privacy Policies
 *   - Tier 4 (Lowest):  Legal / Trust Centers, DPA, Subprocessors, Privacy FAQ
 *
 * Tie-breakers within the same priority tier:
 *   1. Whitelisted 3rd-party DSAR portal (for DSAR role), then same-site before off-domain.
 *   2. Dual match (both anchor text AND URL match) before single match.
 *   3. (Depth 1 homepage only) Footer/Nav before main body — disabled in Depth 2.
 *   4. Shorter canonical anchor text before verbose text.
 */

export type PriorityTier = 1 | 2 | 3 | 4;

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
 * External regulatory, opt-out alliance, payment/CDN, browser, and social reference domains
 * frequently linked inside Privacy Policies that must never be crawled as a broker's own policy pages.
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
  'thenai.org',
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
  'akamai.com',
  'paypal.com',
  'klarna.com',
  'stripe.com',
  'recaptcha.net',
  'hcaptcha.com',
  'cookiebot.com',
  'cookielaw.org',
  'iab.com',
  'iabeurope.eu',
];

const NOISE_PATH_PATTERN =
  /\/(blog|blogs|news|press|press-releases|careers|jobs|hire|pricing|demo|request-demo|login|signin|sign-in|signup|sign-up|register|cart|checkout|webinar|webinars|events|investors|podcast|videos|case-studies|customers|partners|integrations|solutions|products|shop|store)\b/i;

const NON_ENGLISH_LOCALE_PATH =
  /^\/(fr|de|es|it|pt|nl|ja|ko|zh|zh-cn|zh-tw|ru|pl|sv|da|fi|no|tr|ar|cs|hu|ro|uk|vi|th|id|he|el|fr-fr|fr-ca|de-de|es-es|es-mx|pt-br|it-it)(\/|$)/i;

const NON_ENGLISH_LOCALE_SUBDOMAIN =
  /^(fr|de|es|it|pt|nl|ja|ko|zh|ru|pl|sv|da|fi|no|tr|ar|cs|hu|ro|uk|vi|th|id|he|el)\./i;

const NON_HTML_ASSET_EXT =
  /\.(jpg|jpeg|png|gif|svg|webp|ico|mp4|mp3|wav|zip|gz|tar|dmg|exe|doc|docx|xls|xlsx|ppt|pptx|csv|json|xml|css|js|woff|woff2|ttf|eot|pdf)$/i;

const COOKIE_ONLY_PATTERN = /cookie[-_\s]?policy|cookie[-_\s]?settings|cookie[-_\s]?preferences/i;

interface RoleMatcher {
  role: PageRole;
  priorityTier: PriorityTier;
  textRe: RegExp;
  urlRe: RegExp;
  excludeRe?: RegExp;
}

// Ordered strictly from Priority Tier 1 (highest) to Tier 4 (lowest)
const ROLE_MATCHERS: RoleMatcher[] = [
  {
    role: 'dsar_page',
    priorityTier: 1,
    textRe:
      /\b(authorized\s+agent|do\s+not\s+sell(\s+or\s+share)?|your\s+privacy\s+choices|opt[\s-]*out|delete\s+my\s+(data|info|information|personal)|remove\s+my(\s+(info|information|data|listing|profile))?|dsar|data\s+subject\s+(access|request|rights)|privacy\s+(request|portal|rights\s+form)|submit\s+a\s+request|request\s+data\s+deletion|exercise\s+your\s+(privacy\s+)?rights)\b/i,
    urlRe:
      /authorized[-_]?agent|do[-_]?not[-_]?sell|donotsell|privacy[-_]?choices|opt[-_]?out|optout|dsar|data[-_]?request|privacy[-_]?request|privacy[-_]?portal|delete|remove|suppress/i,
  },
  {
    role: 'california_privacy_notice',
    priorityTier: 2,
    textRe:
      /\b(california\s+(privacy|consumer|notice|rights)|privacy\s+notice\s+for\s+california|ccpa|cpra|notice\s+at\s+collection|state\s+privacy\s+(notice|rights|addendum|policy)|u\.?s\.?\s+state\s+privacy|supplemental\s+privacy|consumer\s+health\s+data)\b/i,
    urlRe:
      /california[-_]?privacy|privacy\/california|ccpa|cpra|notice[-_]?at[-_]?collection|state[-_]?privacy|us[-_]?state|supplemental[-_]?privacy|consumer[-_]?health/i,
  },
  {
    role: 'terms_of_service',
    priorityTier: 2,
    textRe:
      /\b(terms\s+of\s+(service|use)|terms\s*(?:&|and)\s*conditions|acceptable\s+use(\s+policy)?|user\s+agreement|website\s+terms|legal\s+terms|ai\s+(policy|terms|principles|addendum|notice)|artificial\s+intelligence\s+(policy|terms|principles|addendum)|automated\s+access)\b|^\s*terms\s*$/i,
    urlRe:
      /terms[-_]?of[-_]?(service|use)|terms[-_]?and[-_]?conditions|acceptable[-_]?use|user[-_]?agreement|legal[-_]?terms|ai[-_]?policy|\/(tos|tou|terms)(\b|\/|$)/i,
  },
  {
    role: 'privacy_policy',
    priorityTier: 3,
    textRe:
      /\b(privacy\s+(policy|notice|statement|addendum|center|hub)|consumer\s+privacy|product\s+privacy|platform\s+privacy|data\s+privacy\s+(policy|notice)|services\s+privacy)\b|^\s*privacy\s*$/i,
    urlRe:
      /privacy[-_]?(policy|notice|statement|addendum|center)|consumer[-_]?privacy|platform[-_]?privacy|product[-_]?privacy|\/privacy(\b|\/|$)/i,
    excludeRe: /opt[-_]?out|do[-_]?not[-_]?sell/i,
  },
  {
    role: 'other',
    priorityTier: 4,
    textRe:
      /^\s*(legal|legal\s+(center|hub|notices?|info|policies)|trust\s+center|privacy\s+center)\s*$|\b(legal\s+(center|notices?|hub|policies)|trust\s+center|data\s+processing\s+(addendum|agreement)|\bdpa\b|subprocessors?|privacy\s+faq|rights\s+faq)\b/i,
    urlRe:
      /\/(legal|legal-center|trust-center|privacy-center|dpa|data-processing|privacy-faq)(\b|\/|$)/i,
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

function isExcludedExternalReferenceHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, '');
  return EXCLUDED_EXTERNAL_REFERENCE_HOSTS.some(
    (blocked) => lower === blocked || lower.endsWith(`.${blocked}`),
  );
}

/**
 * Encodes the 4-tier priority tuple strictly lexicographically into a single numeric rank
 * so cross-page queues sort identically by (priorityTier, isPortal, isSameSite, dualMatch,
 * depth1FooterTieBreaker, shorterCanonicalText).
 */
function computeLexicographicRank(params: {
  priorityTier: PriorityTier;
  role: PageRole;
  isKnownDsarPortal: boolean;
  isSameSite: boolean;
  dualMatch: boolean;
  location: 'footer' | 'nav' | 'header' | 'main';
  depth: 1 | 2;
  textLength: number;
}): number {
  const tierBase = (5 - params.priorityTier) * 1000; // Tier 1=4000, Tier 2=3000, Tier 3=2000, Tier 4=1000
  const portalTie = params.role === 'dsar_page' && params.isKnownDsarPortal ? 400 : 0;
  const siteTie = params.isSameSite ? 200 : 0;
  const dualTie = params.dualMatch ? 100 : 0;
  const depth1FooterTie =
    params.depth === 1 && (params.location === 'footer' || params.location === 'nav') ? 50 : 0;
  const canonicalLengthTie = Math.max(0, 40 - Math.min(40, Math.floor(params.textLength / 3)));
  return tierBase + portalTie + siteTie + dualTie + depth1FooterTie + canonicalLengthTie;
}

function discoverByPriorityTiers(
  doc: Document,
  pageUrl: string,
  depth: 1 | 2,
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
  const sourceIsNonEnglish =
    NON_ENGLISH_LOCALE_PATH.test(pagePath) || NON_ENGLISH_LOCALE_SUBDOMAIN.test(pageDomain);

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
      for (const param of [
        'utm_source',
        'utm_medium',
        'utm_campaign',
        'utm_term',
        'utm_content',
        'fbclid',
        'gclid',
      ]) {
        parsed.searchParams.delete(param);
      }
      resolvedUrl = normalizeUrl(parsed.toString());
    } catch {
      continue;
    }

    // Boolean filters: self-link, static asset, non-English locale path or subdomain
    if (resolvedUrl === pageNorm) continue;
    if (NON_HTML_ASSET_EXT.test(parsed.pathname)) continue;

    const linkDomain = normalizeDomain(resolvedUrl);
    if (
      !sourceIsNonEnglish &&
      (NON_ENGLISH_LOCALE_PATH.test(parsed.pathname) ||
        NON_ENGLISH_LOCALE_SUBDOMAIN.test(linkDomain))
    ) {
      continue;
    }

    const linkBaseDomain = getBaseRegistrableDomain(linkDomain);
    const isSameSite = linkBaseDomain === pageBaseDomain;
    const isKnownDsarPortal = KNOWN_DSAR_PORTAL_HOSTS.some(
      (h) => linkDomain === h || linkDomain.endsWith(`.${h}`),
    );

    if (depth === 1 && !isSameSite && !isKnownDsarPortal) continue;
    if (
      depth === 2 &&
      !isSameSite &&
      !isKnownDsarPortal &&
      isExcludedExternalReferenceHost(linkDomain)
    ) {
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

    const combined = `${linkText} ${parsed.pathname}`;
    if (COOKIE_ONLY_PATTERN.test(combined)) continue;
    if (
      NOISE_PATH_PATTERN.test(parsed.pathname) &&
      !/privacy|terms|tos|dsar|opt[-_]?out|ccpa|cpra|agent|acceptable[-_]?use|ai[-_]?policy/i.test(
        combined,
      )
    ) {
      continue;
    }

    const location = getAnchorLocation(anchor);

    let matchedLink: DiscoveredLink | null = null;
    for (const matcher of ROLE_MATCHERS) {
      const textHit = matcher.textRe.test(linkText);
      const urlHit = matcher.urlRe.test(resolvedUrl);
      if (!textHit && !urlHit) continue;
      if (matcher.excludeRe && matcher.excludeRe.test(combined)) continue;

      // Off-domain non-portal links in Depth 2 require BOTH anchor text & URL path match
      if (depth === 2 && !isSameSite && !isKnownDsarPortal && !(textHit && urlHit)) {
        continue;
      }

      const displayText = linkText || resolvedUrl;
      const rank = computeLexicographicRank({
        priorityTier: matcher.priorityTier,
        role: matcher.role,
        isKnownDsarPortal,
        isSameSite,
        dualMatch: textHit && urlHit,
        location,
        depth,
        textLength: displayText.length,
      });

      matchedLink = {
        url: resolvedUrl,
        text: displayText,
        role: matcher.role,
        score: rank,
        location,
        autoSelected: false,
        depth,
        discoveredFromUrl: pageUrl,
      };
      break;
    }

    if (!matchedLink) continue;

    const existing = bestByUrl.get(resolvedUrl);
    if (!existing || matchedLink.score > existing.score) {
      bestByUrl.set(resolvedUrl, matchedLink);
    }
  }

  return Array.from(bestByUrl.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.url.localeCompare(b.url);
  });
}

/**
 * Depth-1 discovery: applies Boolean admission filters + 4-tier priority ranking, then
 * guarantees core role coverage by auto-selecting the top link for each core role (up to maxAutoSelect).
 */
export function discoverPolicyLinks(
  doc: Document,
  pageUrl: string,
  maxAutoSelect = 5,
): DiscoveredLink[] {
  const allCandidates = discoverByPriorityTiers(doc, pageUrl, 1);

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

/**
 * Depth-2 discovery: applies Boolean admission filters + strict 4-tier priority ordering
 * (Tier 1 DSAR/Agent -> Tier 2 CA/State & ToS/AI -> Tier 3 Privacy -> Tier 4 Legal Hub/DPA/FAQ)
 * with no footer/nav boosts.
 */
export function discoverDepth2PolicyLinks(
  doc: Document,
  pageUrl: string,
  maxCandidates = 16,
): DiscoveredLink[] {
  return discoverByPriorityTiers(doc, pageUrl, 2).slice(0, maxCandidates);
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
    if (
      PDF_POLICY_EXCLUDE.test(combined) &&
      !/privacy|ccpa|cpra|agent|dsar|opt[\s_-]*out/i.test(combined)
    ) {
      continue;
    }

    let role: DiscoveredPdfLink['role'] = 'other';
    if (/authorized[\s_-]*agent|auth[\s_-]*agent/i.test(combined)) {
      role = 'authorized_agent_form';
    } else if (
      /dsar|opt[\s_-]*out|delete|deletion|data[\s_-]*request|privacy[\s_-]*request/i.test(combined)
    ) {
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
