import React from 'react';

const URL_SPLIT_REGEX = /(https?:\/\/[^\s<>()]+?)(?=[.,;:!?)]*(?:\s|$))/g;

/**
 * Renders plain text with any embedded http(s) URLs automatically converted into clickable links.
 */
export function LinkedText({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(URL_SPLIT_REGEX)) {
    const idx = match.index ?? 0;
    const url = match[1];
    if (idx > lastIndex) {
      parts.push(text.slice(lastIndex, idx));
    }
    parts.push(
      <a
        key={`${idx}-${url}`}
        href={url}
        target="_blank"
        rel="noreferrer"
        style={{ wordBreak: 'break-all', textDecoration: 'underline', fontWeight: 500 }}
      >
        {url}
      </a>,
    );
    lastIndex = idx + url.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <>{parts.length > 0 ? parts : text}</>;
}
