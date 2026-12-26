import { describe, expect, it } from 'vitest';
import { classifyBrokerForDsarAgent } from '../src/shared/tierClassifier';
import type { BrokerAudit } from '../src/shared/types';

function makeAudit(overrides: Partial<BrokerAudit> = {}): BrokerAudit {
  return {
    id: 'audit_1',
    brokerName: 'Example Broker',
    primaryDomain: 'broker.example',
    entryUrl: 'https://broker.example/',
    status: 'completed',
    attentionReasons: [],
    createdAtUtc: '2026-12-24T00:00:00Z',
    updatedAtUtc: '2026-12-24T00:00:00Z',
    discoveredLinks: [],
    capturedPages: [],
    analysisRuns: [
      {
        id: 'run_1',
        auditId: 'audit_1',
        createdAtUtc: '2026-12-24T00:00:00Z',
        model: 'gemini-3.5-flash-lite',
        promptVersion: 'v1.0.0',
        temperature: null,
        sourcePageIds: [],
        pageAccess: {
          status: 'silent_or_ambiguous',
          appliesTo: [],
          userSideAssistantAddressed: false,
          summary: 'Silent on page access.',
          evidence: [],
        },
        dsarAssistance: {
          status: 'silent_or_ambiguous',
          authorizedAgentAllowed: 'not_mentioned',
          authorizedAgentRequirements: [],
          automatedDsarSubmissionProhibited: 'not_mentioned',
          userAssistedAiMentioned: false,
          gpcRecognized: 'not_mentioned',
          summary: 'Silent on DSAR.',
          evidence: [],
        },
        confidence: 'high',
        gapsOrWarnings: [],
        rawResponseText: '{}',
      },
    ],
    humanOverride: { reviewStatus: 'unreviewed', notes: '' },
    accessChallengeVendor: 'none',
    dsarFormCaptcha: false,
    dsarFormCaptchaVendor: 'none',
    dsarPortalVendor: 'none',
    manualInterventionRequired: false,
    ...overrides,
  };
}

describe('classifyBrokerForDsarAgent (L1a / L1b / L2 / L3 / L4 / N/A)', () => {
  it('classifies explicit automated DSAR bans and explicit AI-agent bans into L1a', () => {
    const autoDsarBan = makeAudit();
    autoDsarBan.analysisRuns[0].dsarAssistance.automatedDsarSubmissionProhibited = 'yes';
    expect(classifyBrokerForDsarAgent(autoDsarBan).tierCode).toBe(
      'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN',
    );

    const liveUserBan = makeAudit();
    liveUserBan.analysisRuns[0].pageAccess.status = 'allowed_with_conditions';
    liveUserBan.analysisRuns[0].pageAccess.userSideAssistantAddressed = true;
    liveUserBan.analysisRuns[0].pageAccess.evidence = [
      {
        sourceUrl: 'https://broker.example/terms',
        section: 'Prohibited',
        verbatimQuote: 'software that downloads data for you or takes your place as a live user',
      },
    ];
    expect(classifyBrokerForDsarAgent(liveUserBan).tierCode).toBe(
      'L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN',
    );
  });

  it('classifies general anti-scraping ToS without explicit AI-agent reference into L1b', () => {
    const antiScrape = makeAudit();
    antiScrape.analysisRuns[0].pageAccess.status = 'explicitly_prohibited';
    expect(classifyBrokerForDsarAgent(antiScrape).tierCode).toBe('L1B_GENERAL_ANTI_SCRAPING_TOS');
  });

  it('classifies inline CAPTCHA without L1 ban into L2, verification-only into L3, and open into L4', () => {
    const captchaBroker = makeAudit({
      dsarFormCaptcha: true,
      dsarFormCaptchaVendor: 'recaptcha',
    });
    expect(classifyBrokerForDsarAgent(captchaBroker).tierCode).toBe('L2_CAPTCHA_GATE');

    const verifyBroker = makeAudit();
    verifyBroker.analysisRuns[0].dsarAssistance.authorizedAgentAllowed = 'conditional';
    verifyBroker.analysisRuns[0].dsarAssistance.authorizedAgentRequirements = [
      'signed_written_permission',
    ];
    expect(classifyBrokerForDsarAgent(verifyBroker).tierCode).toBe('L3_CONDITIONAL_VERIFY');

    const openBroker = makeAudit();
    expect(classifyBrokerForDsarAgent(openBroker).tierCode).toBe('L4_LOW_FRICTION');
  });
});
