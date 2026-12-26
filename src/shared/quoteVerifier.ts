import type {
  AnalysisRun,
  CapturedPageRecord,
  CapturedPdfRecord,
  EvidenceQuote,
  QuoteVerificationStatus,
} from './types';

/**
 * Normalizes typography and whitespace so minor quote/dash/spacing differences do not cause false negatives.
 */
export function normalizeForMatching(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Tokenizes normalized text into alphanumeric words for fuzzy verification.
 */
function tokenize(normalized: string): string[] {
  return normalized
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * Verifies whether a verbatim quote appears in a captured page's text (exact normalized or fuzzy window match).
 */
export function verifyQuoteAgainstText(
  quote: string,
  pageText: string,
): QuoteVerificationStatus {
  const normQuote = normalizeForMatching(quote);
  const normPage = normalizeForMatching(pageText);

  if (!normQuote || !normPage) {
    return 'unverified';
  }

  // Strip surrounding quotation marks if the LLM wrapped the quote in quotes
  const unwrappedQuote = normQuote.replace(/^["']+|["']+$/g, '').trim();
  if (!unwrappedQuote) {
    return 'unverified';
  }

  if (normPage.includes(unwrappedQuote)) {
    return 'verified_exact';
  }

  // Handle ellipses ("...") where LLM elided a middle clause
  if (unwrappedQuote.includes('...')) {
    const segments = unwrappedQuote
      .split(/\s*\.{3,}\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);
    if (segments.length >= 2 && segments.every((seg) => normPage.includes(seg))) {
      return 'verified_fuzzy';
    }
  }

  // Token-overlap sliding window check for minor punctuation or formatting drift
  const quoteTokens = tokenize(unwrappedQuote);
  if (quoteTokens.length < 5) {
    return 'unverified';
  }
  const pageTokens = tokenize(normPage);
  if (pageTokens.length < quoteTokens.length) {
    return 'unverified';
  }

  const quoteSet = new Set(quoteTokens);
  const windowSize = Math.min(pageTokens.length, Math.ceil(quoteTokens.length * 1.25));

  // Build quick inverted-index candidate start positions from rare/first tokens
  const anchorTokens = quoteTokens.slice(0, Math.min(4, quoteTokens.length));
  const candidateStarts = new Set<number>();
  for (let i = 0; i < pageTokens.length; i++) {
    if (anchorTokens.includes(pageTokens[i])) {
      candidateStarts.add(Math.max(0, i - 3));
    }
  }

  for (const start of candidateStarts) {
    const end = Math.min(pageTokens.length, start + windowSize);
    let hits = 0;
    const seenInWindow = new Set<string>();
    for (let j = start; j < end; j++) {
      const tok = pageTokens[j];
      if (quoteSet.has(tok) && !seenInWindow.has(tok)) {
        seenInWindow.add(tok);
        hits++;
      }
    }
    const recall = hits / quoteSet.size;
    if (recall >= 0.85) {
      return 'verified_fuzzy';
    }
  }

  return 'unverified';
}

export interface QuoteMatchDetails {
  status: QuoteVerificationStatus;
  matchedHeading?: string;
}

/**
 * Finds the nearest preceding Markdown heading line ("# Heading") for a matched quote in structured extracted text.
 */
function findNearestHeading(rawPageText: string, quote: string): string | undefined {
  const unwrapped = normalizeForMatching(quote).replace(/^["']+|["']+$/g, '').trim();
  if (!unwrapped) return undefined;

  const lines = rawPageText.split(/\r?\n/);
  const anchor = unwrapped.slice(0, Math.min(48, unwrapped.length));
  const anchorTokens = tokenize(anchor).slice(0, 6);

  let currentHeading: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      currentHeading = headingMatch[1].trim();
      continue;
    }

    // Check current line + next line combined in case the quote wraps across a paragraph break
    const windowText = normalizeForMatching(`${trimmed} ${lines[i + 1] || ''}`);
    if (windowText.includes(anchor)) {
      return currentHeading;
    }
    if (
      anchorTokens.length >= 4 &&
      anchorTokens.filter((t) => windowText.includes(t)).length >= Math.ceil(anchorTokens.length * 0.8)
    ) {
      return currentHeading;
    }
  }
  return undefined;
}

/**
 * Verifies a quote against page text and deterministically locates the nearest DOM heading when matched.
 */
export function verifyQuoteWithDetails(quote: string, pageText: string): QuoteMatchDetails {
  const status = verifyQuoteAgainstText(quote, pageText);
  if (status === 'unverified') {
    return { status };
  }
  return {
    status,
    matchedHeading: findNearestHeading(pageText, quote),
  };
}

function verifySingleEvidence(
  item: EvidenceQuote,
  pages: CapturedPageRecord[],
  robotsRawText?: string,
  llmsRawText?: string,
  robotsSha256?: string,
  llmsSha256?: string,
  pdfs: CapturedPdfRecord[] = [],
): EvidenceQuote {
  // Check if quote cites an attached PDF proof directly
  const matchedPdf = pdfs.find(
    (pdf) =>
      pdf.url === item.sourceUrl ||
      (item.sourceUrl && item.sourceUrl.toLowerCase().endsWith(pdf.filename.toLowerCase())),
  );
  if (matchedPdf) {
    return {
      ...item,
      verificationStatus: 'pdf_attached',
      matchedUrl: matchedPdf.url,
      matchedPageId: matchedPdf.id,
      matchedPageRole: 'pdf_document',
      matchedHtmlSha256: matchedPdf.sha256,
      matchedHtmlFilename: matchedPdf.filename,
      matchedHeading: item.section || matchedPdf.title,
    };
  }

  // Prioritize the page whose URL matches sourceUrl
  const prioritized = [...pages].sort((a, b) => {
    const aMatch =
      a.finalUrl === item.sourceUrl || a.requestedUrl === item.sourceUrl ? 0 : 1;
    const bMatch =
      b.finalUrl === item.sourceUrl || b.requestedUrl === item.sourceUrl ? 0 : 1;
    return aMatch - bMatch;
  });

  let bestMatch: Partial<EvidenceQuote> = { verificationStatus: 'unverified' };

  for (const page of prioritized) {
    const combinedText = `${page.extractedText}\n${page.formDisclaimers.join('\n')}`;
    const details = verifyQuoteWithDetails(item.verbatimQuote, combinedText);
    if (details.status === 'verified_exact') {
      return {
        ...item,
        verificationStatus: 'verified_exact',
        matchedUrl: page.finalUrl,
        matchedPageId: page.id,
        matchedPageRole: page.role,
        matchedHtmlSha256: page.htmlSha256,
        matchedHeading: details.matchedHeading,
      };
    }
    if (details.status === 'verified_fuzzy' && bestMatch.verificationStatus === 'unverified') {
      bestMatch = {
        verificationStatus: 'verified_fuzzy',
        matchedUrl: page.finalUrl,
        matchedPageId: page.id,
        matchedPageRole: page.role,
        matchedHtmlSha256: page.htmlSha256,
        matchedHeading: details.matchedHeading,
      };
    }
  }

  if (robotsRawText) {
    const status = verifyQuoteAgainstText(item.verbatimQuote, robotsRawText);
    if (
      status === 'verified_exact' ||
      (status === 'verified_fuzzy' && bestMatch.verificationStatus === 'unverified')
    ) {
      return {
        ...item,
        verificationStatus: status,
        matchedUrl: item.sourceUrl,
        matchedPageRole: 'robots_txt',
        matchedHtmlSha256: robotsSha256,
        matchedHeading: 'robots.txt',
      };
    }
  }

  if (llmsRawText) {
    const status = verifyQuoteAgainstText(item.verbatimQuote, llmsRawText);
    if (
      status === 'verified_exact' ||
      (status === 'verified_fuzzy' && bestMatch.verificationStatus === 'unverified')
    ) {
      return {
        ...item,
        verificationStatus: status,
        matchedUrl: item.sourceUrl,
        matchedPageRole: 'llms_txt',
        matchedHtmlSha256: llmsSha256,
        matchedHeading: 'llms.txt',
      };
    }
  }

  return {
    ...item,
    ...bestMatch,
  };
}

/**
 * Verifies all evidence quotes in an AnalysisRun against the captured pages and machine-readable texts,
 * attaching deterministic HTML file ID, role, SHA-256 hash, and nearest section heading metadata.
 */
export function verifyAnalysisRunQuotes(
  run: AnalysisRun,
  pages: CapturedPageRecord[],
  robotsRawText?: string,
  llmsRawText?: string,
  robotsSha256?: string,
  llmsSha256?: string,
  pdfs: CapturedPdfRecord[] = [],
): AnalysisRun {
  return {
    ...run,
    pageAccess: {
      ...run.pageAccess,
      evidence: run.pageAccess.evidence.map((ev) =>
        verifySingleEvidence(ev, pages, robotsRawText, llmsRawText, robotsSha256, llmsSha256, pdfs),
      ),
    },
    dsarAssistance: {
      ...run.dsarAssistance,
      evidence: run.dsarAssistance.evidence.map((ev) =>
        verifySingleEvidence(ev, pages, robotsRawText, llmsRawText, robotsSha256, llmsSha256, pdfs),
      ),
    },
  };
}
