import { defineConfig } from 'vite';
import { resolve } from 'path';
import { readFileSync, writeFileSync, cpSync, existsSync } from 'fs';
import {
  getContentScriptMatchPatterns,
  getHostPermissionPatterns,
} from './src/lib/config/platforms.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Deep-merge `override` into `base`.
 * Plain objects are merged recursively; arrays and primitives in `override` win.
 */
function deepMerge(base, override) {
  const result = { ...base };
  for (const [key, val] of Object.entries(override)) {
    const baseVal = base[key];
    if (
      val !== null && typeof val === 'object' && !Array.isArray(val) &&
      baseVal !== null && typeof baseVal === 'object' && !Array.isArray(baseVal)
    ) {
      result[key] = deepMerge(baseVal, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Strip leading path segments, keeping only the basename.
 * e.g. "src/background/background.js" → "background.js"
 */
const flatten = p => (p ? p.replace(/^.*\/([^/]+)$/, '$1') : p);

// ─── Classic (non-module) content scripts ────────────────────────────────────

/**
 * Bundles that are injected as CLASSIC scripts, by Vite entry name:
 *   • `content.js`, `audio-interceptor.js` → manifest `content_scripts[].js`
 *   • `bulk-fetcher.js`                    → `chrome.scripting.executeScript`
 *
 * A classic script cannot contain top-level `import`/`export`, so these bundles
 * must be completely self-contained.
 */
const CLASSIC_SCRIPT_ENTRIES = ['content', 'bulk-fetcher', 'audio-interceptor'];

/** The shared, dependency-free config module every bundle wants to import. */
const SHARED_CONFIG_MODULE = 'src/lib/config/platforms.js';

/**
 * Give each classic content script its own private copy of the shared config.
 *
 * Rollup's default behaviour is to hoist any module imported by two or more
 * entries into a separate ES chunk. For `src/lib/config/platforms.js` that
 * emits `import{d as x}from"./platforms.js"` into `content.js` and
 * `bulk-fetcher.js`, which is a fatal `SyntaxError` for a classic script.
 *
 * (That build behaviour is exactly why the supported-host list used to be
 * copy-pasted into every file rather than imported.)
 *
 * For classic entries only, we remap the import to a virtual module id scoped
 * to that entry. A distinct id is a distinct module as far as Rollup is
 * concerned, so each entry gets the source inlined and nothing is shared.
 * Module-based bundles (background, side panel, reader, compare) keep importing
 * the real module and continue to share a single chunk.
 */
function privateSharedConfigCopies() {
  const VIRTUAL_PREFIX = '\0bainder-private-copy:';
  return {
    name: 'bainder-private-shared-config',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer) return null;
      // Only remap imports made *by* a classic entry — never by a module entry,
      // otherwise the module bundles would each get their own copy too.
      const importerPath = importer.split('?')[0].replace(/\\/g, '/');
      const owner = CLASSIC_SCRIPT_ENTRIES.find(name => importerPath.endsWith(`/${name}.js`));
      if (!owner) return null;

      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved || !resolved.id.replace(/\\/g, '/').endsWith(SHARED_CONFIG_MODULE)) return null;

      return `${VIRTUAL_PREFIX}${owner}`;
    },
    load(id) {
      if (!id.startsWith(VIRTUAL_PREFIX)) return null;
      return readFileSync(SHARED_CONFIG_MODULE, 'utf8');
    },
  };
}

/**
 * Fail the build if a classic script ended up with a static import, a dynamic
 * import, or an export. Without this, a future refactor could reintroduce a
 * shared chunk and the extension would break at runtime with an opaque
 * "Cannot use import statement outside a module" in the page console.
 *
 * Uses Rollup's own chunk metadata, so it is exact — no regex guessing.
 */
function assertClassicScriptsSelfContained() {
  return {
    name: 'bainder-assert-classic-scripts-self-contained',
    generateBundle(_options, bundle) {
      const problems = [];
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        const entryName = chunk.name;
        if (!CLASSIC_SCRIPT_ENTRIES.includes(entryName)) continue;

        if (chunk.imports.length > 0) {
          problems.push(`${entryName}.js statically imports ${chunk.imports.join(', ')}`);
        }
        if (chunk.dynamicImports.length > 0) {
          problems.push(`${entryName}.js dynamically imports ${chunk.dynamicImports.join(', ')}`);
        }
        if (chunk.exports.length > 0) {
          problems.push(`${entryName}.js exports ${chunk.exports.join(', ')}`);
        }
      }
      if (problems.length > 0) {
        this.error(
          'Classic content scripts must be self-contained (they are injected as plain ' +
          '<script>s and cannot use import/export):\n  - ' + problems.join('\n  - ') +
          '\n\nIf a new shared module caused this, move it into SHARED_CONFIG_MODULE ' +
          '(src/lib/config/platforms.js) or add it to privateSharedConfigCopies().',
        );
      }
    },
  };
}

// ─── Manifest + asset plugin ──────────────────────────────────────────────────

/**
 * After Vite writes the bundle, produce a complete, self-contained extension
 * package in outDir:
 *   • Merge manifest.json with a browser-specific override (if present)
 *   • Rewrite entry-point paths to match Vite's flat output structure
 *   • Copy the static assets/ directory
 */
