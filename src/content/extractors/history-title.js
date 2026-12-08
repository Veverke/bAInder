/**
 * history-title.js
 *
 * Title scraping for sidebar / chat-history entries — used by the bulk
 * "fetch all chats" content script (src/content/bulk-fetcher.js).
 *
 * Chat providers embed screen-reader-only affordance hints inside the very same
 * node as the visible conversation label, e.g.
 *
 *   <div role="link" class="chat-item">
 *     <span class="truncate">Weekly planning</span>
 *     <span class="sr-only">Press Tab to access the More options button</span>
 *   </div>
 *
 * A naive `el.textContent.trim()` therefore yields
 *
 *   "Weekly planningPress Tab to access the More options button"
 *
 * which then becomes the title of every exported conversation.
 *
 * Two independent defences are applied here:
 *   1. DOM level  — visually hidden / a11y-only subtrees are removed from a
 *      *clone* of the item before its text is read (the live page DOM is never
 *      mutated).
 *   2. String level — any trailing keyboard/affordance hint that still leaks
 *      through is stripped, and whitespace is normalised.
 */

/** Default title when nothing usable could be scraped. */
export const FALLBACK_TITLE = 'Untitled';

/**
 * Subtrees that must never contribute to a scraped title.
 * Kept attribute/class based (no `getComputedStyle`) so scraping a few hundred
 * virtualised list items stays cheap.
 */
const HIDDEN_SELECTOR = [
  '[aria-hidden="true"]',
  '[hidden]',
  'script',
  'style',
  'svg',
  '[class*="sr-only"]',
  '[class*="sr_only"]',
  '[class*="visually-hidden"]',
  '[class*="visuallyHidden"]',
  '[class*="screen-reader"]',
  '[class*="screenReader"]',
  '[class*="a11y"]',
  '[class*="offscreen"]',
  '[class*="hidden-text"]',
  '[style*="display:none"]',
  '[style*="display: none"]',
  '[style*="visibility:hidden"]',
  '[style*="visibility: hidden"]',
  '[style*="clip:"]',
  '[style*="opacity:0"]',
].join(',');

/**
 * Case-insensitive class-name test for a11y-only helper classes.
 * CSS attribute selectors are case-sensitive, so `[class*="visuallyHidden"]`
 * would miss `fui-VisuallyHidden` / `VisuallyHiddenText`.
 */
const HIDDEN_CLASS_RE = /(?:sr[-_]?only|visually[-_]?hidden|screen[-_]?reader|a11y|offscreen)/i;

/**
 * A UI control the hint refers to — used to avoid stripping legitimate titles
 * that merely happen to mention a key (e.g. "How to press Tab to indent").
 */
const CONTROL_NOUN = 'buttons?|menus?|options?|items?|links?|controls?|panels?|dialogs?|details|lists?';

/**
 * Trailing accessibility hints / affordance labels that providers append to a
 * conversation label. Each pattern is anchored to the end of the string — a
 * hint is always appended *after* the real title.
 *
 * The leading `\s*` deliberately replaces a `\b`: when the hidden hint is not
 * styled as invisible its text is concatenated onto the label with no
 * separating whitespace ("Weekly planningPress Tab to access…").
 */
const TRAILING_NOISE_RES = [
  // "Press Tab to access the More options button"
  // "Press Enter to open the conversation menu"
  new RegExp(
    '\\s*press\\s+(?:and\\s+hold\\s+)?(?:shift\\s*\\+\\s*)?(?:tab|enter|space(?:bar)?)\\b' +
    '(?:\\s+keys?)?(?:\\s+(?:twice|again))?\\s+to\\s+[^.!?]*?\\b(?:' + CONTROL_NOUN + ')\\b[^.!?]*[.!?]?\\s*$',
    'i',
  ),
  // "Use the Tab key to access chat options"
  // "Use arrow keys to navigate the list"
  new RegExp(
    '\\s*use\\s+(?:the\\s+|your\\s+)?(?:shift\\s*\\+\\s*)?(?:tab|enter|space(?:bar)?|arrow|up|down)\\b' +
    '(?:\\s*(?:and|or)\\s*(?:shift\\s*\\+\\s*)?(?:tab|enter|space|arrow|up|down)\\b)?' +
    '\\s*(?:arrow\\s*)?keys?\\s+to\\s+[^.!?]*?\\b(?:' + CONTROL_NOUN + ')\\b[^.!?]*[.!?]?\\s*$',
    'i',
  ),
  // Bare affordance labels appended after the real title:
  // "Weekly planning More options"
  /\s*(?:more\s+options(?:\s+button)?|chat\s+options|options\s+button)\s*[.!?]?\s*$/i,
];

