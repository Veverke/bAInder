import { describe, it, expect, beforeEach } from 'vitest';
import {
  cleanHistoryTitle,
  extractHistoryItemTitle,
  FALLBACK_TITLE,
} from '../src/content/extractors/history-title.js';

/**
 * Regression suite for the "fetch all chats" title leak:
 * sidebar entries embed screen-reader-only affordance hints next to the visible
 * conversation label, and a raw `textContent` scrape promoted them into the
 * exported chat title of every conversation.
 */

const HINT = 'Press Tab to access the More options button';

describe('cleanHistoryTitle()', () => {
  it('strips the trailing "More options" a11y hint after the real title', () => {
    expect(cleanHistoryTitle(`Weekly planning ${HINT}`)).toBe('Weekly planning');
  });

  it('strips the hint when it is concatenated with no separating space', () => {
    expect(cleanHistoryTitle(`Weekly planning${HINT}`)).toBe('Weekly planning');
  });

  it('strips a hint that ends with punctuation', () => {
    expect(cleanHistoryTitle(`Weekly planning ${HINT}.`)).toBe('Weekly planning');
  });

  it('strips stacked hints until the title is stable', () => {
    expect(cleanHistoryTitle(`Weekly planning ${HINT} More options`)).toBe('Weekly planning');
  });

  it('strips the "Use the Tab key to …" hint variant', () => {
    expect(cleanHistoryTitle('Weekly planning Use the Tab key to access chat options'))
      .toBe('Weekly planning');
  });

  it('strips a bare trailing "More options" affordance label', () => {
    expect(cleanHistoryTitle('Weekly planning More options')).toBe('Weekly planning');
    expect(cleanHistoryTitle('Weekly planningMore options')).toBe('Weekly planning');
  });

  it('keeps titles that merely mention a key', () => {
    expect(cleanHistoryTitle('How to press Tab to indent in VS Code'))
      .toBe('How to press Tab to indent in VS Code');
    expect(cleanHistoryTitle('Keyboard shortcuts explained')).toBe('Keyboard shortcuts explained');
  });

  it('keeps a plain title untouched', () => {
    expect(cleanHistoryTitle('React Context deep dive')).toBe('React Context deep dive');
  });

  it('collapses whitespace, tabs and non-breaking spaces', () => {
    expect(cleanHistoryTitle('  Weekly\u00a0\u00a0planning\n\tnotes  ')).toBe('Weekly planning notes');
  });


describe('extractHistoryItemTitle()', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  const mount = html => {
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host);
    return host.firstElementChild;
  };

  it('ignores an sr-only hint inside the item', () => {
    const item = mount(`
      <div role="link" class="chat-item">
        <span class="truncate">Weekly planning</span>
        <span class="sr-only">Press Tab to access the More options button</span>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');
  });

  it('ignores aria-hidden, hidden and visually-hidden subtrees', () => {
    const item = mount(`
      <div role="link">
        <span>Weekly planning</span>
        <span aria-hidden="true">Press Tab to access the More options button</span>
        <span hidden>also hidden</span>
        <span class="visually-hidden">hidden again</span>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');
  });

  it('ignores the label of an icon-only options button', () => {
    const item = mount(`
      <div role="link">
        <span>Weekly planning</span>
        <button aria-label="More options"><svg><title>More options</title></svg></button>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');
  });

  it('ignores a11y helper classes regardless of casing', () => {
    const item = mount(`
      <div role="link">
        <span>Weekly planning</span>
        <span class="fui-VisuallyHidden">Press Tab to access the More options button</span>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');
  });

  it('still strips the hint when it is rendered as visible text', () => {
    const item = mount(`
      <div role="link">
        <span>Weekly planning</span>
        <span>${HINT}</span>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');
  });

  it('does not mutate the live DOM', () => {
    const item = mount(`
      <div role="link">
        <span>Weekly planning</span>
        <span class="sr-only">${HINT}</span>
      </div>
    `);
    extractHistoryItemTitle(item);
    expect(item.querySelector('.sr-only').textContent).toBe(HINT);
    expect(item.textContent).toContain(HINT);
  });

  it('falls back to the item title/aria-label when it has no text', () => {
    const item = mount('<div role="link" title="Weekly planning"></div>');
    expect(extractHistoryItemTitle(item)).toBe('Weekly planning');

    const item2 = mount('<div role="link" aria-label="Sprint retro"></div>');
    expect(extractHistoryItemTitle(item2)).toBe('Sprint retro');
  });

  it('falls back to a nested title attribute when the label is empty', () => {
    const item = mount(`
      <div role="link">
        <a href="/chats/1" title="Sprint retro"><span class="sr-only">hidden</span></a>
      </div>
    `);
    expect(extractHistoryItemTitle(item)).toBe('Sprint retro');
  });

  it('returns the fallback for an empty item or a missing element', () => {
    const item = mount('<div role="link"></div>');
    expect(extractHistoryItemTitle(item)).toBe(FALLBACK_TITLE);
    expect(extractHistoryItemTitle(null)).toBe(FALLBACK_TITLE);
    expect(extractHistoryItemTitle(undefined)).toBe(FALLBACK_TITLE);
  });

  it('honours a custom fallback', () => {
    const item = mount('<div role="link"></div>');
    expect(extractHistoryItemTitle(item, 'Chat')).toBe('Chat');
  });
});

  it('returns the default fallback for empty or non-string input', () => {
    expect(cleanHistoryTitle('')).toBe(FALLBACK_TITLE);
    expect(cleanHistoryTitle('   ')).toBe(FALLBACK_TITLE);
    expect(cleanHistoryTitle(null)).toBe(FALLBACK_TITLE);
    expect(cleanHistoryTitle(undefined)).toBe(FALLBACK_TITLE);
    expect(cleanHistoryTitle(42)).toBe(FALLBACK_TITLE);
  });

  it('honours a custom fallback', () => {
    expect(cleanHistoryTitle('', '')).toBe('');
    expect(cleanHistoryTitle(null, 'no title')).toBe('no title');
  });
});
