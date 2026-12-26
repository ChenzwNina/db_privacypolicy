import { describe, expect, it } from 'vitest';
import {
  analyzeLlmsTxt,
  analyzeRobotsTxt,
  isPathDisallowedForAll,
} from '../src/shared/robots';

describe('robots.txt and llms.txt analysis', () => {
  it('detects blocked AI bots and disallowed DSAR paths', async () => {
    const raw = `
# Policy directives
User-agent: GPTBot
Disallow: /

User-agent: ClaudeBot
Disallow: /

User-agent: *
Disallow: /opt-out
Disallow: /dsar/
Allow: /opt-out/info
`;
    const summary = await analyzeRobotsTxt('https://broker.example/robots.txt', 200, raw);

    expect(summary.present).toBe(true);
    expect(summary.blocksAllBots).toBe(false);
    expect(summary.blockedAiBots).toEqual(['ClaudeBot', 'GPTBot']);
    expect(summary.dsarPathsBlocked).toEqual(['/dsar/', '/opt-out']);

    expect(isPathDisallowedForAll(summary, 'https://broker.example/opt-out')).toBe(true);
    expect(isPathDisallowedForAll(summary, 'https://broker.example/opt-out/info')).toBe(false);
    expect(isPathDisallowedForAll(summary, 'https://broker.example/privacy')).toBe(false);
  });

  it('flags wildcard full-site disallow', async () => {
    const raw = `
User-agent: *
Disallow: /
`;
    const summary = await analyzeRobotsTxt('https://broker.example/robots.txt', 200, raw);
    expect(summary.blocksAllBots).toBe(true);
    expect(isPathDisallowedForAll(summary, '/privacy')).toBe(true);
  });

  it('ignores soft-404 HTML returned for llms.txt', async () => {
    const summary = await analyzeLlmsTxt(
      'https://broker.example/llms.txt',
      200,
      '<!DOCTYPE html><html><body>Not Found</body></html>',
    );
    expect(summary.present).toBe(false);
  });

  it('accepts valid markdown llms.txt', async () => {
    const summary = await analyzeLlmsTxt(
      'https://broker.example/llms.txt',
      200,
      '# Example Broker\n> Guidance for LLM assistants\n- /privacy',
    );
    expect(summary.present).toBe(true);
    expect(summary.sha256).toHaveLength(64);
  });
});
