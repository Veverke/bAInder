# 🚀 Releasing bAInder

Two **independent** tracks are involved in a release. The recurring confusion is
that the GitHub Pages deployment sounds like it publishes the extension — it
does not.

| Track | What it publishes | Trigger |
|---|---|---|
| **A — GitHub Release** | `releases/bainder-{chrome,edge}-v<version>.zip`, attached to the tag | pushing a `v*` tag → `.github/workflows/release.yml` |
| **B — Chrome Web Store** | the extension users actually install | **manual** upload in the [CWS dev console](https://chrome.google.com/webstore/devconsole) |

There is a third, unrelated deployment: **GitHub Pages** serves the
`docs/` folder of `main` (privacy policy, tutorial, roadmap). It is created by
GitHub's built-in `pages-build-deployment` workflow — there is no Pages
workflow in `.github/workflows/`. It never ships the extension.

> Store item: **bAInder - AI Chat Organizer**
> ID: `hemhohkamnggdidjhcehbdaccjnhalpn`
> Listing: https://chromewebstore.google.com/detail/hemhohkamnggdidjhcehbdaccjnhalpn
> Privacy policy URL: https://veverke.github.io/bAInder/privacy/

---

## 0. Current state (as of 2026-12-08)

| Thing | Value |
|---|---|
| `package.json` / `manifest.json` version | `1.0.2` |
| Chrome Web Store live version | `1.0.0` (store-updated 2026-05-27) |
| GitHub tags | `v1.0.2`, `v.1.0.0` (note the inconsistent dots) |
| GitHub Release assets | none — `v1.0.2` was published without a zip |

So the published store build (1.0.0) is two patch versions behind `main` (1.0.2),
and no zip has ever been attached to a GitHub Release. Bumping to `1.0.3` before
the next upload is optional but keeps tags, zips and store history aligned — the
store only requires the uploaded version to be **higher** than what is live.

---

## 1. Bump the version (both files!)

`manifest.json` decides what the stores see; `package.json` decides the zip
filename. They must match or `scripts/check-version.js` fails the release.

```powershell
# edit the "version" field in BOTH files, e.g. 1.0.2 → 1.0.3
npm run version:check          # ✓ version 1.0.3 consistent
```

---

## 2. Build, package, smoke-test

```powershell
npm ci
npm run version:check
npm run package:chrome         # → releases/bainder-chrome-v<version>.zip
npm test                       # optional but recommended
```

`npm run package:chrome` runs `vite build --mode chrome` and then
`scripts/package.js`, which zips **everything** in `dist/chrome/`.

Then load `dist/chrome/` at `chrome://extensions` → **Developer mode** →
**Load unpacked** and click through: save a chat, open the reader, export a ZIP.
This folder is byte-for-byte what the zip contains.

> **Why the zip is ~7.3 MB:** `vite.config.js` copies the whole `assets/` tree
> into `dist/chrome/` (the demo GIF is 3.7 MB, `assets/screenshots*` and
> `assets/store/` are store-listing artwork) and `build.sourcemap: true` emits
> ~1.9 MB of `.map` files. Only `assets/icons/` is needed at runtime (it is
> referenced from `manifest.json`). Trimming those from `scripts/package.js`
> would take the upload to roughly 1.5 MB — not required, purely cosmetic for
> review speed.

---

## 3. Publish the GitHub Release (still not the store)

Either push a tag and let CI do it:

```powershell
git tag v1.0.3
git push origin v1.0.3        # → release.yml: check versions → package → attach zips
```

…or do it by hand for a tag that already exists:

```powershell
npm run package:all
# GitHub → Releases → Draft a new release → choose/create the tag →
# attach releases/bainder-chrome-v1.0.3.zip and bainder-edge-v1.0.3.zip
```

Attaching the zip matters: it is the artifact you upload to the stores, so it
should be downloadable/archivable from the Release page.

---

## 4. Upload to the Chrome Web Store (the actual publish)

1. Open https://chrome.google.com/webstore/devconsole and pick the
   **bAInder - AI Chat Organizer** item (do **not** create a new item — that
   creates a second, unrelated listing).
2. **Package** tab → **Upload new package** → select
   `releases/bainder-chrome-v<version>.zip`.
   The upload is rejected if the version is not strictly higher than the live
   one, or if `manifest.json` inside the zip is invalid.
3. **Store listing** tab — only needed when text/artwork changed: short
   description (≤132 chars), detailed description, category *Productivity*,
   language *English*, 1–5 screenshots at exactly 1280×800
   (`assets/screenshots-cws/`), small promo tile 440×280
   (`assets/store/`), privacy policy URL `https://veverke.github.io/bAInder/privacy/`.
4. **Privacy practices** tab — re-check every host permission in the new
   `manifest.json`. Justifications are the ones in
   `docs/work-plan-release.md` → Phase 1.2, plus:

   | Origin | Justification |
   |---|---|
   | `https://copilot.cloud.microsoft/*` | Content script on Microsoft's unified Copilot host (`m365.cloud.microsoft` redirects here) |
   | `https://perplexity.ai/*` | Content script and Compare Mode execution on the bare-domain Perplexity host |
   | `https://www.perplexity.ai/*` | Content script, extraction and Compare Mode on the `www` host |
   | `https://chat.deepseek.com/*` | Content script for save button and chat extraction on DeepSeek |
   | `https://www.bing.com/*`, `https://th.bing.com/*` | Background fetch proxy for Copilot image assets |

   Also confirm *Single purpose*, *Data usage* (no data sold, nothing leaves the
   device) and the remote-code declaration (none) are still accurate.
5. **Distribution / Visibility** — public or unlisted as appropriate.
6. **Submit for review** (button at the top of the item page). Review normally
   takes 1–3 business days; a permission change can take longer.

Publishing is automatic once approved. Nothing in this repo is uploaded by CI —
track B is always a dashboard action.

### Edge Add-ons (optional, same zip)
https://partner.microsoft.com/dashboard/microsoftedge → the bAInder item →
**Packages** → upload `releases/bainder-edge-v<version>.zip` (built by
`npm run package:edge`; the only difference is
`src/manifests/manifest.edge.json`).

---

## 5. Automating the store upload (optional)

`chrome-webstore-upload-cli` can push the zip, which removes the manual upload
step (review/submit stays manual unless you also call `publish`). One-time setup:

1. Google Cloud console → create a project → enable **Chrome Web Store API**.
2. Create OAuth client credentials (type *Desktop app*) → get client ID/secret.
3. Run the CLI's `fetch-token` once, signed in as the publisher account, to get a
   refresh token.
4. Add repository secrets: `CWS_EXTENSION_ID`, `CWS_CLIENT_ID`,
   `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`.
5. Uncomment the **Upload to Chrome Web Store** step at the bottom of
   `.github/workflows/release.yml`.

---

## 6. Checklist

```text
[ ] version bumped in package.json AND manifest.json
[ ] npm run version:check passes
[ ] npm run package:chrome → releases/bainder-chrome-v<version>.zip
[ ] smoke-tested dist/chrome/ unpacked in the browser
[ ] tag pushed → release.yml green → zips attached to the GitHub Release
[ ] zip uploaded in the CWS dev console (Package tab)
[ ] store listing / privacy practices re-checked
[ ] submitted for review
[ ] after approval: verify the store shows the new version
```

---

## Notes on GitHub Pages

- Source: **Settings → Pages → Deploy from a branch → `main` / `/docs`**.
- Every push to `main` re-runs the built-in `pages-build-deployment`; the last
  run failing/succeeding says nothing about the extension.
- `docs/index.html` is the landing page (added 2026-12-08 — before that the site
  root returned 404, although `docs/privacy/` had always worked).
- If you enable **Settings → Pages → Source: GitHub Actions** you must add your
  own Pages workflow; the built-in deployment stops.

