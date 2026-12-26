import { normalizeForMatching } from '../shared/quoteVerifier';

const HIGHLIGHT_CLASS = 'dsar-audit-quote-highlight';

function clearPreviousHighlights(doc: Document): void {
  const existing = Array.from(doc.querySelectorAll(`mark.${HIGHLIGHT_CLASS}`));
  for (const mark of existing) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(doc.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  }
}

/**
 * Searches the live document for a verbatim quote, highlights the matching element/snippet,
 * and smoothly scrolls it into view.
 */
export function highlightQuoteInDocument(doc: Document, quote: string): boolean {
  clearPreviousHighlights(doc);

  const normalizedQuote = normalizeForMatching(quote).replace(/^["']+|["']+$/g, '');
  if (!normalizedQuote || normalizedQuote.length < 8) return false;

  // Use a short distinctive anchor phrase (first ~70 chars) so minor trailing punctuation does not block matching
  const anchor = normalizedQuote.slice(0, Math.min(72, normalizedQuote.length));

  const blockCandidates = Array.from(
    doc.body?.querySelectorAll('p, li, div, td, dd, blockquote, span, section') ?? [],
  );

  // Prefer the smallest (most specific) element whose text contains the anchor
  let bestEl: HTMLElement | null = null;
  let bestLength = Number.POSITIVE_INFINITY;

  for (const el of blockCandidates) {
    const htmlEl = el as HTMLElement;
    if (!htmlEl.innerText && !htmlEl.textContent) continue;
    const normText = normalizeForMatching(htmlEl.innerText || htmlEl.textContent || '');
    if (normText.includes(anchor) && normText.length < bestLength) {
      bestEl = htmlEl;
      bestLength = normText.length;
    }
  }

  if (!bestEl) return false;

  // Try to wrap the exact text node match if found inside a single text node; otherwise highlight the element box
  const walker = doc.createTreeWalker(bestEl, NodeFilter.SHOW_TEXT);
  let textNode: Node | null = walker.nextNode();
  const shortAnchor = anchor.slice(0, 36);

  while (textNode) {
    const raw = textNode.textContent || '';
    const normNode = normalizeForMatching(raw);
    if (normNode.includes(shortAnchor)) {
      const mark = doc.createElement('mark');
      mark.className = HIGHLIGHT_CLASS;
      mark.setAttribute(
        'style',
        'background:#fde047;color:#0f172a;padding:2px 4px;border-radius:3px;box-shadow:0 0 0 2px #f59e0b;',
      );
      mark.textContent = raw;
      textNode.parentNode?.replaceChild(mark, textNode);
      mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return true;
    }
    textNode = walker.nextNode();
  }

  // Fallback: outline the matched block container
  bestEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const prevOutline = bestEl.style.outline;
  const prevBg = bestEl.style.backgroundColor;
  bestEl.style.outline = '3px solid #f59e0b';
  bestEl.style.backgroundColor = 'rgba(253, 224, 71, 0.35)';
  setTimeout(() => {
    bestEl!.style.outline = prevOutline;
    bestEl!.style.backgroundColor = prevBg;
  }, 5000);

  return true;
}
