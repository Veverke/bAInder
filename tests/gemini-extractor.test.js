/**
 * Tests for src/content/extractors/gemini.js — chat date extraction
 *
 * Gemini does not expose a conversation timestamp in a single, stable place, so
 * the extractor derives `chatDate` from (in priority order) a `<time datetime>`
 * element and then a date-divider / heading.  These tests pin down every
 * parsing branch of that logic, including the relative-day cases.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { extractGemini } from '../src/content/extractors/gemini.js';

// ── Fixed clock ───────────────────────────────────────────────────────────────
// 2026-03-18 is a Wednesday. Written without a trailing "Z" so it is parsed in
// the local timezone — the extractor's relative-day maths uses local getDay().

const NOW = new Date('2026-03-18T12:00:00');

/**
 * Build a minimal Gemini conversation DOM.
 * @param {string[]} [turns]     Alternating user/assistant text
 * @param {string}  [extraHtml]  Extra markup appended to the body
 */
function buildGeminiDoc(turns = [], extraHtml = '') {
  const container = document.createElement('div');
  turns.forEach((text, i) => {
    const el = document.createElement('div');
    el.className = i % 2 === 0 ? 'user-query-content' : 'model-response-text';
    el.textContent = text;
    container.appendChild(el);
  });
  document.body.innerHTML = '';
  document.body.appendChild(container);
  if (extraHtml) document.body.insertAdjacentHTML('beforeend', extraHtml);
  return document;
}

/** ISO string for a local-time date offset from NOW by `days`. */
function isoDaysAgo(days) {
  const d = new Date(NOW);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

// ─────────────────────────────────────────────────────────────────────────────
// <time datetime="…"> source
// ─────────────────────────────────────────────────────────────────────────────

describe('extractGemini() — chatDate from <time>', () => {
  it('uses an absolute datetime attribute', async () => {
    buildGeminiDoc(['Question', 'Answer'], '<time datetime="2026-03-15T10:20:30Z">Mar 15</time>');

    const result = await extractGemini(document);

    expect(result.messageCount).toBe(2);
    expect(result.chatDate).toBe(new Date('2026-03-15T10:20:30Z').toISOString());
  });

  it('understands a "yesterday" datetime value', async () => {
    buildGeminiDoc(['Question'], '<time datetime="Yesterday">Yesterday</time>');

    const result = await extractGemini(document);

    expect(result.chatDate).toBe(isoDaysAgo(1));
  });

  it('falls back to the date divider when the datetime is unparseable', async () => {
    buildGeminiDoc(
      ['Question'],
      '<time datetime="whenever">?</time><div class="date-divider">Today</div>'
    );

    const result = await extractGemini(document);

    expect(result.chatDate).toBe(NOW.toISOString());
  });

  it('returns a null chatDate when the datetime is empty', async () => {
    buildGeminiDoc(['Question'], '<time datetime="">?</time>');

    const result = await extractGemini(document);

    expect(result.chatDate).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Date-divider source
// ─────────────────────────────────────────────────────────────────────────────

describe('extractGemini() — chatDate from a date divider', () => {
  it('parses "Today"', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">Today</div>');
    expect((await extractGemini(document)).chatDate).toBe(NOW.toISOString());
  });

  it('parses "Yesterday"', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">Yesterday</div>');
    expect((await extractGemini(document)).chatDate).toBe(isoDaysAgo(1));
  });

  it('parses a bare weekday as the most recent past occurrence', async () => {
    // NOW is a Wednesday → "Monday" is two days ago
    buildGeminiDoc(['Question'], '<div class="date-divider">Monday</div>');
    expect((await extractGemini(document)).chatDate).toBe(isoDaysAgo(2));
  });

  it('parses the current weekday as seven days ago', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">Wednesday</div>');
    expect((await extractGemini(document)).chatDate).toBe(isoDaysAgo(7));
  });

  it('parses "Last <weekday>" as the previous week', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">Last Monday</div>');
    expect((await extractGemini(document)).chatDate).toBe(isoDaysAgo(9));
  });

  it('parses an ISO date string', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">2026-07-27</div>');
    expect((await extractGemini(document)).chatDate).toBe(new Date('2026-07-27').toISOString());
  });

  it('parses a "Month D, YYYY" date string', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">July 27, 2026</div>');

    const { chatDate } = await extractGemini(document);
    const parsed = new Date(chatDate);

    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(6);   // July
    expect(parsed.getDate()).toBe(27);
  });

  it('ignores headings that mention Gemini', async () => {
    buildGeminiDoc(['Question'], '<h2>Gemini said</h2>');
    expect((await extractGemini(document)).chatDate).toBeNull();
  });

  it('ignores headings that are too long to be a date', async () => {
    buildGeminiDoc(['Question'], `<h2>${'A'.repeat(80)}</h2>`);
    expect((await extractGemini(document)).chatDate).toBeNull();
  });

  it('ignores dividers whose text cannot be parsed', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">Project kickoff</div>');
    expect((await extractGemini(document)).chatDate).toBeNull();
  });

  it('treats a blank divider as no date', async () => {
    buildGeminiDoc(['Question'], '<div class="date-divider">   </div>');
    expect((await extractGemini(document)).chatDate).toBeNull();
  });

  it('returns a null chatDate when the page has no date markers', async () => {
    buildGeminiDoc(['Question', 'Answer']);
    expect((await extractGemini(document)).chatDate).toBeNull();
  });
});
