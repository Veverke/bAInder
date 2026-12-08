/**
 * Tests for src/lib/config/platforms.js -- the SINGLE SOURCE OF TRUTH for
 * supported AI chat platforms.
 *
 * These tests protect the centralisation itself: detectPlatform,
 * detectSource, isSpecificChatUrl, compare mode, the save-banner, source
 * labels, chat validation and the generated manifest all derive from the same
 * table, so a mistake here breaks every consumer at once.
 */

import { describe, it, expect } from 'vitest';
import {
  PLATFORMS,
  PLATFORM_IDS,
  PLATFORM_LABELS,
  ASSET_HOST_PATTERNS,
  findPlatform,
  detectPlatformId,
  detectSourceFromUrl,
  getPlatformLabel,
  isSupportedUrl,
  getContentScriptMatchPatterns,
  getHostPermissionPatterns,
  isSpecificChatUrl,
  getCompareTargets,
} from '../src/lib/config/platforms.js';

// --- Table shape -------------------------------------------------------------

describe('PLATFORMS table contract', () => {
  it('every platform has the required fields', () => {
    for (const p of PLATFORMS) {
      expect(typeof p.id, `${p.id} id`).toBe('string');
      expect(typeof p.label, `${p.id} label`).toBe('string');
      expect(Array.isArray(p.hosts), `${p.id} hosts`).toBe(true);
      expect(p.hosts.length, `${p.id} hosts non-empty`).toBeGreaterThan(0);
      expect(p.homeUrl, `${p.id} homeUrl`).toMatch(/^https:\/\//);
    }
  });

  it('platform ids are unique', () => {
    expect(new Set(PLATFORM_IDS).size).toBe(PLATFORM_IDS.length);
  });

  it('no host is claimed by two platforms', () => {
    const seen = new Map();
    for (const p of PLATFORMS) {
      for (const host of p.hosts) {
        expect(seen.has(host), `${host} claimed by ${seen.get(host)} and ${p.id}`).toBe(false);
        seen.set(host, p.id);
      }
    }
  });

  it('every host is a bare lowercase hostname, never a URL or a pattern', () => {
    for (const p of PLATFORMS) {
      for (const host of p.hosts) {
        expect(host, `${p.id}: ${host}`).not.toMatch(/[:/*]/);
        expect(host).toBe(host.toLowerCase());
      }
    }
  });
});

// --- Copilot regression: the three Microsoft hosts ---------------------------

describe('Copilot hosts (regression: copilot.cloud.microsoft)', () => {
  it.each([
    'copilot.microsoft.com',
    'copilot.cloud.microsoft',
    'm365.cloud.microsoft',
  ])('resolves %s to the copilot platform', host => {
    expect(detectPlatformId(host)).toBe('copilot');
  });

  it('covers all three hosts so a Microsoft host migration needs no code change', () => {
    const copilot = PLATFORMS.find(p => p.id === 'copilot');
    expect(copilot.hosts).toEqual(
      expect.arrayContaining(['copilot.microsoft.com', 'copilot.cloud.microsoft', 'm365.cloud.microsoft']),
    );
  });
});

// --- Detection ---------------------------------------------------------------

describe('detectPlatformId()', () => {
  it('returns null for unsupported or empty input', () => {
    expect(detectPlatformId(null)).toBeNull();
    expect(detectPlatformId(undefined)).toBeNull();
    expect(detectPlatformId('')).toBeNull();
    expect(detectPlatformId(42)).toBeNull();
    expect(detectPlatformId('example.com')).toBeNull();
  });

  it('accepts a bare hostname or a full URL', () => {
    expect(detectPlatformId('claude.ai')).toBe('claude');
    expect(detectPlatformId('https://claude.ai/chat/abc')).toBe('claude');
  });

  it('is case-insensitive', () => {
    expect(detectPlatformId('CHAT.OPENAI.COM')).toBe('chatgpt');
    expect(detectPlatformId('Claude.AI')).toBe('claude');
  });

  it('matches subdomains', () => {
    expect(detectPlatformId('www.chatgpt.com')).toBe('chatgpt');
    expect(detectPlatformId('www.perplexity.ai')).toBe('perplexity');
  });
});

describe('findPlatform()', () => {
  it('returns the full config object', () => {
    const p = findPlatform('https://gemini.google.com/app');
    expect(p.id).toBe('gemini');
    expect(p.label).toBe('Gemini');
  });
});

describe('detectSourceFromUrl()', () => {
  it('defaults to "unknown"', () => {
    expect(detectSourceFromUrl(null)).toBe('unknown');
    expect(detectSourceFromUrl('https://example.com')).toBe('unknown');
  });

  it('maps a host to its platform id', () => {
    expect(detectSourceFromUrl('https://copilot.cloud.microsoft/chat')).toBe('copilot');
  });
});

describe('getPlatformLabel() and PLATFORM_LABELS', () => {
  it('exposes a label for every id', () => {
    for (const id of PLATFORM_IDS) {
      expect(PLATFORM_LABELS[id]).toBeTruthy();
      expect(getPlatformLabel(id)).toBe(PLATFORM_LABELS[id]);
    }
  });

  it('returns null for unknown ids', () => {
    expect(getPlatformLabel('nope')).toBeNull();
    expect(getPlatformLabel(undefined)).toBeNull();
  });
});

describe('isSupportedUrl()', () => {
  it('is true for every platform host', () => {
    for (const p of PLATFORMS) {
      for (const host of p.hosts) {
        expect(isSupportedUrl(`https://${host}/`), host).toBe(true);
      }
    }
  });

  it('is false for asset-only hosts', () => {
    expect(isSupportedUrl('https://th.bing.com/x.png')).toBe(false);
  });

  it('is false for anything else', () => {
    expect(isSupportedUrl('https://example.com')).toBe(false);
    expect(isSupportedUrl('')).toBe(false);
  });
});


// --- Generated manifest values ----------------------------------------------

describe('manifest generation', () => {
  it('emits one https match pattern per host', () => {
    const expected = PLATFORMS.flatMap(p => p.hosts.map(h => `https://${h}/*`));
    expect(getContentScriptMatchPatterns()).toEqual(expected);
  });

  it('host permissions are the chat surfaces plus the asset origins', () => {
    expect(getHostPermissionPatterns())
      .toEqual([...getContentScriptMatchPatterns(), ...ASSET_HOST_PATTERNS]);
  });

  it('contains no duplicates', () => {
    const perms = getHostPermissionPatterns();
    expect(new Set(perms).size).toBe(perms.length);
  });

  it('keeps asset origins out of the content-script matches', () => {
    const matches = getContentScriptMatchPatterns();
    for (const asset of ASSET_HOST_PATTERNS) {
      expect(matches).not.toContain(asset);
    }
  });
});

// --- Conversation URL specificity -------------------------------------------

describe('isSpecificChatUrl()', () => {
  it('is true for platforms with a per-conversation path', () => {
    expect(isSpecificChatUrl('https://chatgpt.com/c/abc123')).toBe(true);
    expect(isSpecificChatUrl('https://claude.ai/chat/xyz-789')).toBe(true);
    expect(isSpecificChatUrl('https://gemini.google.com/app/abc')).toBe(true);
    expect(isSpecificChatUrl('https://chat.deepseek.com/a/chat/s/1')).toBe(true);
    expect(isSpecificChatUrl('https://www.perplexity.ai/search/abc')).toBe(true);
  });

  it('is false for Copilot base URLs -- the URL cannot identify a conversation', () => {
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat')).toBe(false);
    expect(isSpecificChatUrl('https://copilot.cloud.microsoft/')).toBe(false);
    expect(isSpecificChatUrl('https://copilot.cloud.microsoft/chat?locale=en-US')).toBe(false);
    expect(isSpecificChatUrl('https://copilot.microsoft.com/')).toBe(false);
  });

  it('is true for Copilot when a conversation param is present', () => {
    expect(isSpecificChatUrl('https://copilot.cloud.microsoft/chat?conversationId=foo')).toBe(true);
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat?entityid=abc')).toBe(true);
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat?EntityId=abc')).toBe(true);
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat?ThreadId=xyz')).toBe(true);
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat?chatId=bar')).toBe(true);
    expect(isSpecificChatUrl('https://m365.cloud.microsoft/chat?a=1&entityid=xyz')).toBe(true);
  });

  it('is false for falsy or malformed input', () => {
    expect(isSpecificChatUrl('')).toBe(false);
    expect(isSpecificChatUrl(null)).toBe(false);
    expect(isSpecificChatUrl(undefined)).toBe(false);
    expect(isSpecificChatUrl('not-a-url')).toBe(false);
    expect(isSpecificChatUrl('/chat?entityid=abc')).toBe(false);
  });

  it('derives the "needs conversation params" rule from the table, not a host list', () => {
    expect(PLATFORMS.filter(p => p.conversationParams?.length).map(p => p.id)).toEqual(['copilot']);
  });
});

// --- Compare mode targets ---------------------------------------------------

describe('getCompareTargets()', () => {
  it('excludes platforms that cannot receive an injected prompt', () => {
    const ids = getCompareTargets().map(t => t.id);
    expect(ids).not.toContain('claude');
    expect(ids).toEqual(['chatgpt', 'gemini', 'copilot', 'perplexity', 'deepseek']);
  });

  it('provides the shape compare.js expects', () => {
    for (const t of getCompareTargets()) {
      expect(t).toEqual({
        id: expect.any(String),
        label: expect.any(String),
        url: expect.stringMatching(/^https:\/\//),
        patterns: expect.any(Array),
      });
      expect(t.patterns.length).toBeGreaterThan(0);
    }
  });

  it('includes every host of the platform (Copilot: all three)', () => {
    const copilot = getCompareTargets().find(t => t.id === 'copilot');
    expect(copilot.patterns).toEqual(
      expect.arrayContaining(['copilot.microsoft.com', 'copilot.cloud.microsoft', 'm365.cloud.microsoft']),
    );
  });
});

