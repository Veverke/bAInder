/**
 * Tests for src/sidepanel/controllers/import-export-actions.js
 *
 * Covers the toolbar actions: Export All, Import (ZIP), Clear All and the
 * "Fetch all chats" bulk pipeline (progress dialog → ZIP → import strategy →
 * in-memory save), including every failure branch.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ── Hoisted mock registry ─────────────────────────────────────────────────────
// vi.mock() factories are hoisted above the imports, so every collaborator the
// controller touches is created here and referenced from the factories.

const mocks = vi.hoisted(() => ({
  // browser
  storageGet:     vi.fn(),
  storageSet:     vi.fn(),
  sendMessage:    vi.fn(),
  addListener:    vi.fn(),
  removeListener: vi.fn(),
  // jszip
  zipInstances:   [],
  zipFile:        vi.fn(),
  zipGenerate:    vi.fn(),
  // collaborators
  triggerDownload:               vi.fn(),
  showNotification:              vi.fn(),
  showExportTree:                vi.fn(),
  showImportDialog:              vi.fn(),
  saveTree:                      vi.fn(),
  renderTreeView:                vi.fn(),
  updateStorageUsage:            vi.fn(),
  updateRecentRail:              vi.fn(),
  handleChatClick:               vi.fn(),
  refreshEntityController:       vi.fn(),
  refreshEntityTypeChipVisibility: vi.fn(),
  extractChatEntities:           vi.fn(),
  normaliseMessages:             vi.fn(),
  generateId:                    vi.fn(),
}));

vi.mock('../src/lib/vendor/browser.js', () => ({
  default: {
    storage: {
      local: {
        get: mocks.storageGet,
        set: mocks.storageSet,
      },
    },
    runtime: {
      sendMessage: mocks.sendMessage,
      onMessage: {
        addListener:    mocks.addListener,
        removeListener: mocks.removeListener,
      },
    },
  },
}));

vi.mock('../src/lib/vendor/jszip-esm.js', () => ({
  default: class JSZipMock {
    constructor() {
      mocks.zipInstances.push(this);
    }
    file(name, content) {
      mocks.zipFile(name, content);
      return this;
    }
    generateAsync(options) {
      mocks.zipGenerate(options);
      return Promise.resolve('ZIP_BLOB');
    }
  },
}));

vi.mock('../src/lib/export/download.js', () => ({ triggerDownload: mocks.triggerDownload }));
vi.mock('../src/sidepanel/notification.js', () => ({ showNotification: mocks.showNotification }));
vi.mock('../src/sidepanel/controllers/tree-controller.js', () => ({
  saveTree:       mocks.saveTree,
  renderTreeView: mocks.renderTreeView,
}));
vi.mock('../src/sidepanel/features/storage-usage.js', () => ({ updateStorageUsage: mocks.updateStorageUsage }));
vi.mock('../src/sidepanel/features/recent-rail.js', () => ({ updateRecentRail: mocks.updateRecentRail }));
vi.mock('../src/sidepanel/controllers/chat-actions.js', () => ({ handleChatClick: mocks.handleChatClick }));
vi.mock('../src/sidepanel/controllers/entity-controller.js', () => ({ refresh: mocks.refreshEntityController }));
vi.mock('../src/sidepanel/controllers/search-controller.js', () => ({
  refreshEntityTypeChipVisibility: mocks.refreshEntityTypeChipVisibility,
}));
vi.mock('../src/lib/entities/entity-extractor.js', () => ({ extractChatEntities: mocks.extractChatEntities }));
vi.mock('../src/lib/entities/extractors/index.js', () => ({}));
vi.mock('../src/background/chat-save-handler.js', () => ({ normaliseMessages: mocks.normaliseMessages }));
vi.mock('../src/lib/utils/search-utils.js', () => ({ generateId: mocks.generateId }));

import {
  _setContext,
  handleExportAll,
  handleImport,
  handleClearAll,
  handleFetchAllChats,
} from '../src/sidepanel/controllers/import-export-actions.js';
import { elements } from '../src/sidepanel/app-context.js';
import { TopicTree } from '../src/lib/tree/tree.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Yield to pending microtasks (all I/O below is mock-resolved). */
async function flushMicrotasks(ticks = 20) {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

/**
 * Poll until `fn()` returns a truthy value.
 * @param {() => any} fn
 * @returns {Promise<any>}
 */
async function waitFor(fn) {
  for (let i = 0; i < 200; i++) {
    const value = fn();
    if (value) return value;
    await Promise.resolve();
  }
  throw new Error('waitFor() timed out');
}

/** Build a modal root that the fake DialogManager renders into. */
function makeModalRoot() {
  const root = document.createElement('div');
  root.id = 'modalRoot';
  document.body.appendChild(root);
  return root;
}

/**
 * Build a state stand-in for the controller.
 * @param {object} [overrides]
 */
function makeState(overrides = {}) {
  const modalRoot = makeModalRoot();
  return {
    tree:  new TopicTree(),
    chats: [],
    renderer: {
      setTree:     vi.fn(),
      setChatData: vi.fn(),
    },
    storage: {
      saveTopicTree: vi.fn().mockResolvedValue(undefined),
    },
    chatRepo: {
      replaceAll: vi.fn(async list => list),
    },
    dialog: {
      show:    vi.fn(html => { modalRoot.innerHTML = html; }),
      close:   vi.fn(() => { modalRoot.innerHTML = ''; }),
      alert:   vi.fn().mockResolvedValue(undefined),
      confirm: vi.fn().mockResolvedValue(true),
    },
    topicDialogs: { tree: null },
    chatDialogs:  { tree: null },
    exportDialog: { showExportTree: mocks.showExportTree },
    importDialog: { showImportDialog: mocks.showImportDialog },
    lastUsedTopicId:    null,
    lastCreatedTopicId: null,
    ...overrides,
  };
}

/** The Import button rendered by the strategy prompt. */
const strategyImportBtn = () => document.getElementById('strategyImportBtn');

let _restoreTimeouts;

beforeEach(() => {
  document.body.innerHTML = '';
  mocks.zipInstances.length = 0;
  _restoreTimeouts = captureTimeouts();

  mocks.storageGet.mockResolvedValue({});
  mocks.storageSet.mockResolvedValue(undefined);
  mocks.sendMessage.mockResolvedValue({ success: true });
  mocks.showExportTree.mockResolvedValue(undefined);
  mocks.showImportDialog.mockResolvedValue(undefined);
  mocks.saveTree.mockResolvedValue(undefined);
  mocks.updateStorageUsage.mockResolvedValue(undefined);
  mocks.extractChatEntities.mockResolvedValue({});
  mocks.normaliseMessages.mockImplementation(messages => messages);
  let seq = 0;
  mocks.generateId.mockImplementation(() => `id-${++seq}`);
  mocks.zipGenerate.mockResolvedValue('ZIP_BLOB');
});

afterEach(() => {
  _setContext(undefined);
  document.body.innerHTML = '';
  elements.backupReminderBanner = null;
  _restoreTimeouts?.();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// ─────────────────────────────────────────────────────────────────────────────
// handleExportAll()
// ─────────────────────────────────────────────────────────────────────────────

describe('handleExportAll()', () => {
  it('exports the whole tree and records the export timestamp', async () => {
    const state = makeState();
    elements.backupReminderBanner = { style: { display: 'block' } };
    _setContext(state);

    await handleExportAll();

    expect(mocks.showExportTree).toHaveBeenCalledWith(state.tree, state.chats);
    expect(mocks.storageSet).toHaveBeenCalledWith({ lastExportTimestamp: expect.any(Number) });
    expect(elements.backupReminderBanner.style.display).toBe('none');
    expect(state.dialog.alert).not.toHaveBeenCalled();
  });

  it('succeeds when the backup reminder banner is absent', async () => {
    const state = makeState();
    elements.backupReminderBanner = null;
    _setContext(state);

    await expect(handleExportAll()).resolves.toBeUndefined();
    expect(mocks.storageSet).toHaveBeenCalled();
  });

  it('shows an alert when the export dialog throws', async () => {
    const state = makeState();
    _setContext(state);
    mocks.showExportTree.mockRejectedValueOnce(new Error('disk full'));

    await handleExportAll();

    expect(state.dialog.alert).toHaveBeenCalledWith('disk full', 'Export Error');
    expect(mocks.storageSet).not.toHaveBeenCalled();
  });

  it('falls back to a generic message when the error has none', async () => {
    const state = makeState();
    _setContext(state);
    mocks.showExportTree.mockRejectedValueOnce({});

    await handleExportAll();

    expect(state.dialog.alert).toHaveBeenCalledWith('Export failed', 'Export Error');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleImport()
// ─────────────────────────────────────────────────────────────────────────────

describe('handleImport()', () => {
  it('rebuilds the tree, re-extracts entities and refreshes the UI', async () => {
    const state = makeState();
    _setContext(state);

    const importedChat = {
      id: 'imported-1',
      title: 'Imported chat',
      messages: [{ role: 'user', content: 'Hello' }],
      metadata: { importedAt: 1234 },
    };
    const untouchedChat = {
      id: 'existing-1',
      title: 'Existing chat',
      messages: [{ role: 'user', content: 'Old' }],
      metadata: {},
    };
    mocks.extractChatEntities.mockResolvedValueOnce({ tags: ['imported'] });

    await handleImport();

    const [tree, chats, onImported] = mocks.showImportDialog.mock.calls[0];
    expect(tree).toBe(state.tree);
    expect(chats).toBe(state.chats);

    const topics = { t1: { id: 't1', name: 'Topic 1', parentId: null, children: [], chatIds: [] } };
    await onImported(topics, ['t1'], [importedChat, untouchedChat], {
      chatsImported: 1,
      topicsCreated: 1,
      topicsMerged: 0,
    });

    expect(state.tree).toBeInstanceOf(TopicTree);
    expect(state.tree.topics.t1).toBeTruthy();
    expect(state.topicDialogs.tree).toBe(state.tree);
    expect(state.chatDialogs.tree).toBe(state.tree);

    // Entity extraction ran for the imported chat only
    expect(mocks.extractChatEntities).toHaveBeenCalledTimes(1);
    expect(mocks.extractChatEntities).toHaveBeenCalledWith(
      importedChat.messages, null, 'imported-1'
    );
    expect(importedChat.tags).toEqual(['imported']);

    expect(mocks.saveTree).toHaveBeenCalledTimes(1);
    expect(state.chatRepo.replaceAll).toHaveBeenCalledWith([importedChat, untouchedChat]);
    expect(state.renderer.setTree).toHaveBeenCalledWith(state.tree);
    expect(state.renderer.setChatData).toHaveBeenCalledWith(state.chats);
    expect(mocks.renderTreeView).toHaveBeenCalled();
    expect(mocks.refreshEntityController).toHaveBeenCalled();
    expect(mocks.refreshEntityTypeChipVisibility).toHaveBeenCalled();
    expect(mocks.updateStorageUsage).toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith('Imported 1 chat(s) into 1 topic(s).', 'success');
  });

  it('skips entity extraction for chats without messages or import marker', async () => {
    const state = makeState();
    _setContext(state);

    await handleImport();
    const onImported = mocks.showImportDialog.mock.calls[0][2];

    const withoutMessages = { id: 'a', metadata: { importedAt: 1 }, messages: [] };
    const withoutMarker  = { id: 'b', metadata: {}, messages: [{ role: 'user', content: 'hi' }] };

    await onImported({}, [], [withoutMessages, withoutMarker], {
      chatsImported: 2, topicsCreated: 0, topicsMerged: 0,
    });

    expect(mocks.extractChatEntities).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith('Imported 2 chat(s) into 0 topic(s).', 'success');
  });

  it('shows an alert when the import dialog throws', async () => {
    const state = makeState();
    _setContext(state);
    mocks.showImportDialog.mockRejectedValueOnce(new Error('bad zip'));

    await handleImport();

    expect(state.dialog.alert).toHaveBeenCalledWith('bad zip', 'Import Error');
  });

  it('falls back to a generic message when the import error has none', async () => {
    const state = makeState();
    _setContext(state);
    mocks.showImportDialog.mockRejectedValueOnce({});

    await handleImport();

    expect(state.dialog.alert).toHaveBeenCalledWith('Import failed', 'Import Error');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleClearAll()
// ─────────────────────────────────────────────────────────────────────────────

describe('handleClearAll()', () => {
  it('does nothing when the user cancels', async () => {
    const state = makeState();
    state.dialog.confirm.mockResolvedValueOnce(false);
    _setContext(state);

    await handleClearAll();

    expect(state.storage.saveTopicTree).not.toHaveBeenCalled();
    expect(state.chatRepo.replaceAll).not.toHaveBeenCalled();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('wipes topics and chats, then refreshes the UI', async () => {
    const state = makeState();
    state.chats = [{ id: 'c1' }];
    state.lastUsedTopicId = 't1';
    state.lastCreatedTopicId = 't2';
    elements.backupReminderBanner = { style: { display: 'block' } };
    _setContext(state);

    await handleClearAll();

    expect(state.tree).toBeInstanceOf(TopicTree);
    expect(state.tree.getAllTopics()).toEqual([]);
    expect(state.chats).toEqual([]);
    expect(state.lastUsedTopicId).toBeNull();
    expect(state.lastCreatedTopicId).toBeNull();
    expect(state.topicDialogs.tree).toBe(state.tree);
    expect(state.chatDialogs.tree).toBe(state.tree);

    expect(state.storage.saveTopicTree).toHaveBeenCalledWith(expect.objectContaining({ rootTopicIds: [] }));
    expect(state.chatRepo.replaceAll).toHaveBeenCalledWith([]);
    expect(state.renderer.setTree).toHaveBeenCalledWith(state.tree);
    expect(state.renderer.setChatData).toHaveBeenCalledWith([]);
    expect(mocks.renderTreeView).toHaveBeenCalled();
    expect(mocks.refreshEntityController).toHaveBeenCalled();
    expect(mocks.refreshEntityTypeChipVisibility).toHaveBeenCalled();
    expect(elements.backupReminderBanner.style.display).toBe('none');
    expect(mocks.updateRecentRail).toHaveBeenCalledWith(mocks.handleChatClick);
    expect(mocks.updateStorageUsage).toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith('All saved chats cleared.', 'success');
  });

  it('tolerates a context without dialog instances', async () => {
    const state = makeState({ topicDialogs: null, chatDialogs: null });
    elements.backupReminderBanner = null;
    _setContext(state);

    await expect(handleClearAll()).resolves.toBeUndefined();
    expect(mocks.showNotification).toHaveBeenCalledWith('All saved chats cleared.', 'success');
  });

  it('alerts when clearing storage fails', async () => {
    const state = makeState();
    state.chatRepo.replaceAll.mockRejectedValueOnce(new Error('quota exceeded'));
    _setContext(state);

    await handleClearAll();

    expect(state.dialog.alert).toHaveBeenCalledWith('quota exceeded', 'Error');
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('falls back to a generic message when the clear error has none', async () => {
    const state = makeState();
    state.chatRepo.replaceAll.mockRejectedValueOnce({});
    _setContext(state);

    await handleClearAll();

    expect(state.dialog.alert).toHaveBeenCalledWith('Failed to clear data', 'Error');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleFetchAllChats()
// ─────────────────────────────────────────────────────────────────────────────

let _timeouts;

/**
 * Capture setTimeout callbacks instead of scheduling them, so long timeouts
 * (90 minutes) never keep the test process alive.
 */
function captureTimeouts() {
  _timeouts = [];
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => {
    _timeouts.push({ fn, ms });
    return _timeouts.length;
  };
  return () => { globalThis.setTimeout = orig; };
}

/**
 * Start the fetch-all flow and return the promise plus the runtime listener the
 * controller registered for progress/result messages.
 */
function startFetchAll() {
  const promise = handleFetchAllChats();
  const listener = mocks.addListener.mock.calls[mocks.addListener.mock.calls.length - 1][0];
  return { promise, listener };
}

/** The chats handed back by the bulk fetcher. */
function makeFetchedChats() {
  return [
    {
      title: 'Chat A',
      url: 'https://copilot.example/chats/1',
      messages: [{ role: 'user', content: 'Hi' }],
      messageCount: 2,                        // mismatch → validation warning
      chatDate: '2026-01-02T03:04:05.000Z',
    },
    {
      title: 'Chat A',                        // duplicate name → _1 suffix
      url: 'https://copilot.example/chats/2',
      messages: [],
      messageCount: 1,
      content: '---\ntitle: "Old"\ndate: 2020-01-01T00:00:00.000Z\n---\n\nbody',
      chatDate: '2026-02-03T04:05:06.000Z',
    },
    {
      title: 'Chat C',
      url: 'https://copilot.example/chats/3',
      messages: [{ role: 'assistant', content: 'Answer' }],
      messageCount: 1,
      content: '---\ntitle: "Chat C"\ndate: 2025-05-06T07:08:09.000Z\n---\n\nkept as-is',
    },
  ];
}

/** A successful FETCH_ALL_CHATS_RESULT payload. */
function makeResultData(chats = makeFetchedChats()) {
  return {
    success: true,
    platform: 'copilot',
    needsExtract: true,
    totalOriginalChats: 4,
    chats,
    errors: [{ tabIndex: 9, title: 'Broken', url: 'https://copilot.example/chats/9', error: 'timeout' }],
    tabStates: [
      { tabIndex: 9, phase: 'error', title: 'Broken', url: 'https://copilot.example/chats/9', error: 'timeout' },
    ],
  };
}

const todayTag = () => new Date().toISOString().slice(0, 10);

/**
 * Assertions shared by the multi-chat success scenarios: the ZIP contents.
 * @param {string} platform
 */
function expectZipContents(platform) {
  const rootDir = `bAInder-bulk-${platform}-${todayTag()}`;
  const names = mocks.zipFile.mock.calls.map(([name]) => name);

  expect(names).toContain(`${rootDir}/_metadata.json`);
  expect(names).toContain(`${rootDir}/_export-log.txt`);
  expect(mocks.zipGenerate).toHaveBeenCalledWith({ type: 'blob', compression: 'DEFLATE' });
  return rootDir;
}

// ─────────────────────────────────────────────────────────────────────────────
// handleFetchAllChats() — progress reporting
// ─────────────────────────────────────────────────────────────────────────────

describe('handleFetchAllChats() — progress reporting', () => {
  it('opens the progress dialog before injecting the fetcher', async () => {
    const state = makeState();
    _setContext(state);

    const { promise, listener } = startFetchAll();

    // Dialog shown first, listener registered before the request is sent
    expect(state.dialog.show).toHaveBeenCalledTimes(1);
    expect(state.dialog.show.mock.calls[0][0]).toContain('Fetching all chats');
    expect(mocks.addListener).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).toHaveBeenCalledWith({ type: 'FETCH_ALL_CHATS' });
    expect(document.getElementById('fetchProgressMsg')).not.toBeNull();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false, error: 'nope' } });
    await promise;
  });

  it('updates the progress bar for each progress message', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_PROGRESS', data: { current: 1, total: 4, title: 'Chat A' } });
    expect(document.getElementById('fetchProgressMsg').textContent).toBe('1 of 4 — Chat A');
    expect(document.getElementById('fetchProgressFill').style.width).toBe('25%');

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_PROGRESS', data: { current: 0, total: 0 } });
    expect(document.getElementById('fetchProgressMsg').textContent).toBe('Fetched 0 of 0');
    expect(document.getElementById('fetchProgressFill').style.width).toBe('0%');

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false } });
    await promise;
  });

  it('renders one progress row per tab and removes the row when done', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    const states = [
      { tabIndex: 1, phase: 'waiting', remaining: 42, title: 'Chat A' },
      { tabIndex: 2, phase: 'loading', title: 'Chat B' },
      { tabIndex: 3, phase: 'activating' },
      { tabIndex: 4, phase: 'scrolling' },
      { tabIndex: 5, phase: 'scraping' },
      { tabIndex: 6, phase: 'saving' },
      { tabIndex: 7, phase: 'error', error: 'boom' },
      { tabIndex: 8, phase: 'mystery-phase' },
    ];
    listener({ type: 'SIDEPANEL_EXTRACT_CHAT_PROGRESS', data: { states } });

    expect(document.getElementById('tabrow-1')).not.toBeNull();
    // The "Waiting for tabs…" placeholder is replaced by the real rows
    expect(document.getElementById('extractTabBody').textContent).not.toContain('Waiting for tabs');
    expect(document.getElementById('tabstatus-1').textContent).toBe('⏳ Waiting… 42s');
    expect(document.getElementById('tabstatus-2').textContent).toBe('🔄 Loading tab…');
    expect(document.getElementById('tabstatus-3').textContent).toBe('⚡ Activating tab…');
    expect(document.getElementById('tabstatus-4').textContent).toBe('📜 Scrolling to load messages…');
    expect(document.getElementById('tabstatus-5').textContent).toBe('🔍 Extracting messages…');
    expect(document.getElementById('tabstatus-6').textContent).toBe('💾 Saving…');
    expect(document.getElementById('tabstatus-7').textContent).toBe('❌ Error');
    expect(document.getElementById('tabstatus-8').textContent).toBe('mystery-phase');

    // A second batch reuses existing rows and drops finished ones
    listener({
      type: 'SIDEPANEL_EXTRACT_CHAT_PROGRESS',
      data: { states: [{ tabIndex: 1, phase: 'done' }, { tabIndex: 2, phase: 'saving' }] },
    });
    expect(document.getElementById('tabrow-1')).toBeNull();
    expect(document.getElementById('tabstatus-2').textContent).toBe('💾 Saving…');

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false } });
    await promise;
  });

  it('ignores malformed tab-state payloads', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    expect(() => listener({ type: 'SIDEPANEL_EXTRACT_CHAT_PROGRESS', data: {} })).not.toThrow();
    expect(document.getElementById('tabrow-1')).toBeNull();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false } });
    await promise;
  });

  it('ignores unrelated message types', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    expect(() => listener({ type: 'SOMETHING_ELSE' })).not.toThrow();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false } });
    await promise;
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleFetchAllChats() — ZIP assembly and import
// ─────────────────────────────────────────────────────────────────────────────

describe('handleFetchAllChats() — ZIP assembly and import', () => {
  it('writes markdown files, metadata and an export log, then imports on merge', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: makeResultData() });

    const importBtn = await waitFor(strategyImportBtn);
    expect(state.dialog.show.mock.calls.at(-1)[0]).toContain('Import 3 chat(s) from copilot?');
    importBtn.click();

    await promise;

    // ── ZIP contents ──────────────────────────────────────────────────────
    const rootDir = expectZipContents('copilot');
    const topicDir = `${rootDir}/M365 Copilot`;
    const names = mocks.zipFile.mock.calls.map(([name]) => name);
    expect(names).toContain(`${topicDir}/Chat A.md`);
    expect(names).toContain(`${topicDir}/Chat A_1.md`);   // deduplicated
    expect(names).toContain(`${topicDir}/Chat C.md`);

    const metadata = JSON.parse(mocks.zipFile.mock.calls.find(([n]) => n.endsWith('_metadata.json'))[1]);
    expect(metadata).toMatchObject({ platform: 'copilot', totalChats: 3, needsExtract: true });

    const log = mocks.zipFile.mock.calls.find(([n]) => n.endsWith('_export-log.txt'))[1];
    expect(log).toContain('=== bAInder Bulk Export Log ===');
    expect(log).toContain('Platform: copilot');
    expect(log).toContain('Total chats discovered in cloud: 4');
    expect(log).toContain('--- ERRORS ---');
    expect(log).toContain('[#9] "Broken" (https://copilot.example/chats/9): timeout');
    expect(log).toContain('--- MESSAGE COUNT MISMATCHES ---');
    expect(log).toContain('expected 2 messages, got 1');
    expect(log).toContain('expected 1 messages, got 0');
    expect(log).toContain('--- MISSING CHATS ---');
    expect(log).toContain('Missing chats: 1');
    expect(log).toContain('Chats that failed to export:');
    expect(log).toContain('Summary: 1 error(s), 2 message count mismatch(es), 1 missing chat(s).');

    // ── Markdown bodies ───────────────────────────────────────────────────
    const chatAMd = mocks.zipFile.mock.calls.find(([n]) => n === `${topicDir}/Chat A.md`)[1];
    expect(chatAMd).toContain('title: "Chat A"');
    expect(chatAMd).toContain('url: https://copilot.example/chats/1');
    expect(chatAMd).toContain('date: 2026-01-02T03:04:05.000Z');
    expect(chatAMd).toContain('messageCount: 2');
    expect(chatAMd).toContain('### User');

    // Existing content keeps its body but picks up the better chatDate
    const chatA1Md = mocks.zipFile.mock.calls.find(([n]) => n === `${topicDir}/Chat A_1.md`)[1];
    expect(chatA1Md).toContain('date: 2026-02-03T04:05:06.000Z');

    // Content without a chatDate is passed through untouched
    const chatCMd = mocks.zipFile.mock.calls.find(([n]) => n === `${topicDir}/Chat C.md`)[1];
    expect(chatCMd).toContain('kept as-is');

    // ── Import ────────────────────────────────────────────────────────────
    const platformTopic = state.tree.getRootTopics().find(t => t.name === 'M365 Copilot');
    expect(platformTopic).toBeTruthy();
    expect(platformTopic.chatIds).toHaveLength(3);

    expect(state.chats).toHaveLength(3);
    expect(state.chats.map(c => c.title)).toEqual(['Chat A', 'Chat A', 'Chat C']);
    expect(new Set(state.chats.map(c => c.id)).size).toBe(3);
    expect(state.chats[0]).toMatchObject({
      title: 'Chat A',
      url: 'https://copilot.example/chats/1',
      source: 'copilot',
      topicId: platformTopic.id,
      messageCount: 1,
      metadata: { contentFormat: 'markdown-v1' },
    });
    // chatDate wins over extractedAt
    expect(state.chats[0].timestamp).toBe(Date.parse('2026-01-02T03:04:05.000Z'));

    expect(mocks.normaliseMessages).toHaveBeenCalledTimes(3);
    expect(mocks.extractChatEntities).toHaveBeenCalledTimes(3);
    expect(state.chatRepo.replaceAll).toHaveBeenCalledTimes(1);
    expect(mocks.saveTree).toHaveBeenCalledTimes(1);
    expect(state.renderer.setTree).toHaveBeenCalledWith(state.tree);
    expect(state.renderer.setChatData).toHaveBeenCalledWith(state.chats);
    expect(mocks.renderTreeView).toHaveBeenCalled();
    expect(mocks.refreshEntityController).toHaveBeenCalled();
    expect(mocks.refreshEntityTypeChipVisibility).toHaveBeenCalled();
    expect(mocks.updateStorageUsage).toHaveBeenCalled();
    expect(state.dialog.close).toHaveBeenCalled();
    expect(mocks.triggerDownload).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith('Imported 3 chat(s) to "M365 Copilot".', 'success');
  });

  it('reuses an existing platform topic and appends to existing chats', async () => {
    const state = makeState();
    const existingTopicId = state.tree.addTopic('M365 Copilot');
    state.chats = [{ id: 'existing', title: 'Old chat' }];
    _setContext(state);

    const { promise, listener } = startFetchAll();
    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: makeResultData([{ title: 'Chat D', url: 'u', messages: [] }]),
    });

    (await waitFor(strategyImportBtn)).click();
    await promise;

    expect(state.tree.getRootTopics()).toHaveLength(1);
    expect(state.tree.getRootTopics()[0].id).toBe(existingTopicId);
    expect(state.tree.topics[existingTopicId].chatIds).toHaveLength(1);
    expect(state.chats).toHaveLength(2);
    expect(state.chats[0].id).toBe('existing');
  });

  it('clears existing data first when the replace strategy is chosen', async () => {
    const state = makeState();
    state.tree.addTopic('Old topic');
    state.chats = [{ id: 'old' }];
    _setContext(state);

    const { promise, listener } = startFetchAll();
    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: makeResultData([{ title: 'Chat E', url: 'u', messages: [] }]),
    });

    await waitFor(strategyImportBtn);
    const replaceRadio = [...document.querySelectorAll('input[name="importStrategy"]')]
      .find(r => r.value === 'replace');
    replaceRadio.checked = true;
    // The change listener reveals the destructive-action warning
    replaceRadio.dispatchEvent(new Event('change'));
    expect(document.getElementById('importReplaceWarning').style.display).toBe('block');

    strategyImportBtn().click();
    await promise;

    expect(state.tree.getRootTopics()).toHaveLength(1);
    expect(state.tree.getRootTopics()[0].name).toBe('M365 Copilot');
    expect(state.chats).toHaveLength(1);
    expect(state.chats[0].title).toBe('Chat E');
  });

  it('falls back to a plain download when the strategy prompt is cancelled', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: makeResultData([{ title: 'Chat F', url: 'u', messages: [] }]),
    });

    await waitFor(() => document.getElementById('strategyCancelBtn'));
    document.getElementById('strategyCancelBtn').click();
    await promise;

    expect(mocks.triggerDownload).toHaveBeenCalledWith(
      `bAInder-copilot-all-chats-${todayTag()}.zip`, 'ZIP_BLOB', 'application/zip'
    );
    expect(mocks.showNotification).toHaveBeenCalledWith('Fetched 1 chat(s) from copilot', 'success');
    expect(state.chatRepo.replaceAll).not.toHaveBeenCalled();
  });

  it('downloads the ZIP when the in-memory import fails', async () => {
    const state = makeState();
    state.chatRepo.replaceAll.mockRejectedValueOnce(new Error('storage full'));
    _setContext(state);

    const { promise, listener } = startFetchAll();
    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: makeResultData([{ title: 'Chat G', url: 'u', messages: [] }]),
    });

    (await waitFor(strategyImportBtn)).click();
    await promise;

    expect(state.dialog.close).toHaveBeenCalled();
    expect(mocks.triggerDownload).toHaveBeenCalledWith(
      `bAInder-copilot-all-chats-${todayTag()}.zip`, 'ZIP_BLOB', 'application/zip'
    );
    expect(state.dialog.alert).toHaveBeenCalledWith(
      'Import failed: storage full\n\nThe ZIP file has been downloaded so your data is not lost.',
      'Import Error'
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleFetchAllChats() — failure paths
// ─────────────────────────────────────────────────────────────────────────────

describe('handleFetchAllChats() — failure paths', () => {
  it('alerts when the fetch result reports failure', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: false, error: 'tab crashed' } });
    await promise;

    expect(state.dialog.close).toHaveBeenCalled();
    expect(state.dialog.alert).toHaveBeenCalledWith('tab crashed', 'Fetch All Chats');
    expect(mocks.triggerDownload).not.toHaveBeenCalled();
  });

  it('alerts when the platform yields no conversations', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({ type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT', data: { success: true, platform: 'copilot', chats: [] } });
    await promise;

    expect(state.dialog.alert).toHaveBeenCalledWith('No conversations found on this platform.', 'Fetch All Chats');
  });

  it('alerts when the background cannot inject the fetcher', async () => {
    const state = makeState();
    _setContext(state);
    mocks.sendMessage.mockResolvedValueOnce({ success: false, error: 'no active tab' });

    await handleFetchAllChats();

    expect(mocks.removeListener).toHaveBeenCalled();
    expect(state.dialog.close).toHaveBeenCalled();
    expect(state.dialog.alert).toHaveBeenCalledWith('no active tab', 'Fetch All Chats');
  });

  it('uses a generic message when injection fails without an error', async () => {
    const state = makeState();
    _setContext(state);
    mocks.sendMessage.mockResolvedValueOnce({ success: false });

    await handleFetchAllChats();

    expect(state.dialog.alert).toHaveBeenCalledWith('Failed to start fetch', 'Fetch All Chats');
  });

  it('times out after the configured number of minutes', async () => {
    const state = makeState();
    _setContext(state);
    mocks.storageGet.mockResolvedValue({ extractSettings: { timeoutMin: '2' } });

    const promise = handleFetchAllChats();
    expect(mocks.removeListener).not.toHaveBeenCalled();

    await flushMicrotasks();
    expect(_timeouts).toHaveLength(1);
    expect(_timeouts[0].ms).toBe(120_000);

    _timeouts[0].fn();
    await promise;

    expect(mocks.removeListener).toHaveBeenCalled();
    expect(state.dialog.alert).toHaveBeenCalledWith('Fetch timed out after 2 minutes', 'Fetch All Chats');
  });

  it('falls back to the 90-minute timeout when settings cannot be read', async () => {
    const state = makeState();
    _setContext(state);
    mocks.storageGet.mockRejectedValueOnce(new Error('storage gone'));

    const promise = handleFetchAllChats();

    await flushMicrotasks();
    expect(_timeouts[0].ms).toBe(5_400_000);

    _timeouts[0].fn();
    await promise;

    expect(state.dialog.alert).toHaveBeenCalledWith('Fetch timed out after 90 minutes', 'Fetch All Chats');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// handleFetchAllChats() — markdown fallbacks and reporting edge cases
// ─────────────────────────────────────────────────────────────────────────────

describe('handleFetchAllChats() — markdown and reporting edge cases', () => {
  it('builds markdown from messages when the chat was API-fetched', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    const apiChat = {
      title: 'Quoted "title"',
      url: '',
      _apiFetched: true,
      content: 'ignored payload',
      messages: [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Answer' },
      ],
    };
    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: {
        success: true, platform: 'chatgpt', needsExtract: false, totalOriginalChats: 1,
        chats: [apiChat], errors: [], tabStates: [],
      },
    });

    await waitFor(strategyImportBtn);
    expect(state.dialog.show.mock.calls.at(-1)[0]).toContain('from chatgpt');

    const log = mocks.zipFile.mock.calls.find(([n]) => n.endsWith('_export-log.txt'))[1];
    expect(log).toContain('No errors or warnings. All chats exported successfully.');

    const md = mocks.zipFile.mock.calls.find(([n]) => n.endsWith('.md'))[1];
    expect(md).toContain('title: "Quoted \\"title\\""');
    expect(md).toContain('### User');
    expect(md).toContain('### Assistant');
    expect(md).not.toContain('url:');       // empty URL omitted

    strategyImportBtn().click();
    await promise;

    // Platform label comes from PLATFORM_LABELS for known platforms
    expect(state.tree.getRootTopics()[0].name).toBe('ChatGPT');
  });

  it('capitalises unknown platform ids when naming the topic', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: {
        success: true, platform: 'brandnew', needsExtract: false,
        chats: [{ title: 'Only chat', url: 'u', messages: [] }],
        errors: [], tabStates: [],
      },
    });

    await waitFor(strategyImportBtn);
    strategyImportBtn().click();
    await promise;

    expect(state.tree.getRootTopics()[0].name).toBe('Brandnew');
    expect(mocks.showNotification).toHaveBeenCalledWith('Imported 1 chat(s) to "Brandnew".', 'success');
  });

  it('omits the missing-chats section on a clean run', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: {
        success: true, platform: 'claude', needsExtract: false, totalOriginalChats: 1,
        chats: [{ title: 'Clean chat', url: 'u', messages: [{ role: 'user', content: 'x' }], messageCount: 1 }],
        errors: [], tabStates: [],
      },
    });

    await waitFor(strategyImportBtn);
    const log = mocks.zipFile.mock.calls.find(([n]) => n.endsWith('_export-log.txt'))[1];
    expect(log).not.toContain('--- MISSING CHATS ---');
    expect(log).not.toContain('--- ERRORS ---');
    expect(log).toContain('No errors or warnings. All chats exported successfully.');

    document.getElementById('strategyCancelBtn').click();
    await promise;
  });

  it('sanitises unsafe characters in chat file names', async () => {
    const state = makeState();
    _setContext(state);
    const { promise, listener } = startFetchAll();

    listener({
      type: 'SIDEPANEL_FETCH_ALL_CHATS_RESULT',
      data: {
        success: true, platform: 'copilot', needsExtract: false,
        chats: [{ title: 'a/b:c*d?e"f<g>h|i', url: 'u', messages: [] }],
        errors: [], tabStates: [],
      },
    });

    await waitFor(strategyImportBtn);
    const rootDir = `bAInder-bulk-copilot-${todayTag()}`;
    const names = mocks.zipFile.mock.calls.map(([name]) => name);
    expect(names).toContain(`${rootDir}/M365 Copilot/a_b_c_d_e_f_g_h_i.md`);

    document.getElementById('strategyCancelBtn').click();
    await promise;
  });
});