function extensionManifestPlugin(browser, outDir) {
  return {
    name: 'extension-manifest',
    closeBundle() {
      // 1. Load and merge manifests
      const base = JSON.parse(readFileSync('manifest.json', 'utf8'));
      let override = {};
      const overridePath = `src/manifests/manifest.${browser}.json`;
      if (existsSync(overridePath)) {
        override = JSON.parse(readFileSync(overridePath, 'utf8'));
        console.log(`[bAInder] merging ${overridePath}`);
      }
      const merged = deepMerge(base, override);

      // 1b. Generate the URL allow-lists from the single source of truth
      //     (src/lib/config/platforms.js). These keys are deliberately absent
      //     from manifest.json so the list cannot drift: add a platform there,
      //     and both the content-script matches and host permissions follow.
      merged.host_permissions = getHostPermissionPatterns();
      const matchPatterns = getContentScriptMatchPatterns();
      if (merged.content_scripts) {
        // Every content-script entry gets the full platform list. (All entries
        // are currently identical; if a future entry needs a narrower scope,
        // give it an explicit `matches` and skip it here.)
        merged.content_scripts = merged.content_scripts.map(cs => ({
          ...cs,
          matches: [...matchPatterns],
        }));
      }
      console.log(`[bAInder] ✓ manifest URL lists generated from ` +
        `${matchPatterns.length} platform hosts`);

      // 2. Rewrite entry-point paths to match Vite's actual output structure:
      //    - JS entries (background, content) are flattened to the outDir root.
      //    - HTML entries (sidepanel, reader) keep their src/ directory structure.
      //    So only JS paths need rewriting; HTML paths are left unchanged.
      if (merged.background?.service_worker) {
        merged.background.service_worker = flatten(merged.background.service_worker);
      }
      if (merged.content_scripts) {
        merged.content_scripts = merged.content_scripts.map(cs => ({
          ...cs,
          js: cs.js?.map(flatten),
        }));
      }
      // side_panel.default_path NOT flattened — Vite preserves the HTML path.

      // 3. Write the merged manifest into the dist directory
      writeFileSync(`${outDir}/manifest.json`, JSON.stringify(merged, null, 2));

      // 4. Copy the static assets (icons, etc.)
      if (existsSync('assets')) {
        cpSync('assets', `${outDir}/assets`, { recursive: true });
      }

      console.log(`[bAInder] ✓ ${browser} build ready → ${outDir}/`);
    },
  };
}

/**
 * Wrap the bulk-fetcher bundle in an IIFE to prevent its top-level const
 * declarations (minified from inlined imports like html-to-markdown.js)
 * from clashing with page-level variables when injected via executeScript.
 *
 * Without this, Vite emits e.g. "const H=new Set([...])" at the top level,
 * causing "SyntaxError: Identifier 'H' has already been declared".
 *
 * This plugin must run AFTER closeBundle so the file already exists on disk.
 */
function wrapBulkFetcherPlugin(outDir) {
  return {
    name: 'wrap-bulk-fetcher-iife',
    closeBundle() {
      const filePath = `${outDir}/bulk-fetcher.js`;
      if (!existsSync(filePath)) return;
      let code = readFileSync(filePath, 'utf8');
      // Strip an existing leading "use strict" so it moves inside the IIFE
      code = code.replace(/^['"]use strict['"];\s*/i, '');
      code = `(function(){\n'use strict';\n${code}\n})();\n`;
      writeFileSync(filePath, code, 'utf8');
      console.log(`[bAInder] ✓ wrapped bulk-fetcher.js in IIFE → ${filePath}`);
    },
  };
}

// ─── Config ───────────────────────────────────────────────────────────────────

export default defineConfig(({ mode }) => {
  // `vite build --mode edge`   → browser = 'edge'
  // `vite build --mode chrome` → browser = 'chrome'
  // `vite build`               → browser = 'chrome' (production default)
  const browser = ['chrome', 'edge', 'firefox'].includes(mode) ? mode : 'chrome';
  const outDir  = `dist/${browser}`;

  return {
  build: {
      sourcemap: true,
      rollupOptions: {
        input: {
          background:           resolve(__dirname, 'src/background/background.js'),
          content:              resolve(__dirname, 'src/content/content.js'),
          'audio-interceptor':  resolve(__dirname, 'src/content/audio-interceptor.js'),
          'bulk-fetcher':       resolve(__dirname, 'src/content/bulk-fetcher.js'),
          sidepanel:  resolve(__dirname, 'src/sidepanel/sidepanel.html'),
          reader:     resolve(__dirname, 'src/reader/reader.html'),
          compare:    resolve(__dirname, 'src/compare/compare.html'),
        },
        output: {
          entryFileNames: '[name].js',
          // Chrome rejects filenames starting with "_" — strip any leading underscores.
          chunkFileNames: (chunkInfo) => `${chunkInfo.name.replace(/^_+/, '')}.js`,
          assetFileNames: '[name].[ext]',
        },
      },
      outDir,
      emptyOutDir: true,
    },

    plugins: [
      privateSharedConfigCopies(),
      extensionManifestPlugin(browser, outDir),
      wrapBulkFetcherPlugin(outDir),
      assertClassicScriptsSelfContained(),
    ],
  };
});

