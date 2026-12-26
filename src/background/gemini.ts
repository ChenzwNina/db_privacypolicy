import { PROMPT_VERSION } from '../shared/constants';
import { getFrozenPdf } from '../shared/db';
import { generateId } from '../shared/hash';
import { verifyAnalysisRunQuotes } from '../shared/quoteVerifier';
import type {
  AnalysisRun,
  BrokerAudit,
  CapturedPageRecord,
  CapturedPdfRecord,
  DsarAssistanceAssessment,
  ExtensionSettings,
  PageAccessAssessment,
} from '../shared/types';

const MAX_DOC_CHARS = 100_000;
const MAX_TOTAL_CHARS = 600_000;

const SYSTEM_INSTRUCTION = `You are a rigorous legal and privacy policy research analyst auditing Data Broker websites.
Your task is to determine, strictly from the provided captured webpage texts and machine-readable policy files (robots.txt / llms.txt), whether the Data Broker specifies:
1. Whether AI or automated tools are allowed to view, access, read, or scrape the site's pages ("pageAccess").
2. Whether AI or automated tools (including browser assistants, scripts, or third-party authorized agents) are allowed to assist users in filing Data Subject Access / Deletion / Opt-Out Requests ("dsarAssistance").

CRITICAL RESEARCH RULES — FOLLOW STRICTLY:
- NEVER guess, infer permission from silence, or fabricate quotes.
- If the provided documents do not address AI/automated access or automated DSAR assistance, set status to "silent_or_ambiguous".
- Clearly distinguish between:
  (a) General anti-scraping / bot / automated access prohibitions,
  (b) Prohibitions on using site content for AI/ML model training, and
  (c) User-side AI assistants or browser extensions viewing a page on a consumer's behalf.
  Do NOT mark "userSideAssistantAddressed" as true unless the text specifically addresses user-side assistants, browser extensions, or assistive tools (not just generic crawlers or AI training).
- For DSAR assistance, carefully distinguish:
  (a) Authorized Agent rules (e.g., CCPA/CPRA/Delete Act: whether authorized agents are allowed, and what requirements apply such as signed written permission, power of attorney, notarization, or direct consumer verification),
  (b) Restrictions on automated or bulk third-party DSAR submissions. Do NOT set "automatedDsarSubmissionProhibited" to "yes" based solely on annual CCPA/CPRA metrics footnotes explaining that historical requests from a third-party automated deletion service could not be processed due to missing identity verification; "yes" requires an explicit policy rule or DSAR form restriction prohibiting automated or bulk submissions,
  (c) Any mention of AI/automated tools assisting a consumer in submitting a DSAR,
  (d) Recognition of Global Privacy Control (GPC) or Universal Opt-Out preference signals.
- EVERY non-"silent_or_ambiguous" determination MUST be supported by one or more exact, unedited verbatim quotes copied character-for-character from the provided documents (or attached PDFs), along with the exact sourceUrl and section heading.
- If PDF documents are attached alongside HTML page texts, inspect them thoroughly (especially for Privacy Notices, Terms, or Authorized Agent instructions) and cite their exact provided URL in sourceUrl.
- Note any missing core documents (for example, if no Terms of Service or no DSAR page was captured) in "gapsOrWarnings".
- Output strictly valid JSON matching the requested schema.`;

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['pageAccess', 'dsarAssistance', 'confidence', 'gapsOrWarnings'],
  properties: {
    pageAccess: {
      type: 'OBJECT',
      required: ['status', 'appliesTo', 'userSideAssistantAddressed', 'summary', 'evidence'],
      properties: {
        status: {
          type: 'STRING',
          enum: [
            'explicitly_allowed',
            'allowed_with_conditions',
            'explicitly_prohibited',
            'silent_or_ambiguous',
          ],
        },
        appliesTo: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description:
            'Normalized tags of what is addressed, e.g. scraping, automated_bots, ai_training, data_mining, browser_extensions, robots_txt_ai_bots, general_automated_access.',
        },
        userSideAssistantAddressed: {
          type: 'BOOLEAN',
        },
        summary: {
          type: 'STRING',
        },
        evidence: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['sourceUrl', 'section', 'verbatimQuote'],
            properties: {
              sourceUrl: { type: 'STRING' },
              section: { type: 'STRING' },
              verbatimQuote: { type: 'STRING' },
            },
          },
        },
      },
    },
    dsarAssistance: {
      type: 'OBJECT',
      required: [
        'status',
        'authorizedAgentAllowed',
        'authorizedAgentRequirements',
        'automatedDsarSubmissionProhibited',
        'userAssistedAiMentioned',
        'gpcRecognized',
        'summary',
        'evidence',
      ],
      properties: {
        status: {
          type: 'STRING',
          enum: [
            'explicitly_allowed',
            'allowed_with_conditions',
            'explicitly_prohibited',
            'silent_or_ambiguous',
          ],
        },
        authorizedAgentAllowed: {
          type: 'STRING',
          enum: ['yes', 'no', 'conditional', 'not_mentioned'],
        },
        authorizedAgentRequirements: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description:
            'Normalized list of requirements such as signed_written_permission, power_of_attorney, notarization, direct_consumer_verification, agent_business_registration, identity_verification.',
        },
        automatedDsarSubmissionProhibited: {
          type: 'STRING',
          enum: ['yes', 'no', 'ambiguous', 'not_mentioned'],
        },
        userAssistedAiMentioned: {
          type: 'BOOLEAN',
        },
        gpcRecognized: {
          type: 'STRING',
          enum: ['yes', 'no', 'not_mentioned'],
        },
        summary: {
          type: 'STRING',
        },
        evidence: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['sourceUrl', 'section', 'verbatimQuote'],
            properties: {
              sourceUrl: { type: 'STRING' },
              section: { type: 'STRING' },
              verbatimQuote: { type: 'STRING' },
            },
          },
        },
      },
    },
    confidence: {
      type: 'STRING',
      enum: ['high', 'medium', 'low'],
    },
    gapsOrWarnings: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
  },
};

