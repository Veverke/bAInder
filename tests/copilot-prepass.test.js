/**
 * Tests for the Copilot virtual-scroll pre-pass in
 * src/content/extractors/copilot.js
 *
 * When BizChat virtualises the conversation, the extractor harvests innerHTML
 * snapshots via scrollAndCollectCopilotMessages() and rebuilds messages from
 * them instead of reading the (partial) live DOM.  The scroll helper itself is
 * covered by copilot-scroll.test.js, so it is mocked here.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../src/content/extractors/copilot-scroll.js', () => ({
  scrollAndCollectCopilotMessages: vi.fn(),
}));

import { extractCopilot } from '../src/content/extractors/copilot.js';
import { scrollAndCollectCopilotMessages } from '../src/content/extractors/copilot-scroll.js';

beforeEach(() => {
  document.body.innerHTML = '';
  scrollAndCollectCopilotMessages.mockReset();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('extractCopilot() — virtual-scroll pre-pass', () => {
  it('rebuilds messages from the collected snapshots', async () => {
    scrollAndCollectCopilotMessages.mockResolvedValue([
      { role: 'user', innerHTML: '<p>You said:</p><p>Hello there</p>' },
      { role: 'assistant', innerHTML: '<p>Copilot said:</p><p>Hi! How can I help?</p>' },
    ]);

    const result = await extractCopilot(document);

    expect(result.messages).toHaveLength(2);
    expect(result.messageCount).toBe(2);
    expect(result.messages[0].role).toBe('user');
    expect(result.messages[0].content).toContain('Hello there');
    // Role-label noise is stripped from the snapshot content
    expect(result.messages[0].content).not.toContain('You said:');
    expect(result.messages[1].role).toBe('assistant');
    expect(result.messages[1].content).toContain('Hi! How can I help?');
    expect(result.messages[1].content).not.toContain('Copilot said:');
  });

  it('derives a title from the first user prompt', async () => {
    scrollAndCollectCopilotMessages.mockResolvedValue([
      { role: 'user', innerHTML: '<p>How do I reset my password?</p>' },
      { role: 'assistant', innerHTML: '<p>Open settings.</p>' },
    ]);

    const result = await extractCopilot(document);

    expect(result.title).toBe('How do I reset my password?');
  });

  it('skips snapshots that produce no content', async () => {
    scrollAndCollectCopilotMessages.mockResolvedValue([
      { role: 'user', innerHTML: '' },
      { role: 'assistant', innerHTML: '<p>Only real answer</p>' },
    ]);

    const result = await extractCopilot(document);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('assistant');
    expect(result.messageCount).toBe(1);
  });

  it('keeps source links found in assistant snapshots', async () => {
    scrollAndCollectCopilotMessages.mockResolvedValue([
      {
        role: 'assistant',
        innerHTML:
          '<p>See the docs.</p>' +
          '<div class="source-container"><a href="https://example.com/docs">example.com</a></div>',
      },
    ]);

    const result = await extractCopilot(document);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toContain('See the docs.');
  });

  it('resolves https images through the background worker', async () => {
    const dataUrl = 'data:image/png;base64,AAA';
    globalThis.chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (cb) cb({ success: true, dataUrl });
      return Promise.resolve({ success: true, dataUrl });
    });
    scrollAndCollectCopilotMessages.mockResolvedValue([
      {
        role: 'assistant',
        innerHTML: '<p>Chart:</p><img src="https://example.com/chart.png" alt="chart">',
      },
    ]);

    const result = await extractCopilot(document);

    expect(globalThis.chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'FETCH_IMAGE_AS_DATA_URL', url: 'https://example.com/chart.png' },
      expect.any(Function)
    );
    expect(result.messages[0].content).toContain('base64,AAA');
  });

  it('survives images the background worker cannot resolve', async () => {
    globalThis.chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (cb) cb({ success: false, error: 'blocked' });
      return Promise.resolve({ success: false, error: 'blocked' });
    });
    scrollAndCollectCopilotMessages.mockResolvedValue([
      {
        role: 'assistant',
        innerHTML: '<p>Chart:</p><img src="https://example.com/chart.png" alt="chart">',
      },
    ]);

    const result = await extractCopilot(document);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toContain('Chart:');
  });

  it('falls back to DOM extraction when the pre-pass finds nothing', async () => {
    scrollAndCollectCopilotMessages.mockResolvedValue(null);
    document.body.innerHTML = `
      <main>
        <div data-content="user-message">Straight from the DOM</div>
        <div data-content="ai-message">DOM answer</div>
      </main>
    `;

    const result = await extractCopilot(document);

    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].content).toContain('Straight from the DOM');
    expect(result.messages[1].content).toContain('DOM answer');
  });

  it('throws when no document is supplied', async () => {
    await expect(extractCopilot(null)).rejects.toThrow('Document is required');
  });
});
