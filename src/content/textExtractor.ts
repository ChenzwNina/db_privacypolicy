export interface ExtractedPageText {
  extractedText: string;
  wordCount: number;
  formDisclaimers: string[];
  metaRobots: string[];
}

const DISCLAIMER_KEYWORDS =
  /\b(automat|bot|robot|script|scrap|agent|authorized|certif|perjury|identity|verif|third[\s-]*party|consumer|behalf|ai|artificial intelligence|opt[\s-]*out|delete|dsar|ccpa|cpra|gpc|global privacy)\b/i;

/**
 * Extracts clean readable text, DSAR form disclaimers/checkboxes, and meta robots directives from a Document.
 */
export function extractPageContent(doc: Document): ExtractedPageText {
  // 1. Collect meta robots directives
  const metaRobots = Array.from(
    doc.querySelectorAll<HTMLMetaElement>('meta[name="robots" i], meta[name="googlebot" i], meta[name="gptbot" i]'),
  )
    .map((m) => `${m.getAttribute('name') || 'robots'}: ${m.getAttribute('content') || ''}`.trim())
    .filter(Boolean);

  // 2. Collect form disclaimers, checkbox labels, and submission notices
  const disclaimerSet = new Set<string>();
  const formEls = Array.from(doc.querySelectorAll('form, [role="form"]'));
  for (const form of formEls) {
    const candidates = Array.from(
      form.querySelectorAll('label, p, small, legend, [role="checkbox"], [class*="disclaimer" i], [class*="notice" i]'),
    );
    for (const el of candidates) {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length >= 15 && txt.length <= 800 && DISCLAIMER_KEYWORDS.test(txt)) {
        disclaimerSet.add(txt);
      }
    }
  }

  // 3. Extract clean readable text from a cloned body so we never mutate the live page
  const bodyClone = doc.body?.cloneNode(true) as HTMLElement | null;
  let extractedText = '';
  if (bodyClone) {
    const removeSelectors = [
      'script',
      'style',
      'noscript',
      'svg',
      'template',
      'iframe',
      'canvas',
      '[aria-hidden="true"]',
      '[hidden]',
    ];
    for (const sel of removeSelectors) {
      bodyClone.querySelectorAll(sel).forEach((el) => el.remove());
    }

    // Preserve clear paragraph breaks around block elements
    const blockTags = new Set([
      'P',
      'DIV',
      'SECTION',
      'ARTICLE',
      'MAIN',
      'HEADER',
      'FOOTER',
      'LI',
      'TR',
      'H1',
      'H2',
      'H3',
      'H4',
      'H5',
      'H6',
      'BR',
      'BLOCKQUOTE',
    ]);

    const headingLevels: Record<string, string> = {
      H1: '# ',
      H2: '## ',
      H3: '### ',
      H4: '#### ',
      H5: '##### ',
      H6: '###### ',
    };

    const lines: string[] = [];
    const walker = doc.createTreeWalker(bodyClone, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let currentLine = '';
    let activeHeadingPrefix = '';

    const flushLine = () => {
      const trimmed = currentLine.trim();
      if (trimmed) {
        lines.push(`${activeHeadingPrefix}${trimmed}`);
      }
      currentLine = '';
      activeHeadingPrefix = '';
    };

    let node: Node | null = walker.nextNode();
    while (node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as Element).tagName;
        if (blockTags.has(tag)) {
          flushLine();
          if (headingLevels[tag]) {
            activeHeadingPrefix = headingLevels[tag];
          }
        }
      } else if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent || '').replace(/\s+/g, ' ');
        if (text.trim()) {
          currentLine += (currentLine && !currentLine.endsWith(' ') ? ' ' : '') + text.trim();
        }
      }
      node = walker.nextNode();
    }
    flushLine();

    extractedText = lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const wordCount = extractedText ? extractedText.split(/\s+/).filter(Boolean).length : 0;

  return {
    extractedText,
    wordCount,
    formDisclaimers: Array.from(disclaimerSet).slice(0, 30),
    metaRobots,
  };
}
