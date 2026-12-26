import type { ChallengeVendor, DsarPortalVendor } from '../shared/types';

export interface ChallengeAndVendorSignals {
  challengeDetected: boolean;
  challengeVendor: ChallengeVendor;
  isInterstitialBlock: boolean;
  dsarFormCaptcha: boolean;
  dsarFormCaptchaVendor: ChallengeVendor;
  dsarPortalVendor: DsarPortalVendor;
}

const DSAR_PORTAL_SIGNATURES: Array<{ vendor: DsarPortalVendor; patterns: RegExp[] }> = [
  {
    vendor: 'onetrust',
    patterns: [/onetrust\.com/i, /privacyportal[\w-]*\.onetrust/i, /optanon/i, /ot-sdk/i],
  },
  {
    vendor: 'trustarc',
    patterns: [/trustarc\.com/i, /truste\.com/i, /submit-irm\.trustarc/i],
  },
  {
    vendor: 'transcend',
    patterns: [/transcend\.io/i, /privacy\.transcend/i],
  },
  {
    vendor: 'ketch',
    patterns: [/ketch\.com/i, /ketchcdn\.com/i],
  },
  {
    vendor: 'datagrail',
    patterns: [/datagrail\.io/i],
  },
  {
    vendor: 'osano',
    patterns: [/osano\.com/i],
  },
  {
    vendor: 'wirewheel',
    patterns: [/wirewheel\.io/i],
  },
  {
    vendor: 'securiti',
    patterns: [/securiti\.ai/i],
  },
];

/**
 * Inspects a live DOM Document for:
 * 1) Full-page anti-bot interstitial challenges (Cloudflare, PerimeterX, DataDome, Akamai, etc.)
 * 2) Inline CAPTCHA widgets inside loaded pages/forms (reCAPTCHA, hCaptcha, Turnstile, Arkose)
 * 3) Third-party DSAR portal vendors (OneTrust, TrustArc, Transcend, etc.)
 *
 * This module is strictly observational and never interacts with or bypasses any challenge.
 */
