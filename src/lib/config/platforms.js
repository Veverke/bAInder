/**
 * platforms.js — SINGLE SOURCE OF TRUTH for every supported AI chat platform.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The list of supported hosts used to be hard-coded in eight different places
 * (three copies of `detectPlatform()`, `detectSource()`, the context-menu URL
 * patterns, compare-mode targets, the save-banner regexes, the source-label
 * maps, chat validation, and the extension manifest).  Adding a platform — or
 * merely a new domain for an existing platform, e.g. the
 * `m365.cloud.microsoft` → `copilot.cloud.microsoft` migration — required
 * editing all of them, and missing one silently broke the feature that read it.
 *
 * ⚠️ TO ADD OR CHANGE A PLATFORM, EDIT `PLATFORMS` BELOW. NOTHING ELSE.
 *
 * Everything else is derived from this table:
 *
 *   • `manifest.json` → `host_permissions` + `content_scripts[].matches`
 *     Generated at build time by `vite.config.js` (which imports this module
 *     directly in Node). Those keys are intentionally *absent* from
 *     `manifest.json` so they cannot drift.
 *   • `detectPlatform()` / `detectSource()` / `isSupportedUrl()`
 *   • compare-mode targets (`AI_TARGETS`)
 *   • save-banner platform name
 *   • `SOURCE_LABELS` maps in the reader, side panel and renderer
 *   • `PLATFORM_IDS` for chat-record validation
 *
 * CONSTRAINTS
 * -----------
 * This module MUST stay free of browser-API and DOM access, because
 * `vite.config.js` imports it in plain Node to generate the manifest.  It is
 * also imported by the classic (non-module) content scripts, so it must remain
 * side-effect free and dependency free.
 */

/**
 * @typedef {Object} PlatformConfig
 * @property {string}   id          Stable identifier — persisted as `chat.source`. Never rename.
 * @property {string}   label       Human-readable name shown in the UI.
 * @property {string[]} hosts       Hostnames that serve this platform. Matched with
 *                                  `String.includes()` on the lower-cased hostname, so
 *                                  `example.ai` also matches `www.example.ai`.
 * @property {string}   homeUrl     Landing page used by compare mode to open the platform.
 * @property {string[]} [conversationParams]
 *                                  Only for SPA shells that serve *every* conversation from the
 *                                  same base URL (Copilot). A URL is only conversation-specific
 *                                  when one of these query params is present.
 * @property {boolean}  [compareTarget=false]
 *                                  Whether compare mode may open this platform and paste a prompt.
 */

/** @type {PlatformConfig[]} */
export const PLATFORMS = [
  {
    id:      'chatgpt',
    label:   'ChatGPT',
    hosts:   ['chatgpt.com', 'chat.openai.com'],
    homeUrl: 'https://chatgpt.com/',
    compareTarget: true,
  },
  {
    id:      'claude',
    label:   'Claude',
    hosts:   ['claude.ai'],
    homeUrl: 'https://claude.ai/',
    // No stable prompt-injection URL param yet — excluded from compare mode.
    compareTarget: false,
  },
  {
    id:      'gemini',
    label:   'Gemini',
    hosts:   ['gemini.google.com'],
    homeUrl: 'https://gemini.google.com/',
    compareTarget: true,
  },
  {
    id:      'copilot',
    label:   'Copilot',
    hosts:   [
      'copilot.microsoft.com',   // legacy consumer host
      'copilot.cloud.microsoft', // Microsoft's unified host (MC1462915)
      'm365.cloud.microsoft',    // M365 Copilot — redirects to copilot.cloud.microsoft
    ],
    homeUrl: 'https://copilot.microsoft.com/',
    // Every Copilot conversation is served from the same base URL, so the URL
    // alone cannot identify one. These params are the only ones that can.
    conversationParams: ['entityid', 'threadid', 'conversationid', 'chatid'],
    compareTarget: true,
  },
  {
    id:      'perplexity',
    label:   'Perplexity',
    hosts:   ['perplexity.ai', 'www.perplexity.ai'],
    homeUrl: 'https://www.perplexity.ai/',
    compareTarget: true,
  },
  {
    id:      'deepseek',
    label:   'DeepSeek',
    hosts:   ['chat.deepseek.com'],
    homeUrl: 'https://chat.deepseek.com/',
    compareTarget: true,
  },
];

/**
 * Non-chat origins the extension talks to for asset proxying (generated
 * images/audio served from CDNs that the content script cannot fetch itself
 * because of CORP). Merged into `host_permissions` at build time only — these
 * are deliberately NOT content-script match patterns.
 */
