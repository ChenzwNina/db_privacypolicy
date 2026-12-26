export type PolicyStatus =
  | 'explicitly_allowed'
  | 'allowed_with_conditions'
  | 'explicitly_prohibited'
  | 'silent_or_ambiguous';

export type PageRole =
  | 'privacy_policy'
  | 'terms_of_service'
  | 'dsar_page'
  | 'california_privacy_notice'
  | 'landing_page'
  | 'blocked_page_proof'
  | 'other';

export type ChallengeVendor =
  | 'none'
  | 'cloudflare'
  | 'perimeterx'
  | 'datadome'
  | 'akamai'
  | 'recaptcha'
  | 'hcaptcha'
  | 'arkose'
  | 'unknown';

export type DsarPortalVendor =
  | 'none'
  | 'onetrust'
  | 'trustarc'
  | 'transcend'
  | 'ketch'
  | 'datagrail'
  | 'osano'
  | 'wirewheel'
  | 'securiti'
  | 'other';

export type QuoteVerificationStatus =
  | 'verified_exact'
  | 'verified_fuzzy'
  | 'pdf_attached'
  | 'unverified';

export type ReviewStatus = 'unreviewed' | 'verified' | 'flagged';

export type AuditStatus =
  | 'pending'
  | 'capturing'
  | 'analyzing'
  | 'completed'
  | 'needs_attention'
  | 'error';

export type AuditMode = 'manual_assisted' | 'polite_batch';

export type ChallengeHandlingMode = 'skip_and_queue' | 'pause_for_user';

export interface DiscoveredLink {
  url: string;
  text: string;
  role: PageRole;
  score: number;
  location: 'footer' | 'nav' | 'header' | 'main' | 'seed_csv' | 'manual';
  autoSelected: boolean;
  depth?: 1 | 2;
  discoveredFromUrl?: string;
}

export interface RobotsRule {
  directive: 'allow' | 'disallow';
  path: string;
}

export interface RobotsTxtSummary {
  url: string;
  fetchedAtUtc: string;
  httpStatus: number;
  present: boolean;
  rawText: string;
  sha256: string;
  blocksAllBots: boolean;
  blockedAiBots: string[];
  dsarPathsBlocked: string[];
  wildcardRules: RobotsRule[];
  disallowRulesCount: number;
}

export interface LlmsTxtSummary {
  url: string;
  fetchedAtUtc: string;
  httpStatus: number;
  present: boolean;
  rawText: string;
  sha256: string;
}

export interface CapturedPageRecord {
  id: string;
  auditId: string;
  role: PageRole;
  requestedUrl: string;
  finalUrl: string;
  pageTitle: string;
  capturedAtUtc: string;
  localTimezoneOffset: string;
  userAgent: string;
  viewport: { width: number; height: number };
  extractedText: string;
  wordCount: number;
  formDisclaimers: string[];
  metaRobots: string[];
  challengeDetected: boolean;
  challengeVendor: ChallengeVendor;
  isInterstitialBlock: boolean;
  dsarFormCaptcha: boolean;
  dsarFormCaptchaVendor: ChallengeVendor;
  dsarPortalVendor: DsarPortalVendor;
  htmlSha256: string;
  htmlByteLength: number;
  captureMethod: 'active_tab' | 'background_tab' | 'manual_attach';
  depth?: 1 | 2;
  discoveredFromUrl?: string;
  notes?: string;
}

export interface FrozenHtmlBlobRecord {
  pageId: string;
  auditId: string;
  html: string;
  sha256: string;
  capturedAtUtc: string;
}

export interface DiscoveredPdfLink {
  url: string;
  text: string;
  sourcePageUrl: string;
  role: 'privacy_policy' | 'terms_of_service' | 'dsar_page' | 'authorized_agent_form' | 'other';
}

export interface CapturedPdfRecord {
  id: string;
  auditId: string;
  role: DiscoveredPdfLink['role'];
  url: string;
  filename: string;
  title: string;
  sourcePageUrl: string;
  capturedAtUtc: string;
  localTimezoneOffset: string;
  sha256: string;
  byteLength: number;
}

export interface FrozenPdfBlobRecord {
  pdfId: string;
  auditId: string;
  base64Data: string;
  sha256: string;
  capturedAtUtc: string;
}

