import { describe, expect, it } from 'vitest';
import {
  brokerNeedsManualReview,
  extractManualReviewUrls,
  getGeminiRunNeed,
} from '../src/shared/auditHelpers';
import type { BrokerAudit, CapturedPageRecord } from '../src/shared/types';

function makePage(id: string): CapturedPageRecord {
  return {
    id,
    auditId: 'audit_1',
    role: 'privacy_policy',
    requestedUrl: `https://broker.example/${id}`,
    finalUrl: `https://broker.example/${id}`,
    pageTitle: 'Privacy Policy',
    capturedAtUtc: '2026-12-23T00:00:00.000Z',
    localTimezoneOffset: '-08:00',
    userAgent: 'Test',
    viewport: { width: 1280, height: 800 },
    extractedText: 'Sample privacy policy text.',
    wordCount: 5,
    formDisclaimers: [],
    metaRobots: [],
    challengeDetected: false,
    challengeVendor: 'none',
    isInterstitialBlock: false,
    dsarFormCaptcha: false,
    dsarFormCaptchaVendor: 'none',
    dsarPortalVendor: 'none',
    htmlSha256: 'b'.repeat(64),
    htmlByteLength: 500,
    captureMethod: 'background_tab',
  };
}

function makeBaseAudit(): BrokerAudit {
  return {
    id: 'audit_1',
    brokerName: 'Example Broker',
    primaryDomain: 'broker.example',
    entryUrl: 'https://broker.example/',
    status: 'completed',
    attentionReasons: [],
    createdAtUtc: '2026-12-23T00:00:00.000Z',
    updatedAtUtc: '2026-12-23T00:00:00.000Z',
    discoveredLinks: [],
    capturedPages: [makePage('p1')],
    analysisRuns: [],
    humanOverride: { reviewStatus: 'unreviewed', notes: '' },
    accessChallengeVendor: 'none',
    dsarFormCaptcha: false,
    dsarFormCaptchaVendor: 'none',
    dsarPortalVendor: 'none',
    manualInterventionRequired: false,
  };
}

describe('getGeminiRunNeed', () => {
  it('flags audits with captured pages and zero Gemini runs', () => {
    const audit = makeBaseAudit();
    const need = getGeminiRunNeed(audit);
    expect(need.needed).toBe(true);
    expect(need.newProofCount).toBe(1);
  });

  it('skips already-analyzed audits when no new proofs were added', () => {
    const audit = makeBaseAudit();
    audit.analysisRuns = [
      {
        id: 'run_1',
        auditId: 'audit_1',
        createdAtUtc: '2026-12-23T00:01:00.000Z',
        model: 'gemini-3.5-flash-lite',
        promptVersion: 'v1.0.0',
        temperature: null,
        sourcePageIds: ['p1'],
        pageAccess: {
          status: 'silent_or_ambiguous',
          appliesTo: [],
          userSideAssistantAddressed: false,
          summary: '',
          evidence: [],
        },
        dsarAssistance: {
          status: 'silent_or_ambiguous',
          authorizedAgentAllowed: 'not_mentioned',
          authorizedAgentRequirements: [],
          automatedDsarSubmissionProhibited: 'not_mentioned',
          userAssistedAiMentioned: false,
          gpcRecognized: 'not_mentioned',
          summary: '',
          evidence: [],
        },
        confidence: 'high',
        gapsOrWarnings: [],
        rawResponseText: '{}',
      },
    ];
    expect(getGeminiRunNeed(audit).needed).toBe(false);
  });

  it('detects newly saved manual HTML proofs not yet covered by the latest Gemini run', () => {
    const audit = makeBaseAudit();
    audit.capturedPages.push(makePage('p2_manual'));
    audit.analysisRuns = [
      {
        id: 'run_1',
        auditId: 'audit_1',
        createdAtUtc: '2026-12-23T00:01:00.000Z',
        model: 'gemini-3.5-flash-lite',
        promptVersion: 'v1.0.0',
        temperature: null,
        sourcePageIds: ['p1'],
        pageAccess: {
          status: 'silent_or_ambiguous',
          appliesTo: [],
          userSideAssistantAddressed: false,
          summary: '',
          evidence: [],
        },
        dsarAssistance: {
          status: 'silent_or_ambiguous',
          authorizedAgentAllowed: 'not_mentioned',
          authorizedAgentRequirements: [],
          automatedDsarSubmissionProhibited: 'not_mentioned',
          userAssistedAiMentioned: false,
          gpcRecognized: 'not_mentioned',
          summary: '',
          evidence: [],
        },
        confidence: 'high',
        gapsOrWarnings: [],
        rawResponseText: '{}',
      },
    ];
    const need = getGeminiRunNeed(audit);
    expect(need.needed).toBe(true);
    expect(need.newProofCount).toBe(1);
  });

  it('identifies manual review brokers and extracts actionable URLs', () => {
    const audit = makeBaseAudit();
    audit.status = 'needs_attention';
    audit.attentionReasons = [
      'Skipped https://broker.example/privacy-choices (dsar_page) per robots.txt — manual visit optional.',
    ];
    expect(brokerNeedsManualReview(audit)).toBe(true);
    const targets = extractManualReviewUrls(audit);
    expect(targets.map((t) => t.url)).toContain('https://broker.example/privacy-choices');
    expect(targets[0].label).toBe('Skipped per robots.txt');
  });
});
