import type {
  BrokerAudit,
  ChallengeVendor,
  DiscoveredLink,
  DiscoveredPdfLink,
  DsarPortalVendor,
  ExtensionSettings,
  HumanOverride,
  PageRole,
  QueueItem,
  QueueRunnerState,
} from './types';

// ---------- Content Script Messages ----------

export interface ContentInspectResponse {
  finalUrl: string;
  pageTitle: string;
  discoveredLinks: DiscoveredLink[];
  discoveredDepth2Links: DiscoveredLink[];
  discoveredPdfLinks: DiscoveredPdfLink[];
  challengeDetected: boolean;
  challengeVendor: ChallengeVendor;
  isInterstitialBlock: boolean;
  dsarFormCaptcha: boolean;
  dsarFormCaptchaVendor: ChallengeVendor;
  dsarPortalVendor: DsarPortalVendor;
  wordCount: number;
}

export interface ContentCaptureResponse extends ContentInspectResponse {
  capturedAtUtc: string;
  localTimezoneOffset: string;
  userAgent: string;
  viewport: { width: number; height: number };
  extractedText: string;
  formDisclaimers: string[];
  metaRobots: string[];
  frozenHtml: string;
  htmlSha256: string;
  htmlByteLength: number;
}

export type ContentMessage =
  | { type: 'CONTENT_PING' }
  | { type: 'CONTENT_INSPECT_PAGE' }
  | { type: 'CONTENT_CAPTURE_PAGE'; stripFormValues: boolean }
  | { type: 'CONTENT_HIGHLIGHT_QUOTE'; quote: string };

// ---------- Background Service Worker Messages ----------

export type BackgroundRequest =
  | { type: 'BG_GET_ACTIVE_TAB_CONTEXT' }
  | { type: 'BG_DISCOVER_ON_ACTIVE_TAB' }
  | {
      type: 'BG_CAPTURE_ACTIVE_TAB';
      auditId?: string;
      brokerName?: string;
      role: PageRole;
    }
  | {
      type: 'BG_CAPTURE_DISCOVERED_LINKS';
      auditId: string;
      links: Array<{ url: string; role: PageRole }>;
    }
  | { type: 'BG_RUN_ANALYSIS'; auditId: string }
  | { type: 'BG_RERUN_ANALYSIS_BATCH'; auditIds: string[] }
  | { type: 'BG_LIST_AUDITS' }
  | { type: 'BG_GET_AUDIT'; auditId: string }
  | { type: 'BG_DELETE_AUDIT'; auditId: string }
  | { type: 'BG_UPDATE_HUMAN_OVERRIDE'; auditId: string; humanOverride: HumanOverride }
  | { type: 'BG_CLEAR_ATTENTION_REASONS'; auditId: string }
  | {
      type: 'BG_RESOLVE_MANUAL_REVIEW';
      auditId: string;
      markUnreachable?: boolean;
      notes?: string;
    }
  | { type: 'BG_ADD_MANUAL_LINK'; auditId: string; url: string; role: PageRole }
  | { type: 'BG_OPEN_FROZEN_PROOF'; pageId: string }
  | { type: 'BG_DOWNLOAD_FROZEN_PROOF'; auditId: string; pageId: string }
  | { type: 'BG_OPEN_FROZEN_PDF'; pdfId: string }
  | { type: 'BG_DOWNLOAD_FROZEN_PDF'; auditId: string; pdfId: string }
  | { type: 'BG_CAPTURE_PDF_URL'; auditId: string; url: string; role?: DiscoveredPdfLink['role'] }
  | { type: 'BG_HIGHLIGHT_QUOTE_IN_ACTIVE_TAB'; quote: string }
  | { type: 'BG_GET_SETTINGS' }
  | { type: 'BG_SAVE_SETTINGS'; settings: Partial<ExtensionSettings> }
  | { type: 'BG_LIST_GEMINI_MODELS'; apiKey?: string }
  | {
      type: 'BG_IMPORT_QUEUE_CSV';
      csvText: string;
      onlyPreciseLocation?: boolean;
      replaceExisting?: boolean;
    }
  | { type: 'BG_REMOVE_QUEUE_ITEM'; queueItemId: string }
  | { type: 'BG_REPAIR_AND_SPLIT_QUEUE' }
  | { type: 'BG_REQUEUE_FOR_DEPTH2' }
  | { type: 'BG_CHECK_LOCAL_SERVER' }
  | { type: 'BG_SYNC_ALL_TO_LOCAL_SERVER' }
  | { type: 'BG_LIST_QUEUE' }
  | { type: 'BG_CLEAR_QUEUE' }
  | { type: 'BG_GET_QUEUE_STATE' }
  | { type: 'BG_START_QUEUE' }
  | { type: 'BG_PAUSE_QUEUE' }
  | { type: 'BG_RESUME_QUEUE' }
  | { type: 'BG_STOP_QUEUE' }
  | { type: 'BG_OPEN_QUEUE_ITEM_TAB'; queueItemId: string }
  | { type: 'BG_OPEN_URL_FOR_MANUAL_REVIEW'; url: string }
  | { type: 'BG_RESUME_BROKER_FROM_ACTIVE_TAB'; auditId: string }
  | { type: 'BG_OPEN_DASHBOARD' };

export interface ActiveTabContextResponse {
  tabId?: number;
  url?: string;
  title?: string;
  primaryDomain?: string;
  existingAudit?: BrokerAudit;
  pageInspection?: ContentInspectResponse;
}

export interface BackgroundResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface QueueStateBroadcast {
  type: 'QUEUE_STATE_UPDATED';
  state: QueueRunnerState;
  queueItems?: QueueItem[];
}

export interface AuditsUpdatedBroadcast {
  type: 'AUDITS_UPDATED';
  auditId?: string;
}
