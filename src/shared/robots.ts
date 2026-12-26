import { AI_BOT_USER_AGENTS, DSAR_PATH_PATTERNS } from './constants';
import { sha256Hex } from './hash';
import type { LlmsTxtSummary, RobotsRule, RobotsTxtSummary } from './types';

interface ParsedGroup {
  userAgents: string[];
  rules: RobotsRule[];
}

/**
 * Parses a robots.txt body into User-agent groups with Allow/Disallow directives.
 */
export function parseRobotsGroups(rawText: string): ParsedGroup[] {
  const lines = rawText.split(/\r?\n/);
  const groups: ParsedGroup[] = [];
  let currentGroup: ParsedGroup | null = null;
  let seenDirectiveInGroup = false;

  for (const rawLine of lines) {
    const commentIndex = rawLine.indexOf('#');
    const line = (commentIndex >= 0 ? rawLine.slice(0, commentIndex) : rawLine).trim();
    if (!line) continue;

    const colonIndex = line.indexOf(':');
    if (colonIndex < 0) continue;

    const field = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (field === 'user-agent') {
      if (!currentGroup || seenDirectiveInGroup) {
        currentGroup = { userAgents: [], rules: [] };
        groups.push(currentGroup);
        seenDirectiveInGroup = false;
      }
      if (value) {
        currentGroup.userAgents.push(value);
      }
    } else if ((field === 'disallow' || field === 'allow') && currentGroup) {
      seenDirectiveInGroup = true;
      // Empty Disallow means "allow everything" in robots.txt spec
      if (value) {
        currentGroup.rules.push({
          directive: field,
          path: value,
        });
      }
    }
  }

  return groups;
}

/**
 * Matches a robots.txt rule pattern against a URL path (supports trailing "$" and "*" wildcards).
 */
export function robotsRuleMatchesPath(rulePath: string, urlPath: string): boolean {
  if (!rulePath) return false;
  const escaped = rulePath
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const anchoredEnd = rulePath.endsWith('$');
  const pattern = anchoredEnd ? `^${escaped.slice(0, -2)}$` : `^${escaped}`;
  try {
    return new RegExp(pattern).test(urlPath);
  } catch {
    return urlPath.startsWith(rulePath);
  }
}

/**
 * Evaluates whether a path is disallowed under a set of robots.txt rules using longest-match precedence.
 */
export function isPathDisallowedByRules(rules: RobotsRule[], pathOrUrl: string): boolean {
  let urlPath = pathOrUrl;
  try {
    if (/^https?:\/\//i.test(pathOrUrl)) {
      const parsed = new URL(pathOrUrl);
      urlPath = `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // Keep raw string
  }
  if (!urlPath.startsWith('/')) {
    urlPath = `/${urlPath}`;
  }

  let bestMatch: RobotsRule | null = null;
  for (const rule of rules) {
    if (!robotsRuleMatchesPath(rule.path, urlPath)) continue;
    if (!bestMatch) {
      bestMatch = rule;
    } else if (rule.path.length > bestMatch.path.length) {
      bestMatch = rule;
    } else if (
      rule.path.length === bestMatch.path.length &&
      rule.directive === 'allow' &&
      bestMatch.directive === 'disallow'
    ) {
      // RFC 9309: Allow takes precedence on equal length
      bestMatch = rule;
    }
  }

  return bestMatch?.directive === 'disallow';
}

/**
 * Checks whether a robots.txt summary disallows a given path/URL for wildcard crawlers ("*").
 */
export function isPathDisallowedForAll(
  robots: RobotsTxtSummary | undefined,
  pathOrUrl: string,
): boolean {
  if (!robots || !robots.present) return false;
  return isPathDisallowedByRules(robots.wildcardRules, pathOrUrl);
}

/**
 * Parses robots.txt content into a structured summary covering AI bots and DSAR-related path blocks.
 */
export async function analyzeRobotsTxt(
  url: string,
  httpStatus: number,
  rawText: string,
): Promise<RobotsTxtSummary> {
  const fetchedAtUtc = new Date().toISOString();
  const present = httpStatus >= 200 && httpStatus < 300 && rawText.trim().length > 0;
  const sha256 = await sha256Hex(rawText);

  if (!present) {
    return {
      url,
      fetchedAtUtc,
      httpStatus,
      present: false,
      rawText: '',
      sha256,
      blocksAllBots: false,
      blockedAiBots: [],
      dsarPathsBlocked: [],
      wildcardRules: [],
      disallowRulesCount: 0,
    };
  }

  const groups = parseRobotsGroups(rawText);
  const wildcardRules: RobotsRule[] = [];
  const blockedAiBotsSet = new Set<string>();
  const dsarBlockedSet = new Set<string>();
  let disallowRulesCount = 0;

  for (const group of groups) {
    const disallows = group.rules.filter((r) => r.directive === 'disallow');
    disallowRulesCount += disallows.length;

    const lowerAgents = group.userAgents.map((ua) => ua.toLowerCase());
    if (lowerAgents.includes('*')) {
      wildcardRules.push(...group.rules);
    }

    for (const knownAiBot of AI_BOT_USER_AGENTS) {
      if (lowerAgents.includes(knownAiBot.toLowerCase())) {
        if (isPathDisallowedByRules(group.rules, '/')) {
          blockedAiBotsSet.add(knownAiBot);
        }
      }
    }

    for (const rule of disallows) {
      const lowerPath = rule.path.toLowerCase();
      if (DSAR_PATH_PATTERNS.some((p) => lowerPath.includes(p))) {
        dsarBlockedSet.add(rule.path);
      }
    }
  }

  const blocksAllBots = isPathDisallowedByRules(wildcardRules, '/');

  // If wildcard blocks all bots, check if any DSAR paths are explicitly blocked or implicitly covered
  if (blocksAllBots) {
    for (const pattern of ['/opt-out', '/dsar', '/privacy']) {
      if (isPathDisallowedByRules(wildcardRules, pattern)) {
        dsarBlockedSet.add(`*:${pattern}`);
      }
    }
  }

  return {
    url,
    fetchedAtUtc,
    httpStatus,
    present: true,
    rawText,
    sha256,
    blocksAllBots,
    blockedAiBots: Array.from(blockedAiBotsSet).sort(),
    dsarPathsBlocked: Array.from(dsarBlockedSet).sort(),
    wildcardRules,
    disallowRulesCount,
  };
}

/**
 * Builds a structured summary for /llms.txt.
 */
export async function analyzeLlmsTxt(
  url: string,
  httpStatus: number,
  rawText: string,
): Promise<LlmsTxtSummary> {
  const fetchedAtUtc = new Date().toISOString();
  const trimmed = rawText.trim();
  // Guard against SPA soft-404 HTML pages returned for /llms.txt
  const looksLikeHtml = /^<!doctype html|^<html/i.test(trimmed);
  const present = httpStatus >= 200 && httpStatus < 300 && trimmed.length > 0 && !looksLikeHtml;
  const sha256 = await sha256Hex(present ? rawText : '');

  return {
    url,
    fetchedAtUtc,
    httpStatus,
    present,
    rawText: present ? rawText : '',
    sha256,
  };
}
