#!/usr/bin/env node
/**
 * scripts/check-version.js
 *
 * Guards the two places a release version lives, plus (optionally) the git tag
 * that is about to be published:
 *
 *   package.json  version   ← drives the zip filename (scripts/package.js)
 *   manifest.json version   ← what the Chrome Web Store / Edge Add-ons reads
 *
 * Usage:
 *   node scripts/check-version.js            # package.json vs manifest.json
 *   node scripts/check-version.js v1.0.3     # …and require the tag to match
 *
 * Called by:
 *   npm run version:check
 *   .github/workflows/release.yml  (before packaging)
 */

import { readFileSync } from 'fs';

// ─── Load ─────────────────────────────────────────────────────────────────────

const { version: pkgVersion }      = JSON.parse(readFileSync('package.json', 'utf8'));
const { version: manifestVersion } = JSON.parse(readFileSync('manifest.json', 'utf8'));

/**
 * Normalise a version-ish string so historical tags stay comparable.
 * Real tags in this repo are inconsistent (`v1.0.2` vs `v.1.0.0`), so drop a
 * leading `v` and any dots that follow it rather than assuming `v<semver>`.
 * @param {string} value
 * @returns {string}
 */
const normalise = value => value.replace(/^v/i, '').replace(/^\.+/, '');

// ─── Checks ───────────────────────────────────────────────────────────────────

const problems = [];

if (pkgVersion !== manifestVersion) {
  problems.push(
    `package.json is ${pkgVersion} but manifest.json is ${manifestVersion} — ` +
    'bump BOTH files (scripts/package.js names the zip from package.json, the ' +
    'stores read manifest.json).',
  );
}

const rawTag = process.argv[2];
if (rawTag && normalise(rawTag) !== normalise(pkgVersion)) {
  problems.push(`tag "${rawTag}" does not match version "${pkgVersion}"`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  process.exit(1);
}

console.log(
  `✓ version ${pkgVersion} consistent (package.json, manifest.json` +
  (rawTag ? `, tag ${rawTag}` : '') + ')',
);