/**
 * Read the visible text of an element, ignoring visually hidden / a11y-only
 * subtrees. The element is cloned first so the live page DOM is untouched.
 * @param {Element|null|undefined} el
 * @returns {string}
 */
function _visibleText(el) {
  if (!el) return '';
  let clone;
  try {
    clone = el.cloneNode(true);
  } catch {
    return el.textContent || '';
  }
  if (clone && typeof clone.querySelectorAll === 'function') {
    const strip = node => { if (node.parentNode) node.parentNode.removeChild(node); };
    for (const node of clone.querySelectorAll(HIDDEN_SELECTOR)) strip(node);
    // CSS attribute selectors match case-sensitively — catch the rest here.
    for (const node of clone.querySelectorAll('[class]')) {
      if (HIDDEN_CLASS_RE.test(node.getAttribute('class') || '')) strip(node);
    }
  }
  return clone?.textContent || '';
}

/**
 * Normalise a raw scraped string into a usable chat title.
 *
 * Strips trailing accessibility hints ("Press Tab to access the More options
 * button"), collapses whitespace and applies a fallback when nothing is left.
 *
 * @param {string|null|undefined} raw
 * @param {string} [fallback=FALLBACK_TITLE] Returned when the cleaned value is empty.
 * @returns {string}
 */
export function cleanHistoryTitle(raw, fallback = FALLBACK_TITLE) {
  if (typeof raw !== 'string') return fallback;

  let text = raw
    .replace(/\u00a0/g, ' ')   // non-breaking spaces
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Hints can stack ("… Press Tab to access the More options button" plus a
  // trailing "More options"), so keep peeling until the string is stable.
  let previous;
  do {
    previous = text;
    for (const re of TRAILING_NOISE_RES) {
      text = text.replace(re, '').replace(/\s{2,}/g, ' ').trim();
    }
  } while (text !== previous);

  return text || fallback;
}

/**
 * Scrape a chat title from a sidebar / history list item.
 *
 * Preference order:
 *   1. Visible text of the item (with a11y-only subtrees removed).
 *   2. `title` / `aria-label` of the item itself.
 *   3. `title` / `aria-label` of the first nested element carrying one.
 *
 * @param {Element|null|undefined} el
 * @param {string} [fallback=FALLBACK_TITLE]
 * @returns {string}
 */
export function extractHistoryItemTitle(el, fallback = FALLBACK_TITLE) {
  if (!el) return fallback;

  /** @type {Array<string|null|undefined>} */
  const candidates = [_visibleText(el)]; // a11y-only subtrees removed

  if (typeof el.getAttribute === 'function') {
    candidates.push(el.getAttribute('title'), el.getAttribute('aria-label'));
  }
  if (typeof el.querySelector === 'function') {
    const labelled = el.querySelector('[title], [aria-label]');
    if (labelled) {
      candidates.push(labelled.getAttribute('title'), labelled.getAttribute('aria-label'));
    }
  }
  // Last resort: the whole subtree, hint-stripped (covers DOM shapes where the
  // label itself sits inside a node that was filtered out above).
  candidates.push(typeof el.textContent === 'string' ? el.textContent : '');

  for (const candidate of candidates) {
    const cleaned = cleanHistoryTitle(candidate, '');
    if (cleaned) return cleaned;
  }

  return fallback;
}
