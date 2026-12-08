/**
 * Tests for src/content/extractors/copilot-scroll.js
 *
 * The module walks the DOM of a Copilot / M365 BizChat conversation, scrolling
 * the virtualised message list so every message is mounted before harvesting.
 * Everything here is DOM- and timer-driven, so the tests install a controllable
 * timer harness (no real waiting) and fake element metrics.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { scrollAndCollectCopilotMessages as _scrollAndCollect } from '../src/content/extractors/copilot-scroll.js';

/**
 * Run the scroll pass and drive the queued timers to completion.
 * @param {...any} args  Forwarded to scrollAndCollectCopilotMessages()
 * @returns {Promise<any>}
 */
const scrollAndCollectCopilotMessages = (...args) => runToCompletion(_scrollAndCollect(...args));


// ── Timer harness ─────────────────────────────────────────────────────────────
// Replace setTimeout / requestAnimationFrame with a queue we control, so the
// scroll loops complete deterministically and instantly.

let _timers;

/**
 * Install the controllable timer harness.
 * @returns {{ flush: (rounds?: number) => Promise<void>, pending: () => number }}
 */
function installTimers() {
  const queue = [];
  const origTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origRaf = globalThis.requestAnimationFrame;

  globalThis.setTimeout = (fn) => { queue.push(fn); return queue.length; };
  globalThis.clearTimeout = () => {};
  globalThis.requestAnimationFrame = (fn) => { queue.push(() => fn(Date.now())); return queue.length; };

  _timers = {
    /**
     * Run queued callbacks until the queue drains (or `rounds` batches have
     * been processed).
     * @param {number} [rounds=Infinity]
     */
    async flush(rounds = Infinity) {
      let done = 0;
      while (queue.length > 0 && done < rounds) {
        const fn = queue.shift();
        fn();
        done++;
        await Promise.resolve();
        await Promise.resolve();
      }
    },
    pending: () => queue.length,
    restore() {
      globalThis.setTimeout = origTimeout;
      globalThis.clearTimeout = origClearTimeout;
      globalThis.requestAnimationFrame = origRaf;
    },
  };
  return _timers;
}

/**
 * Give an element fake scroll metrics.
 * @param {Element} el
 * @param {{ scrollHeight?: number, clientHeight?: number, scrollTop?: number }} metrics
 */
function setMetrics(el, { scrollHeight = 0, clientHeight = 0, scrollTop = 0 } = {}) {
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  let top = scrollTop;
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: v => { top = v; },
    configurable: true,
  });
  return el;
}

/**
 * Stub scrollTo/scrollBy on a container so scrollTop actually moves.
 * @param {HTMLElement} el
 */
function stubScrolling(el) {
  el.scrollTo = vi.fn(({ top }) => { el.scrollTop = top ?? 0; });
  el.scrollBy = vi.fn(({ top }) => {
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.min(max, Math.max(0, el.scrollTop + (top || 0)));
  });
  return el;
}

/**
 * Build a scrollable conversation container.
 * @param {{ scrollHeight?: number, clientHeight?: number, scrollTop?: number }} metrics
 * @returns {HTMLElement}
 */
function makeContainer(metrics = { scrollHeight: 900, clientHeight: 300 }) {
  const container = document.createElement('div');
  container.style.overflowY = 'auto';
  document.body.appendChild(container);
  setMetrics(container, metrics);
  stubScrolling(container);
  return container;
}

/**
 * Append a message element to `parent`.
 * @param {HTMLElement} parent
 * @param {'user'|'assistant'} role
 * @param {string} text
 * @param {{ attr?: 'data-content'|'class'|'testid' }} [opts]
 */
function addMessage(parent, role, text, { attr = 'data-content' } = {}) {
  const el = document.createElement('div');
  el.textContent = text;
  if (attr === 'data-content') {
    el.setAttribute('data-content', role === 'user' ? 'user-message' : 'ai-message');
  } else if (attr === 'testid') {
    el.setAttribute('data-testid', role === 'user' ? 'user-message' : 'ai-message');
  } else {
    el.className = role === 'user' ? 'UserMessage' : 'CopilotMessage';
  }
  parent.appendChild(el);
  return el;
}