export const ASSET_HOST_PATTERNS = [
  'https://files.oaiusercontent.com/*',
  'https://oaidalleapiprodscus.blob.core.windows.net/*',
  'https://oaidalleaeuropeprodscus.blob.core.windows.net/*',
  'https://lh3.google.com/*',
  'https://lh3.googleusercontent.com/*',
  'https://th.bing.com/*',
  'https://www.bing.com/*',
];

// ─── Derived lookups ─────────────────────────────────────────────────────────

/** Every valid `chat.source` value, in display order. */
export const PLATFORM_IDS = PLATFORMS.map(p => p.id);

/** `id → label`, e.g. `{ chatgpt: 'ChatGPT', … }`. */
export const PLATFORM_LABELS = Object.freeze(
  Object.fromEntries(PLATFORMS.map(p => [p.id, p.label])),
);

/** Lower-cased string for matching, or `''` for non-strings. */
const _lc = input => (typeof input === 'string' ? input.toLowerCase() : '');

/**
 * Resolve the platform config for a hostname, URL, or any string containing
 * one (e.g. `'https://copilot.cloud.microsoft/chat'`).
 *
 * @param {string|null|undefined} hostnameOrUrl
 * @returns {PlatformConfig|null}
 */
export function findPlatform(hostnameOrUrl) {
  const haystack = _lc(hostnameOrUrl);
  if (!haystack) return null;
  return PLATFORMS.find(p => p.hosts.some(h => haystack.includes(h))) || null;
}

/**
 * Platform id for a hostname or URL.
 * @param {string|null|undefined} hostnameOrUrl
 * @returns {string|null} e.g. `'copilot'`, or `null` when unsupported
 */
export function detectPlatformId(hostnameOrUrl) {
  return findPlatform(hostnameOrUrl)?.id ?? null;
}

/**
 * Platform id for a *saved chat's* URL, defaulting to `'unknown'`.
 * Mirrors the historical `detectSource()` contract.
 * @param {string|null|undefined} url
 * @returns {string} e.g. `'copilot'` or `'unknown'`
 */
export function detectSourceFromUrl(url) {
  return detectPlatformId(url) ?? 'unknown';
}

/**
 * Display label for a platform id.
 * @param {string|null|undefined} id
 * @returns {string|null}
 */
export function getPlatformLabel(id) {
  return PLATFORM_LABELS[id] ?? null;
}

/**
 * True when the URL points at a chat surface bAInder can run on.
 * @param {string|null|undefined} url
 * @returns {boolean}
 */
export function isSupportedUrl(url) {
  return findPlatform(url) !== null;
}

// ─── Manifest generation (used by vite.config.js at build time) ──────────────

/**
 * `content_scripts[].matches` value, e.g. `['https://chatgpt.com/*', …]`.
 * @returns {string[]}
 */
export function getContentScriptMatchPatterns() {
  return PLATFORMS.flatMap(p => p.hosts.map(h => `https://${h}/*`));
}

/**
 * `host_permissions` value: every chat surface plus the asset-proxy origins.
 * @returns {string[]}
 */
export function getHostPermissionPatterns() {
  return [...getContentScriptMatchPatterns(), ...ASSET_HOST_PATTERNS];
}

// ─── Conversation-level URL matching ─────────────────────────────────────────

/**
 * Returns `true` when `url` points to a specific conversation rather than a
 * generic chat-history landing page.
 *
 * Platforms with a unique path segment per conversation (ChatGPT, Claude,
 * Gemini, Perplexity, DeepSeek) are always specific.  Copilot is an SPA whose
 * base URL (`/chat`, `/`) is identical for every conversation, so it only
 * counts as specific when a `conversationParams` query param is present —
 * otherwise two different conversations look identical and deduplicating on
 * the URL would wrongly block opening a new tab.
 *
 * @param {string|null|undefined} url
 * @returns {boolean}
 */
export function isSpecificChatUrl(url) {
  if (!url) return false;
  let hostname;
  try {
    ({ hostname } = new URL(url));
  } catch (_) {
    // Malformed / relative URL — treat as non-specific to avoid false "already open"
    return false;
  }
  const platform = findPlatform(hostname);
  if (!platform?.conversationParams?.length) return true;
  return new RegExp(`[?&](${platform.conversationParams.join('|')})=`, 'i').test(url);
}

// ─── Compare mode ────────────────────────────────────────────────────────────

/**
 * Platforms compare mode can open and paste a prompt into.
 * @returns {Array<{id: string, label: string, url: string, patterns: string[]}>}
 */
export function getCompareTargets() {
  return PLATFORMS
    .filter(p => p.compareTarget)
    .map(p => ({ id: p.id, label: p.label, url: p.homeUrl, patterns: [...p.hosts] }));
}