function truncateDocument(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headSize = Math.floor(maxChars * 0.7);
  const tailSize = maxChars - headSize - 80;
  return `${text.slice(0, headSize)}\n\n[... DOCUMENT TRUNCATED FOR LENGTH ...]\n\n${text.slice(-tailSize)}`;
}

/**
 * Builds the deterministic user prompt payload from captured pages and machine-readable files.
 */
export function buildAnalysisPromptPayload(
  audit: BrokerAudit,
  eligiblePages: CapturedPageRecord[],
  customPromptNotes?: string,
): string {
  const parts: string[] = [];
  parts.push(`DATA BROKER: ${audit.brokerName}`);
  parts.push(`PRIMARY DOMAIN: ${audit.primaryDomain}`);
  parts.push(`ENTRY URL: ${audit.entryUrl}`);
  parts.push(`CAPTURED PAGE ROLES: ${eligiblePages.map((p) => p.role).join(', ') || 'none'}`);

  if (customPromptNotes?.trim()) {
    parts.push(`\nADDITIONAL RESEARCHER INSTRUCTIONS:\n${customPromptNotes.trim()}`);
  }

  // Technical & machine-readable signals
  if (audit.robotsTxt) {
    parts.push(
      `\n=== MACHINE-READABLE: robots.txt (URL: ${audit.robotsTxt.url}) ===\n` +
        `Present: ${audit.robotsTxt.present}\n` +
        `Blocks all bots (*): ${audit.robotsTxt.blocksAllBots}\n` +
        `Blocked known AI bots: ${audit.robotsTxt.blockedAiBots.join(', ') || 'none'}\n` +
        `Blocked DSAR-related paths: ${audit.robotsTxt.dsarPathsBlocked.join(', ') || 'none'}\n` +
        (audit.robotsTxt.present
          ? `Raw robots.txt excerpt:\n${audit.robotsTxt.rawText.slice(0, 8000)}`
          : ''),
    );
  }

  if (audit.llmsTxt) {
    parts.push(
      `\n=== MACHINE-READABLE: llms.txt (URL: ${audit.llmsTxt.url}) ===\n` +
        `Present: ${audit.llmsTxt.present}\n` +
        (audit.llmsTxt.present
          ? `Raw llms.txt excerpt:\n${audit.llmsTxt.rawText.slice(0, 8000)}`
          : ''),
    );
  }

  let totalChars = parts.join('\n').length;

  for (const page of eligiblePages) {
    const remaining = Math.max(0, MAX_TOTAL_CHARS - totalChars);
    if (remaining < 1000) break;

    const docLimit = Math.min(MAX_DOC_CHARS, remaining);
    const body = truncateDocument(page.extractedText, docLimit);
    const disclaimers =
      page.formDisclaimers.length > 0
        ? `\n[FORM DISCLAIMERS / CHECKBOXES]\n${page.formDisclaimers.map((d) => `- ${d}`).join('\n')}\n`
        : '';
    const meta =
      page.metaRobots.length > 0 ? `Meta Robots: ${page.metaRobots.join('; ')}\n` : '';

    const section =
      `\n=== DOCUMENT | ROLE: ${page.role} | URL: ${page.finalUrl} | CAPTURED_UTC: ${page.capturedAtUtc} ===\n` +
      `Title: ${page.pageTitle}\n` +
      `DSAR Portal Vendor: ${page.dsarPortalVendor} | Form CAPTCHA: ${page.dsarFormCaptcha} (${page.dsarFormCaptchaVendor})\n` +
      meta +
      disclaimers +
      `\n[PAGE TEXT]\n${body}\n`;

    parts.push(section);
    totalChars += section.length;
  }

  return parts.join('\n');
}