/** @returns {HTMLElement|null} */
const overlayEl = () => document.getElementById('bainder-scroll-overlay');

/**
 * Run the scroll-and-collect pass to completion.
 *
 * The module waits on `setTimeout`, which the harness queues instead of
 * scheduling, so the timers must be driven while the promise is in flight.
 *
 * @param {Promise<any>} promise  Result of scrollAndCollectCopilotMessages()
 * @returns {Promise<any>}
 */
async function runToCompletion(promise) {
  const settled = promise.then(value => ({ value }), error => ({ error }));
  await _timers.flush();
  const outcome = await settled;
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}


beforeEach(() => {
  document.body.innerHTML = '';
  installTimers();
});

afterEach(() => {
  _timers.restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

// ─────────────────────────────────────────────────────────────────────────────
// Guard clauses
// ─────────────────────────────────────────────────────────────────────────────

describe('scrollAndCollectCopilotMessages() — no scrolling needed', () => {
  it('returns null when the conversation fits on screen', async () => {
    const container = makeContainer({ scrollHeight: 320, clientHeight: 300 });
    addMessage(container, 'user', 'Hi');

    const result = await scrollAndCollectCopilotMessages(document);

    expect(result).toBeNull();
    expect(container.scrollTo).not.toHaveBeenCalled();
    expect(overlayEl()).toBeNull();
  });

  it('returns null when the fallback container fits on screen', async () => {
    const main = document.createElement('main');
    document.body.appendChild(main);
    setMetrics(main, { scrollHeight: 100, clientHeight: 100 });

    const result = await scrollAndCollectCopilotMessages(document);

    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Container discovery
// ─────────────────────────────────────────────────────────────────────────────

describe('scrollAndCollectCopilotMessages() — container discovery', () => {
  it('walks up from the first message to the scrollable ancestor', async () => {
    const container = makeContainer();
    const wrapper = document.createElement('div');
    container.appendChild(wrapper);
    addMessage(wrapper, 'user', 'Question?');
    addMessage(wrapper, 'assistant', 'Answer!');

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toHaveLength(2);
    expect(container.scrollBy).toHaveBeenCalled();
  });

  it('falls back to the known BizChat selectors when no message anchor exists', async () => {
    const container = document.createElement('div');
    container.setAttribute('data-testid', 'chat-page');
    document.body.appendChild(container);
    setMetrics(container, { scrollHeight: 1200, clientHeight: 400 });
    stubScrolling(container);
    addMessage(container, 'user', 'Q1');
    addMessage(container, 'assistant', 'A1');

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toHaveLength(2);
    expect(container.scrollBy).toHaveBeenCalled();
  });

  it('falls back to the document scrolling element as a last resort', async () => {
    const root = document.scrollingElement;
    setMetrics(root, { scrollHeight: 2000, clientHeight: 400 });
    stubScrolling(root);
    addMessage(document.body, 'user', 'Question?');

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toHaveLength(1);
    expect(root.scrollBy).toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Harvesting
// ─────────────────────────────────────────────────────────────────────────────

describe('scrollAndCollectCopilotMessages() — harvesting', () => {
  it('returns user and assistant messages in conversation order', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'First question');
    addMessage(container, 'assistant', 'First answer');
    addMessage(container, 'user', 'Second question');

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toEqual([
      { role: 'user', innerHTML: 'First question' },
      { role: 'assistant', innerHTML: 'First answer' },
      { role: 'user', innerHTML: 'Second question' },
    ]);
  });

  it('falls back to class selectors when data-content is absent', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Classic question', { attr: 'class' });
    addMessage(container, 'assistant', 'Classic answer', { attr: 'class' });

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result.map(m => m.role)).toEqual(['user', 'assistant']);
    expect(result[0].innerHTML).toBe('Classic question');
  });

  it('keeps only top-level containers when messages are nested', async () => {
    const container = makeContainer();
    const outer = document.createElement('div');
    outer.className = 'UserMessage';
    outer.textContent = 'Outer message';
    const nested = document.createElement('div');
    nested.className = 'UserMessage';
    nested.textContent = 'Outer message';
    outer.appendChild(nested);
    container.appendChild(outer);

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toHaveLength(1);
    expect(result[0].role).toBe('user');
    expect(result[0].innerHTML.startsWith('Outer message')).toBe(true);
  });

  it('deduplicates messages that repeat across scroll passes', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Repeated question');
    addMessage(container, 'assistant', 'Repeated answer');
    addMessage(container, 'user', 'Repeated question'); // same fingerprint

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toHaveLength(2);
  });

  it('returns an empty array when the container has no messages', async () => {
    makeContainer();

    const result = await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    expect(result).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Progress overlay
// ─────────────────────────────────────────────────────────────────────────────

describe('scrollAndCollectCopilotMessages() — progress overlay', () => {
  it('shows a progress overlay and removes it when finished', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Question?');
    addMessage(container, 'assistant', 'Answer!');

    const promise = _scrollAndCollect(document);
    await _timers.flush(2);

    const overlay = overlayEl();
    expect(overlay).not.toBeNull();
    expect(document.body.contains(overlay)).toBe(true);

    await _timers.flush();
    await promise;

    expect(overlayEl()).toBeNull();
  });

  it('reports a numeric percentage when the expected total is known', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Question?');
    addMessage(container, 'assistant', 'Answer!');

    const promise = _scrollAndCollect(document, { totalExpected: 2 });
    await _timers.flush(1);

    expect(overlayEl().textContent).toContain('2');

    await _timers.flush();
    const result = await promise;
    expect(result).toHaveLength(2);
    expect(overlayEl()).toBeNull();
  });

  it('reports scroll progress when the expected total is unknown', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Question?');

    const promise = _scrollAndCollect(document);
    await _timers.flush(3);
    expect(overlayEl().textContent).toMatch(/messages loaded|Reading messages/);

    await _timers.flush();
    await promise;

    expect(overlayEl()).toBeNull();
  });

  it('skips the overlay when showOverlay is false', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Question?');

    const promise = _scrollAndCollect(document, { showOverlay: false });
    await _timers.flush(2);

    expect(overlayEl()).toBeNull();
    await _timers.flush();
    await expect(promise).resolves.toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Scroll behaviour / error handling
// ─────────────────────────────────────────────────────────────────────────────

describe('scrollAndCollectCopilotMessages() — scroll behaviour', () => {
  it('scrolls up, down and to the bottom, then restores the original position', async () => {
    const container = makeContainer({ scrollHeight: 900, clientHeight: 300, scrollTop: 150 });
    addMessage(container, 'user', 'Question?');

    await scrollAndCollectCopilotMessages(document, { showOverlay: false });

    const targets = container.scrollTo.mock.calls.map(([arg]) => arg.top);
    expect(targets[0]).toBe(0);                     // phase 1: scroll up
    expect(targets).toContain(900);                 // phase 3: scroll to the bottom
    expect(targets[targets.length - 1]).toBe(150);  // restored position
  });

  it('returns null and cleans up when scrolling throws', async () => {
    const container = makeContainer();
    addMessage(container, 'user', 'Question?');
    // Throw on the first scroll only: the catch block restores the position.
    let calls = 0;
    container.scrollTo = vi.fn(({ top } = {}) => {
      calls += 1;
      if (calls === 1) throw new Error('scroll exploded');
      container.scrollTop = top ?? 0;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await scrollAndCollectCopilotMessages(document);

    expect(result).toBeNull();
    expect(overlayEl()).toBeNull();
    expect(warn).toHaveBeenCalledWith('[bAInder] [copilot-scroll] error:', 'scroll exploded');
  });
});
