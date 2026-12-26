import type {
  ContentCaptureResponse,
  ContentInspectResponse,
  ContentMessage,
} from '../shared/messaging';
import { detectChallengesAndVendors } from './challengeDetector';
import { highlightQuoteInDocument } from './highlighter';
import { freezeDocumentToSingleFileHtml } from './htmlFreezer';
import {
  discoverDepth2PolicyLinks,
  discoverPolicyLinks,
  discoverPolicyPdfLinks,
} from './linkDiscovery';
import { extractPageContent } from './textExtractor';

declare global {
  interface Window {
    __DSAR_POLICY_AUDITOR_INITIALIZED__?: boolean;
  }
}

function inspectCurrentPage(): ContentInspectResponse {
  const finalUrl = window.location.href;
  const pageTitle = document.title || finalUrl;
  const extracted = extractPageContent(document);
  const signals = detectChallengesAndVendors(document, finalUrl, extracted.wordCount);
  const discoveredLinks = signals.isInterstitialBlock
    ? []
    : discoverPolicyLinks(document, finalUrl, 5);
  const discoveredDepth2Links = signals.isInterstitialBlock
    ? []
    : discoverDepth2PolicyLinks(document, finalUrl, 16);
  const discoveredPdfLinks = signals.isInterstitialBlock
    ? []
    : discoverPolicyPdfLinks(document, finalUrl);

  return {
    finalUrl,
    pageTitle,
    discoveredLinks,
    discoveredDepth2Links,
    discoveredPdfLinks,
    challengeDetected: signals.challengeDetected,
    challengeVendor: signals.challengeVendor,
    isInterstitialBlock: signals.isInterstitialBlock,
    dsarFormCaptcha: signals.dsarFormCaptcha,
    dsarFormCaptchaVendor: signals.dsarFormCaptchaVendor,
    dsarPortalVendor: signals.dsarPortalVendor,
    wordCount: extracted.wordCount,
  };
}

async function captureCurrentPage(stripFormValues: boolean): Promise<ContentCaptureResponse> {
  const finalUrl = window.location.href;
  const pageTitle = document.title || finalUrl;
  const extracted = extractPageContent(document);
  const signals = detectChallengesAndVendors(document, finalUrl, extracted.wordCount);
  const discoveredLinks = signals.isInterstitialBlock
    ? []
    : discoverPolicyLinks(document, finalUrl, 5);
  const discoveredDepth2Links = signals.isInterstitialBlock
    ? []
    : discoverDepth2PolicyLinks(document, finalUrl, 16);
  const discoveredPdfLinks = signals.isInterstitialBlock
    ? []
    : discoverPolicyPdfLinks(document, finalUrl);

  const frozen = await freezeDocumentToSingleFileHtml(document, finalUrl, {
    stripFormValues,
    includeProvenanceBanner: true,
  });

  return {
    finalUrl,
    pageTitle,
    discoveredLinks,
    discoveredDepth2Links,
    discoveredPdfLinks,
    challengeDetected: signals.challengeDetected,
    challengeVendor: signals.challengeVendor,
    isInterstitialBlock: signals.isInterstitialBlock,
    dsarFormCaptcha: signals.dsarFormCaptcha,
    dsarFormCaptchaVendor: signals.dsarFormCaptchaVendor,
    dsarPortalVendor: signals.dsarPortalVendor,
    wordCount: extracted.wordCount,
    capturedAtUtc: frozen.capturedAtUtc,
    localTimezoneOffset: frozen.localTimezoneOffset,
    userAgent: navigator.userAgent,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    extractedText: extracted.extractedText,
    formDisclaimers: extracted.formDisclaimers,
    metaRobots: extracted.metaRobots,
    frozenHtml: frozen.frozenHtml,
    htmlSha256: frozen.sha256,
    htmlByteLength: frozen.byteLength,
  };
}

if (!window.__DSAR_POLICY_AUDITOR_INITIALIZED__) {
  window.__DSAR_POLICY_AUDITOR_INITIALIZED__ = true;

  chrome.runtime.onMessage.addListener((message: ContentMessage, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'CONTENT_PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CONTENT_INSPECT_PAGE') {
      try {
        const data = inspectCurrentPage();
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to inspect page.',
        });
      }
      return false;
    }

    if (message.type === 'CONTENT_CAPTURE_PAGE') {
      captureCurrentPage(message.stripFormValues)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to capture page proof.',
          }),
        );
      return true;
    }

    if (message.type === 'CONTENT_HIGHLIGHT_QUOTE') {
      const matched = highlightQuoteInDocument(document, message.quote);
      sendResponse({ ok: true, data: { matched } });
      return false;
    }

    return false;
  });
}
