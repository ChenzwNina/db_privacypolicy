import { describe, expect, it } from 'vitest';
import {
  verifyAnalysisRunQuotes,
  verifyQuoteAgainstText,
  verifyQuoteWithDetails,
} from '../src/shared/quoteVerifier';
import type { AnalysisRun, CapturedPageRecord } from '../src/shared/types';

describe('quoteVerifier', () => {
  const samplePolicy = `
# Terms of Service

## Prohibited Conduct
You may not use any robot, spider, scraper, or other automated means
to access the Site for any purpose without our express written permission.

## Authorized Agents
If you use an authorized agent to submit a request on your behalf,
we require signed written permission and direct identity verification.
  `;

  it('verifies exact normalized quotes including smart-quote normalization', () => {
    const quote =
      '“You may not use any robot, spider, scraper, or other automated means to access the Site”';
    expect(verifyQuoteAgainstText(quote, samplePolicy)).toBe('verified_exact');
  });

  it('deterministically identifies the nearest section heading for a matched quote', () => {
    const quote =
      'If you use an authorized agent to submit a request on your behalf, we require signed written permission';
    const details = verifyQuoteWithDetails(quote, samplePolicy);
    expect(details.status).toBe('verified_exact');
    expect(details.matchedHeading).toBe('Authorized Agents');
  });

  it('attaches exact pageId, role, SHA-256, and heading onto AnalysisRun evidence', () => {
    const page: CapturedPageRecord = {
      id: 'page_tos_1',
      auditId: 'audit_1',
      role: 'terms_of_service',
      requestedUrl: 'https://broker.example/terms',
      finalUrl: 'https://broker.example/terms',
      pageTitle: 'Terms of Service',
      capturedAtUtc: '2026-12-23T00:00:00.000Z',
      localTimezoneOffset: '-08:00',
      userAgent: 'Test',
      viewport: { width: 1280, height: 800 },
      extractedText: samplePolicy,
      wordCount: 50,
      formDisclaimers: [],
      metaRobots: [],
      challengeDetected: false,
      challengeVendor: 'none',
      isInterstitialBlock: false,
      dsarFormCaptcha: false,
      dsarFormCaptchaVendor: 'none',
      dsarPortalVendor: 'none',
      htmlSha256: 'a'.repeat(64),
      htmlByteLength: 2048,
      captureMethod: 'background_tab',
    };

    const run: AnalysisRun = {
      id: 'run_1',
      auditId: 'audit_1',
      createdAtUtc: '2026-12-23T00:00:05.000Z',
      model: 'gemini-3.5-flash-lite',
      promptVersion: 'v1.0.0',
      temperature: null,
      sourcePageIds: [page.id],
      pageAccess: {
        status: 'explicitly_prohibited',
        appliesTo: ['scraping', 'automated_bots'],
        userSideAssistantAddressed: false,
        summary: 'Prohibits automated access.',
        evidence: [
          {
            sourceUrl: 'https://broker.example/terms',
            section: 'Prohibited Conduct',
            verbatimQuote:
              'You may not use any robot, spider, scraper, or other automated means to access the Site',
          },
        ],
      },
      dsarAssistance: {
        status: 'allowed_with_conditions',
        authorizedAgentAllowed: 'conditional',
        authorizedAgentRequirements: ['signed_written_permission'],
        automatedDsarSubmissionProhibited: 'not_mentioned',
        userAssistedAiMentioned: false,
        gpcRecognized: 'not_mentioned',
        summary: 'Authorized agents require signed permission.',
        evidence: [],
      },
      confidence: 'high',
      gapsOrWarnings: [],
      rawResponseText: '{}',
    };

    const verified = verifyAnalysisRunQuotes(run, [page]);
    const ev = verified.pageAccess.evidence[0];
    expect(ev.verificationStatus).toBe('verified_exact');
    expect(ev.matchedPageId).toBe('page_tos_1');
    expect(ev.matchedPageRole).toBe('terms_of_service');
    expect(ev.matchedHtmlSha256).toBe('a'.repeat(64));
    expect(ev.matchedHeading).toBe('Prohibited Conduct');
  });

  it('verifies fuzzy quotes with minor punctuation differences or ellipses', () => {
    const ellipsisQuote =
      'You may not use any robot, spider, scraper ... without our express written permission.';
    expect(verifyQuoteAgainstText(ellipsisQuote, samplePolicy)).toBe('verified_fuzzy');
  });

  it('marks fabricated quotes as unverified', () => {
    const hallucinated =
      'We expressly welcome autonomous AI agents to file bulk deletion requests via API.';
    expect(verifyQuoteAgainstText(hallucinated, samplePolicy)).toBe('unverified');
  });
});