export function detectChallengesAndVendors(
  doc: Document,
  url: string,
  extractedWordCount: number,
): ChallengeAndVendorSignals {
  const title = (doc.title || '').toLowerCase();
  const bodyText = (doc.body?.innerText || doc.body?.textContent || '').toLowerCase();
  const htmlSample = (doc.documentElement?.innerHTML || '').slice(0, 120000).toLowerCase();

  // Collect URLs from iframes and scripts for vendor/CAPTCHA fingerprinting
  const iframeSrcs = Array.from(doc.querySelectorAll('iframe'))
    .map((el) => (el.getAttribute('src') || '').toLowerCase())
    .filter(Boolean);
  const scriptSrcs = Array.from(doc.querySelectorAll('script[src]'))
    .map((el) => (el.getAttribute('src') || '').toLowerCase())
    .filter(Boolean);
  const resourceUrls = [url.toLowerCase(), ...iframeSrcs, ...scriptSrcs].join('\n');

  // 1. Detect third-party DSAR portal vendor
  let dsarPortalVendor: DsarPortalVendor = 'none';
  for (const sig of DSAR_PORTAL_SIGNATURES) {
    if (sig.patterns.some((re) => re.test(resourceUrls))) {
      dsarPortalVendor = sig.vendor;
      break;
    }
  }

  // 2. Detect interstitial bot gates (full-page blocks where real content is not loaded)
  const isShortPage = extractedWordCount < 220;

  const hasCloudflareInterstitial =
    title.includes('just a moment') ||
    title.includes('attention required') ||
    Boolean(doc.querySelector('#challenge-running, #cf-challenge-running, #challenge-stage, .cf-browser-verification')) ||
    (isShortPage &&
      (bodyText.includes('checking your browser before accessing') ||
        bodyText.includes('verify you are human by completing the action below') ||
        bodyText.includes('enable javascript and cookies to continue')) &&
      (htmlSample.includes('cloudflare') || resourceUrls.includes('challenges.cloudflare.com')));

  const hasPerimeterXInterstitial =
    Boolean(doc.querySelector('#px-captcha, [id*="px-captcha"]')) ||
    (isShortPage &&
      (bodyText.includes('press & hold') || bodyText.includes('access to this page has been denied')) &&
      (htmlSample.includes('perimeterx') || htmlSample.includes('_px')));

  const hasDataDomeInterstitial =
    iframeSrcs.some((src) => src.includes('captcha-delivery.com') || src.includes('datadome')) ||
    (isShortPage && htmlSample.includes('datadome'));

  const hasAkamaiInterstitial =
    isShortPage &&
    (title.includes('access denied') || bodyText.includes('access denied')) &&
    (bodyText.includes('you don\'t have permission to access') || htmlSample.includes('errors.edgesuite.net'));

  const hasGenericInterstitial =
    isShortPage &&
    (title.includes('access denied') ||
      title.includes('verify you are human') ||
      title.includes('are you a robot') ||
      bodyText.includes('please verify you are a human') ||
      bodyText.includes('unusual traffic from your computer network'));

  let challengeDetected = false;
  let challengeVendor: ChallengeVendor = 'none';
  let isInterstitialBlock = false;

  if (hasCloudflareInterstitial) {
    challengeDetected = true;
    challengeVendor = 'cloudflare';
    isInterstitialBlock = true;
  } else if (hasPerimeterXInterstitial) {
    challengeDetected = true;
    challengeVendor = 'perimeterx';
    isInterstitialBlock = true;
  } else if (hasDataDomeInterstitial) {
    challengeDetected = true;
    challengeVendor = 'datadome';
    isInterstitialBlock = true;
  } else if (hasAkamaiInterstitial) {
    challengeDetected = true;
    challengeVendor = 'akamai';
    isInterstitialBlock = true;
  } else if (hasGenericInterstitial) {
    challengeDetected = true;
    challengeVendor = 'unknown';
    isInterstitialBlock = true;
  }

  // 3. Detect inline form CAPTCHA widgets (even when page loaded normally)
  let dsarFormCaptcha = false;
  let dsarFormCaptchaVendor: ChallengeVendor = 'none';

  const hasRecaptcha =
    Boolean(doc.querySelector('.g-recaptcha, [data-sitekey][class*="recaptcha"], #g-recaptcha')) ||
    iframeSrcs.some((src) => src.includes('google.com/recaptcha') || src.includes('recaptcha.net')) ||
    scriptSrcs.some((src) => src.includes('google.com/recaptcha') || src.includes('recaptcha.net'));

  const hasHcaptcha =
    Boolean(doc.querySelector('.h-captcha, [data-hcaptcha-widget-id]')) ||
    iframeSrcs.some((src) => src.includes('hcaptcha.com')) ||
    scriptSrcs.some((src) => src.includes('hcaptcha.com'));

  const hasTurnstile =
    Boolean(doc.querySelector('.cf-turnstile, #turnstile-wrapper')) ||
    iframeSrcs.some((src) => src.includes('challenges.cloudflare.com/turnstile')) ||
    scriptSrcs.some((src) => src.includes('challenges.cloudflare.com/turnstile'));

  const hasArkose =
    iframeSrcs.some((src) => src.includes('arkoselabs.com') || src.includes('funcaptcha.com')) ||
    scriptSrcs.some((src) => src.includes('arkoselabs.com'));

  if (!isInterstitialBlock) {
    if (hasRecaptcha) {
      dsarFormCaptcha = true;
      dsarFormCaptchaVendor = 'recaptcha';
    } else if (hasHcaptcha) {
      dsarFormCaptcha = true;
      dsarFormCaptchaVendor = 'hcaptcha';
    } else if (hasTurnstile) {
      dsarFormCaptcha = true;
      dsarFormCaptchaVendor = 'cloudflare';
    } else if (hasArkose) {
      dsarFormCaptcha = true;
      dsarFormCaptchaVendor = 'arkose';
    }
  }

  return {
    challengeDetected,
    challengeVendor,
    isInterstitialBlock,
    dsarFormCaptcha,
    dsarFormCaptchaVendor,
    dsarPortalVendor,
  };
}