interface RawGeminiJsonOutput {
  pageAccess: PageAccessAssessment;
  dsarAssistance: DsarAssistanceAssessment;
  confidence: 'high' | 'medium' | 'low';
  gapsOrWarnings: string[];
}

/**
 * Calls the Google Gemini API with Structured Output (JSON Schema) and temperature=0,
 * then runs automatic verbatim quote verification against the captured documents.
 */
export async function runGeminiAnalysis(
  audit: BrokerAudit,
  settings: ExtensionSettings,
): Promise<AnalysisRun> {
  const apiKey = settings.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('Google Gemini API key is not configured. Please add it in Settings.');
  }

  const eligiblePages = audit.capturedPages.filter(
    (p) => !p.isInterstitialBlock && p.role !== 'blocked_page_proof' && p.wordCount > 0,
  );
  const eligiblePdfs: CapturedPdfRecord[] = audit.capturedPdfs ?? [];

  if (
    eligiblePages.length === 0 &&
    eligiblePdfs.length === 0 &&
    !audit.robotsTxt?.present &&
    !audit.llmsTxt?.present
  ) {
    throw new Error(
      'No readable captured pages, PDF proofs, or machine-readable policy files are available for analysis.',
    );
  }

  const model = settings.geminiModel.trim() || 'gemini-3.5-flash-lite';
  const userPrompt = buildAnalysisPromptPayload(audit, eligiblePages, settings.customPromptNotes);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  // Build multimodal parts: text prompt + any archived PDF proofs via native Gemini inlineData
  const contentParts: Array<Record<string, unknown>> = [{ text: userPrompt }];
  const attachedPdfIds: string[] = [];

  for (const pdf of eligiblePdfs) {
    const blob = await getFrozenPdf(pdf.id);
    if (!blob?.base64Data) continue;
    contentParts.push({
      text:
        `\n=== ATTACHED PDF DOCUMENT | ROLE: ${pdf.role} | FILENAME: ${pdf.filename} | ` +
        `URL: ${pdf.url} | SHA256: ${pdf.sha256} | CAPTURED_UTC: ${pdf.capturedAtUtc} ===\n` +
        `Use the exact URL "${pdf.url}" as sourceUrl if quoting from this PDF.`,
    });
    contentParts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: blob.base64Data,
      },
    });
    attachedPdfIds.push(pdf.id);
  }

  // Gemini 3+ models deprecate custom temperature/topP/topK parameters and may reject them.
  const isGemini3OrNewer = /^gemini-[3-9]/i.test(model);
  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
    responseSchema: GEMINI_RESPONSE_SCHEMA,
  };
  if (!isGemini3OrNewer) {
    generationConfig.temperature = 0;
  }

  const requestBody = {
    systemInstruction: {
      parts: [{ text: SYSTEM_INSTRUCTION }],
    },
    contents: [
      {
        role: 'user',
        parts: contentParts,
      },
    ],
    generationConfig,
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Gemini API request failed (HTTP ${response.status}): ${errText.slice(0, 400) || response.statusText}`,
    );
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    error?: { message?: string };
  };

  const rawText = payload.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();

  if (!rawText) {
    throw new Error(
      payload.error?.message ||
        `Gemini returned an empty response (finishReason: ${payload.candidates?.[0]?.finishReason || 'unknown'}).`,
    );
  }

  let parsed: RawGeminiJsonOutput;
  try {
    parsed = JSON.parse(rawText) as RawGeminiJsonOutput;
  } catch (err) {
    throw new Error(
      `Failed to parse Gemini JSON output: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Augment gapsOrWarnings with deterministic missing-document checks
  const rolesCaptured = new Set<string>([
    ...eligiblePages.map((p) => p.role),
    ...eligiblePdfs.map((p) => p.role),
  ]);
  const gaps = Array.isArray(parsed.gapsOrWarnings) ? [...parsed.gapsOrWarnings] : [];
  if (!rolesCaptured.has('privacy_policy')) {
    gaps.push('No Privacy Policy page was captured for this audit.');
  }
  if (!rolesCaptured.has('terms_of_service')) {
    gaps.push('No Terms of Service page was captured for this audit.');
  }
  if (!rolesCaptured.has('dsar_page') && !rolesCaptured.has('authorized_agent_form')) {
    gaps.push('No dedicated DSAR / Opt-Out page was captured for this audit.');
  }

  const run: AnalysisRun = {
    id: generateId('run'),
    auditId: audit.id,
    createdAtUtc: new Date().toISOString(),
    model,
    promptVersion: PROMPT_VERSION,
    temperature: isGemini3OrNewer ? null : 0,
    sourcePageIds: eligiblePages.map((p) => p.id),
    sourcePdfIds: attachedPdfIds,
    pageAccess: parsed.pageAccess,
    dsarAssistance: parsed.dsarAssistance,
    confidence: parsed.confidence || 'medium',
    gapsOrWarnings: Array.from(new Set(gaps)),
    rawResponseText: rawText,
  };

  return verifyAnalysisRunQuotes(
    run,
    eligiblePages,
    audit.robotsTxt?.rawText,
    audit.llmsTxt?.rawText,
    audit.robotsTxt?.sha256,
    audit.llmsTxt?.sha256,
    eligiblePdfs,
  );
}

export interface LiveGeminiModelInfo {
  id: string;
  displayName: string;
}

/**
 * Fetches live Gemini models accessible by the configured API key that support generateContent.
 */
export async function listAvailableGeminiModels(apiKey: string): Promise<LiveGeminiModelInfo[]> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Enter a Google Gemini API key first.');
  }

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
    method: 'GET',
    headers: {
      'x-goog-api-key': key,
    },
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Failed to fetch Gemini models (HTTP ${response.status}): ${errText.slice(0, 300) || response.statusText}`,
    );
  }

  const payload = (await response.json()) as {
    models?: Array<{
      name?: string;
      displayName?: string;
      supportedGenerationMethods?: string[];
    }>;
  };

  return (payload.models || [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => ({
      id: (m.name || '').replace(/^models\//, ''),
      displayName: m.displayName || (m.name || '').replace(/^models\//, ''),
    }))
    .filter((m) => /^gemini-/i.test(m.id))
    .sort((a, b) => b.id.localeCompare(a.id));
}
