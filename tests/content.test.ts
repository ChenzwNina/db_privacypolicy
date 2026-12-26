import { describe, expect, it } from 'vitest';
import { detectChallengesAndVendors } from '../src/content/challengeDetector';
import {
  discoverDepth2PolicyLinks,
  discoverPolicyLinks,
  discoverPolicyPdfLinks,
} from '../src/content/linkDiscovery';
import { freezeDocumentToSingleFileHtml } from '../src/content/htmlFreezer';

describe('content scripts: challenge detector, link discovery, and HTML freezer', () => {
  it('detects Cloudflare interstitial blocks vs inline DSAR form CAPTCHAs', () => {
    const cfDoc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><head><title>Just a moment...</title></head>
       <body><div id="challenge-running">Checking your browser before accessing...</div></body></html>`,
      'text/html',
    );
    const cfSignals = detectChallengesAndVendors(cfDoc, 'https://broker.example/', 12);
    expect(cfSignals.isInterstitialBlock).toBe(true);
    expect(cfSignals.challengeVendor).toBe('cloudflare');

    const dsarDoc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><head><title>Privacy Request</title></head>
       <body>
         <main>${'privacy request instructions '.repeat(60)}</main>
         <form>
           <div class="g-recaptcha" data-sitekey="abc"></div>
           <iframe src="https://privacyportal.onetrust.com/webform/123"></iframe>
         </form>
       </body></html>`,
      'text/html',
    );
    const dsarSignals = detectChallengesAndVendors(
      dsarDoc,
      'https://broker.example/opt-out',
      300,
    );
    expect(dsarSignals.isInterstitialBlock).toBe(false);
    expect(dsarSignals.dsarFormCaptcha).toBe(true);
    expect(dsarSignals.dsarFormCaptchaVendor).toBe('recaptcha');
    expect(dsarSignals.dsarPortalVendor).toBe('onetrust');
  });

  it('discovers and auto-selects core privacy, terms, DSAR, and California notice links', () => {
    const doc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><body>
        <footer>
          <a href="/privacy-policy">Privacy Policy</a>
          <a href="/terms-of-service">Terms of Service</a>
          <a href="https://privacyportal.onetrust.com/webform/abc">Do Not Sell or Share My Personal Information</a>
          <a href="/california-privacy-notice">California Privacy Notice</a>
          <a href="/careers">Careers</a>
        </footer>
      </body></html>`,
      'text/html',
    );
    const links = discoverPolicyLinks(doc, 'https://broker.example/', 4);
    const selectedRoles = links.filter((l) => l.autoSelected).map((l) => l.role).sort();
    expect(selectedRoles).toEqual([
      'california_privacy_notice',
      'dsar_page',
      'privacy_policy',
      'terms_of_service',
    ]);
  });

  it('freezes HTML offline with scripts stripped, CSP lock, provenance metadata, and PII form stripping', async () => {
    const doc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html>
        <head>
          <title>Opt-Out Form</title>
          <script>window.evil = true;</script>
        </head>
        <body>
          <h1 onclick="alert(1)">Submit Deletion Request</h1>
          <form>
            <input type="email" name="email" value="alice@private.test" />
            <textarea name="details">123 Main St</textarea>
          </form>
          <a href="/privacy">Privacy Policy</a>
        </body>
      </html>`,
      'text/html',
    );

    const frozen = await freezeDocumentToSingleFileHtml(doc, 'https://broker.example/opt-out', {
      stripFormValues: true,
      includeProvenanceBanner: true,
    });

    expect(frozen.sha256).toHaveLength(64);
    expect(frozen.frozenHtml).not.toContain('<script');
    expect(frozen.frozenHtml).not.toContain('onclick=');
    expect(frozen.frozenHtml).not.toContain('alice@private.test');
    expect(frozen.frozenHtml).not.toContain('123 Main St');
    expect(frozen.frozenHtml).toContain("script-src 'none'");
    expect(frozen.frozenHtml).toContain('dsar-audit:captured-at-utc');
    expect(frozen.frozenHtml).toContain('https://broker.example/privacy');
    expect(frozen.frozenHtml).toContain('ARCHIVED WEB PROOF');
  });

  it('discovers depth-2 policy and authorized-agent PDF links while filtering unrelated brochures', () => {
    const doc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><body>
        <a href="/wp-content/uploads/Auth-agent-form-CCPA.pdf">Authorized Agent Form</a>
        <a href="/legal/Privacy-Policy-2026.pdf">Privacy Policy PDF</a>
        <a href="/docs/supplier-purchase-orders-brochure.pdf">Supplier Brochure</a>
      </body></html>`,
      'text/html',
    );
    const pdfs = discoverPolicyPdfLinks(doc, 'https://broker.example/privacy');
    expect(pdfs).toHaveLength(2);
    expect(pdfs.map((p) => p.role)).toEqual(['authorized_agent_form', 'privacy_policy']);
  });

  it('extracts relevant Depth-2 policy/DSAR links using strict 4-tier priority while filtering noise', () => {
    const doc = new DOMParser().parseFromString(
      `<!DOCTYPE html><html><body>
        <main>
          <a href="/dpa">Data Processing Addendum</a>
          <a href="/consumer-privacy-policy">Consumer Privacy Policy</a>
          <a href="/state-privacy-addendum">US State Privacy Addendum</a>
          <a href="/authorized-agent-instructions">Authorized Agent Instructions</a>
          <a href="https://privacyportal.onetrust.com/webform/999">Submit Privacy Request</a>
          <a href="https://globalprivacycontrol.org/">Global Privacy Control</a>
          <a href="https://oag.ca.gov/privacy/ccpa">California AG CCPA</a>
          <a href="https://thenai.org/how-to-opt-out/">NAI Opt-Out</a>
          <a href="https://www.akamai.com/privacy">Akamai Privacy</a>
          <a href="/fr/privacy-policy">French Privacy Policy</a>
          <a href="https://fr.broker.example/data-requests">French Subdomain Requests</a>
          <a href="/blog/company-news">Our Blog</a>
          <a href="/hire/legal-writers">Hire Legal Writers</a>
          <a href="/cookie-settings">Cookie Settings</a>
          <a href="/docs/privacy-notice.pdf">Privacy PDF</a>
        </main>
      </body></html>`,
      'text/html',
    );

    const depth2 = discoverDepth2PolicyLinks(doc, 'https://broker.example/privacy-policy');
    const urls = depth2.map((l) => l.url);
    expect(urls).toContain('https://broker.example/authorized-agent-instructions');
    expect(urls).toContain('https://broker.example/state-privacy-addendum');
    expect(urls).toContain('https://privacyportal.onetrust.com/webform/999');

    // Strict 4-tier priority order: Tier 1 (DSAR/Portal) > Tier 2 (State/ToS) > Tier 3 (Privacy) > Tier 4 (DPA/Hub)
    expect(depth2[0].role).toBe('dsar_page');
    expect(depth2[1].role).toBe('dsar_page');
    expect(depth2[2].role).toBe('california_privacy_notice');
    expect(depth2[3].role).toBe('privacy_policy');
    expect(depth2[4].role).toBe('other');

    // Noise, locale paths/subdomains, and external reference domains must be filtered out
    expect(urls.some((u) => u.includes('globalprivacycontrol.org'))).toBe(false);
    expect(urls.some((u) => u.includes('oag.ca.gov'))).toBe(false);
    expect(urls.some((u) => u.includes('thenai.org'))).toBe(false);
    expect(urls.some((u) => u.includes('akamai.com'))).toBe(false);
    expect(urls.some((u) => u.includes('/fr/'))).toBe(false);
    expect(urls.some((u) => u.includes('fr.broker.example'))).toBe(false);
    expect(urls.some((u) => u.includes('/blog/'))).toBe(false);
    expect(urls.some((u) => u.includes('/hire/'))).toBe(false);
    expect(urls.some((u) => u.includes('cookie-settings'))).toBe(false);
    expect(urls.some((u) => u.endsWith('.pdf'))).toBe(false);
    expect(depth2.every((l) => l.depth === 2)).toBe(true);
  });
});
