import type { ExtensionSettings, PageRole } from './types';

export const PROMPT_VERSION = 'v1.0.0';

export const GEMINI_MODEL_OPTIONS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Recommended — fast & 1M context)' },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
] as const;

export const DEPRECATED_GEMINI_MODELS: Record<string, string> = {
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash': 'gemini-3.5-flash-lite',
  'gemini-1.5-flash': 'gemini-3.5-flash-lite',
};

export const AI_BOT_USER_AGENTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'PerplexityBot',
  'Google-Extended',
  'CCBot',
  'Bytespider',
  'Applebot-Extended',
  'Meta-ExternalAgent',
  'Amazonbot',
  'Diffbot',
  'cohere-ai',
] as const;

export const DSAR_PATH_PATTERNS = [
  '/opt-out',
  '/optout',
  '/dsar',
  '/do-not-sell',
  '/donotsell',
  '/delete',
  '/remove',
  '/privacy-request',
  '/data-request',
  '/your-privacy-choices',
  '/ccpa',
  '/cpra',
  '/privacy',
] as const;

export const PAGE_ROLE_LABELS: Record<PageRole, string> = {
  privacy_policy: 'Privacy Policy',
  terms_of_service: 'Terms of Service',
  dsar_page: 'DSAR / Opt-Out Page',
  california_privacy_notice: 'California / State Privacy Notice',
  landing_page: 'Landing Page',
  blocked_page_proof: 'Access Blocked Proof',
  other: 'Other Policy / Legal Page',
};

export const CALIFORNIA_2026_CSV_PATH = 'data/california_2026_data_brokers.csv';

export const CURRENT_SETTINGS_VERSION = 2;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  settingsVersion: CURRENT_SETTINGS_VERSION,
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  auditMode: 'polite_batch',
  challengeHandlingMode: 'skip_and_queue',
  respectRobotsTxt: true,
  maxPagesPerBroker: 12,
  politeDelayMs: 3000,
  autoDownloadHtml: false,
  includeLandingPageProof: false,
  stripFormValuesOnFreeze: true,
  customPromptNotes: '',
  enableLocalServerSync: true,
  localServerUrl: 'http://127.0.0.1:8787',
};

export const SETTINGS_STORAGE_KEY = 'dsar_policy_auditor_settings_v1';