export interface EvidenceQuote {
  sourceUrl: string;
  section: string;
  verbatimQuote: string;
  verificationStatus?: QuoteVerificationStatus;
  matchedUrl?: string;
  matchedPageId?: string;
  matchedPageRole?: PageRole | 'robots_txt' | 'llms_txt' | 'pdf_document';
  matchedHtmlSha256?: string;
  matchedHtmlFilename?: string;
  matchedHeading?: string;
}

export interface PageAccessAssessment {
  status: PolicyStatus;
  appliesTo: string[];
  userSideAssistantAddressed: boolean;
  summary: string;
  evidence: EvidenceQuote[];
}

export interface DsarAssistanceAssessment {
  status: PolicyStatus;
  authorizedAgentAllowed: 'yes' | 'no' | 'conditional' | 'not_mentioned';
  authorizedAgentRequirements: string[];
  automatedDsarSubmissionProhibited: 'yes' | 'no' | 'ambiguous' | 'not_mentioned';
  userAssistedAiMentioned: boolean;
  gpcRecognized: 'yes' | 'no' | 'not_mentioned';
  summary: string;
  evidence: EvidenceQuote[];
}

export interface AnalysisRun {
  id: string;
  auditId: string;
  createdAtUtc: string;
  model: string;
  promptVersion: string;
  temperature: number | null;
  sourcePageIds: string[];
  sourcePdfIds?: string[];
  pageAccess: PageAccessAssessment;
  dsarAssistance: DsarAssistanceAssessment;
  confidence: 'high' | 'medium' | 'low';
  gapsOrWarnings: string[];
  rawResponseText: string;
}

export interface HumanOverride {
  reviewStatus: ReviewStatus;
  pageAccessStatusOverride?: PolicyStatus | '';
  dsarAssistanceStatusOverride?: PolicyStatus | '';
  notes: string;
  updatedAtUtc?: string;
}

export interface OptionalSeedUrls {
  privacyUrl?: string;
  tosUrl?: string;
  dsarUrl?: string;
  privacyUrls?: string[];
  tosUrls?: string[];
  dsarUrls?: string[];
}

export interface BrokerAudit {
  id: string;
  brokerName: string;
  primaryDomain: string;
  entryUrl: string;
  optionalSeedUrls?: OptionalSeedUrls;
  status: AuditStatus;
  attentionReasons: string[];
  createdAtUtc: string;
  updatedAtUtc: string;
  robotsTxt?: RobotsTxtSummary;
  llmsTxt?: LlmsTxtSummary;
  discoveredLinks: DiscoveredLink[];
  discoveredPdfLinks?: DiscoveredPdfLink[];
  capturedPages: CapturedPageRecord[];
  capturedPdfs?: CapturedPdfRecord[];
  analysisRuns: AnalysisRun[];
  latestAnalysisRunId?: string;
  humanOverride: HumanOverride;
  accessChallengeVendor: ChallengeVendor;
  dsarFormCaptcha: boolean;
  dsarFormCaptchaVendor: ChallengeVendor;
  dsarPortalVendor: DsarPortalVendor;
  manualInterventionRequired: boolean;
  lastError?: string;
}

export type QueueItemStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'needs_attention'
  | 'skipped'
  | 'error';

export interface QueueItem {
  id: string;
  brokerName: string;
  dba?: string;
  entryUrl: string;
  primaryDomain: string;
  collectsPreciseLocation?: boolean;
  privacyUrl?: string;
  tosUrl?: string;
  dsarUrl?: string;
  privacyUrls?: string[];
  tosUrls?: string[];
  dsarUrls?: string[];
  status: QueueItemStatus;
  attentionReason?: string;
  auditId?: string;
  addedAtUtc: string;
  updatedAtUtc: string;
}

export interface QueueRunnerState {
  running: boolean;
  paused: boolean;
  pausedReason?: string;
  currentQueueItemId?: string;
  currentStepMessage?: string;
  processedCount: number;
  totalCount: number;
}

export interface ExtensionSettings {
  settingsVersion?: number;
  geminiApiKey: string;
  geminiModel: string;
  auditMode: AuditMode;
  challengeHandlingMode: ChallengeHandlingMode;
  respectRobotsTxt: boolean;
  maxPagesPerBroker: number;
  politeDelayMs: number;
  autoDownloadHtml: boolean;
  includeLandingPageProof: boolean;
  stripFormValuesOnFreeze: boolean;
  customPromptNotes: string;
  enableLocalServerSync: boolean;
  localServerUrl: string;
}
