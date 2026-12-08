import { vi } from 'vitest';

// ─── Web Storage shim ────────────────────────────────────────────────────────
// Node.js >= 22 defines an experimental `localStorage`/`sessionStorage` getter on
// globalThis (backed by the `--localstorage-file` flag). When the flag is absent the
// getter returns `undefined` and prints an ExperimentalWarning.
//
// Vitest's happy-dom environment only copies `window` keys onto globalThis when the key
// is either part of its hard-coded key list or not already present on globalThis
// (`getWindowKeys()` in vitest/dist/chunks). `localStorage` is not in that list, so the
// happy-dom implementation is skipped and every `localStorage.*` access in tests throws
// `TypeError: Cannot read properties of undefined`.
//
// Install happy-dom's Storage on globalThis so tests get a real Web Storage
// implementation regardless of the Node.js version that runs the suite.
for (const storageKey of ['localStorage', 'sessionStorage']) {
  if (globalThis[storageKey] === undefined && typeof globalThis.Storage === 'function') {
    Object.defineProperty(globalThis, storageKey, {
      value: new globalThis.Storage(),
      configurable: true,
      writable: true
    });
  }
}

// Mock Chrome Extension APIs
global.chrome = {
  // Storage API
  storage: {
    local: {
      get: vi.fn((keys, callback) => {
        if (callback) {
          callback({});
        }
        return Promise.resolve({});
      }),
      set: vi.fn((items, callback) => {
        if (callback) {
          callback();
        }
        return Promise.resolve();
      }),
      remove: vi.fn((keys, callback) => {
        if (callback) {
          callback();
        }
        return Promise.resolve();
      }),
      clear: vi.fn((callback) => {
        if (callback) {
          callback();
        }
        return Promise.resolve();
      }),
      getBytesInUse: vi.fn((keys, callback) => {
        if (callback) {
          callback(0);
        }
        return Promise.resolve(0);
      })
    },
    session: {
      get: vi.fn((keys, callback) => {
        if (callback) {
          callback({});
        }
        return Promise.resolve({});
      }),
      set: vi.fn((items, callback) => {
        if (callback) {
          callback();
        }
        return Promise.resolve();
      }),
      remove: vi.fn((keys, callback) => {
        if (callback) {
          callback();
        }
        return Promise.resolve();
      })
    },
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }
  },

  // Runtime API
  runtime: {
    sendMessage: vi.fn((message, callback) => {
      if (callback) {
        callback({ success: true });
      }
      return Promise.resolve({ success: true });
    }),
    onMessage: {
      addListener: vi.fn(),
      removeListener: vi.fn()
    },
    onInstalled: {
      addListener: vi.fn()
    },
    onStartup: {
      addListener: vi.fn()
    },
    getManifest: vi.fn(() => ({
      version: '1.0.0',
      name: 'bAInder'
    })),
    getURL: vi.fn((path) => `chrome-extension://test-id/${path}`),
    lastError: null
  },

  // Tabs API
  tabs: {
    query: vi.fn((queryInfo, callback) => {
      // Default: no existing tabs match (avoids false deduplication in tests)
      const tabs = [];
      if (callback) callback(tabs);
      return Promise.resolve(tabs);
    }),
    create: vi.fn((createProperties, callback) => {
      const tab = { id: 2, ...createProperties };
      if (callback) callback(tab);
      return Promise.resolve(tab);
    }),
    update: vi.fn((tabId, updateProperties, callback) => {
      const tab = { id: tabId, ...updateProperties };
      if (callback) callback(tab);
      return Promise.resolve(tab);
    }),
    onUpdated: {
      addListener: vi.fn(),
      removeListener: vi.fn()
    },
    sendMessage: vi.fn((tabId, message, callback) => {
      if (callback) callback({ success: true });
      return Promise.resolve({ success: true });
    })
  },

  // Scripting API
  scripting: {
    executeScript: vi.fn(() => Promise.resolve([{ result: { found: false } }]))
  },

  // Windows API
  windows: {
    update: vi.fn((windowId, updateInfo, callback) => {
      const win = { id: windowId, ...updateInfo };
      if (callback) callback(win);
      return Promise.resolve(win);
    }),
    getCurrent: vi.fn((callback) => {
      const win = { id: 1, focused: true };
      if (callback) callback(win);
      return Promise.resolve(win);
    })
  },

  // Action API (for toolbar icon)
  action: {
    onClicked: {
      addListener: vi.fn()
    },
    setIcon: vi.fn(),
    setBadgeText: vi.fn(),
    setBadgeBackgroundColor: vi.fn()
  },

  // Side Panel API
  sidePanel: {
    open: vi.fn((options, callback) => {
      if (callback) {
        callback();
      }
      return Promise.resolve();
    }),
    setOptions: vi.fn()
  }
};

// Reset all mocks before each test
beforeEach(() => {
  vi.clearAllMocks();
});

// Helper function to set mock return values for storage
export function setStorageMockData(data) {
  global.chrome.storage.local.get.mockImplementation((keys, callback) => {
    const result = typeof keys === 'string' ? { [keys]: data[keys] } : data;
    if (callback) {
      callback(result);
    }
    return Promise.resolve(result);
  });
}

// Helper function to clear storage mock data
export function clearStorageMock() {
  global.chrome.storage.local.get.mockImplementation((keys, callback) => {
    if (callback) {
      callback({});
    }
    return Promise.resolve({});
  });
}

// Helper function to get what was saved to storage
export function getStorageMockCalls() {
  return global.chrome.storage.local.set.mock.calls;
}

// Helper function to capture messages sent via runtime
export function getMessageMockCalls() {
  return global.chrome.runtime.sendMessage.mock.calls;
}
