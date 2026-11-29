# Manage Content: removable built-in texts

## Context
Built-in texts (~290 MB of SQLite: OSHB 58, LXX 75, UBS Hebrew 37, SBLGNT 30, BDB 28, UBS Greek 19, LSJ 17, Abbott-Smith 7, VCB 6, ULT 5, Dodson 1) ship inside the signed app bundle (`tauri.conf.json` → `resources/databases`, read via `STRUCTURA_RESOURCES_DIR` in `lib/db/index.ts`). Files there can't be deleted safely: doing so breaks the macOS signature, needs admin rights on Windows, and every installer update restores them. So removal could never free space or stick across updates.

**Approach (user-approved):** texts become **content packs** stored in the app data folder, outside the bundle.
- The standard installer ships no texts.
- Packs are downloaded on demand from a GitHub release.
- For offline use, the same release carries a **Structura-Content archive**, installed through "Install from file". This is a refinement of the "two installers" choice: a second app installer with texts inside would keep its built-in copies in the bundle, and they would return with every update.
- Updates never touch the content folder, so removed texts stay removed by design. "Add back" downloads immediately; there's no need to wait for the next update.
- OSHB and SBLGNT are removable, with a warning. Annotations are kept and reappear when the text is reinstalled.
- On the first launch after upgrading from 0.8.x, a "Choose your texts" screen opens with every pack pre-checked.

## Design

### 1. Content store and catalog (new `lib/content/`)
- `catalog.ts` lists the static pack definitions: `id`, display name (en/vi), kind (`bible`, `translation` or `lexicon`), file name, language, and which `textSource` or lexicon source it provides. Packs: OSHB, SBLGNT, LXX, ULT, VCB, BDB, UBSHebrew, AbbottSmith, Dodson, LSJ, UBSGreek.
- `store.ts` manages `CONTENT_DIR`:
  - In the packaged app: `<app_local_data_dir>/content` (local, not roaming: on Windows `app_data_dir` is the roaming folder, which is the wrong place for up to 290 MB; under MSIX the app names the package's own `LocalCache\content` folder explicitly rather than relying on AppData write redirection, which writes to the real `%LOCALAPPDATA%\com.structura.app` when that folder already exists, e.g. from the .exe installer; LocalCache survives Store updates and is removed on uninstall). `user.db` stays in `app_data_dir`. In dev: the current `data/`, so nothing changes for development.
  - Machine-local state lives in `CONTENT_DIR/state.json`: `{ installed: {id: {version, sha256, bytes}}, removed: string[], setupDone: bool }`. It is deliberately kept out of `user.db`, so a backup restored on another machine doesn't install or remove files there.
  - Helpers: `isInstalled(id)`, `listState()`, `diskUsage()`.
- Install pipeline:
  1. Stream the `.db.gz` to `*.part`.
  2. Gunzip and verify sha256.
  3. Rename atomically to the final file.
  4. Update `state.json` and remove the id from `removed`.
- Remove: close the cached connection first (needed on Windows, where open files are locked), delete the file plus any `-wal`/`-shm` files, then add the id to `removed`.
- Remote manifest: `content-manifest.json` on the release tagged `content-vN`, giving per pack `{version, url, bytes, gzBytes, sha256}`. The manifest URL comes from a constant next to `RELEASES_API_URL` in `app/api/version-check/route.ts`.

### 2. DB layer (`lib/db/index.ts`)
- Point the source and lexicon paths at `CONTENT_DIR` instead of `RESOURCES_DIR`. Lexica, LXX, ULT and VCB already return `null` when their file is missing.
- `getOshbDb()`, `getSblgntDb()` and `getDbAndLookups()` currently assume the file exists; they fall back to a legacy `source.db`. Change them to return `null` or throw a typed `ContentNotInstalledError`.
- Add `closeContentDb(id)`, which evicts a pack from `dbCache` and `_lexiconDbCache` and closes its sqlite handle.
- Lookup maps already tolerate a missing file (`EMPTY_LOOKUP_MAPS`). Make sure they rebuild after an install.

### 3. Graceful "not installed" handling
- **Pages:** `app/[book]/[source]/[chapter]/page.tsx`, the passage page, the synoptic page and the export pages check `isInstalled` first. If the text is missing they show a `<ContentNotInstalled id>` card with the size and an "Install" button instead of crashing.
- **API routes** that call `getDbAndLookups` (search, words, vocabulary, export, and so on) return `409 {error:"content_not_installed", id}`. One shared guard helper handles this, rather than per-route logic.
- **Source pickers:** the source, translation and lexicon pickers, and the home page's `hiddenSources` handling in `components/home/HomeContent.tsx`, list only installed packs. The existing "hidden sources" setting is unchanged; it still means "installed but hidden".

### 4. API (`app/api/content/`)
- `GET /api/content` returns the catalog, local state, manifest (cached; offline still works), disk usage, which updates are available for installed packs only, and annotation counts per text source. The counts come from user tables that have a `text_source` column and feed the removal warning.
- `POST /api/content/install {ids}` queues downloads. `GET /api/content/progress` reports per-pack bytes and status, and is polled.
- `DELETE /api/content {ids}` removes the listed packs.
- `POST /api/content/import {path}` installs from a Structura-Content archive or folder. The path comes from the Tauri dialog (`tauri-plugin-dialog` is already a dependency); in the browser/dev build a file upload is used instead. Each pack is checked against its sha256 in the archive's manifest.

### 5. UI
- **Rename** "Manage Translations" to **"Manage Content"** (vi: "Quản lý nội dung"). That covers the `manageTranslations` and `title` keys in `lib/i18n/translations.ts` (about 5 places), `HomeContent.tsx`, `ImportForm.tsx`, and the page metadata.
- Move the route to `/content` and make `/translations` redirect there.
- **New page `app/content/page.tsx`**, with these sections:
  1. **Built-in texts:** a table with checkbox, name, type, size, status (Installed / Update available / Not installed / Removed), and total disk used.
     - "Remove selected" opens a confirmation listing what will be hidden (for example "OSHB: 1,240 annotations will be hidden until reinstalled").
     - Removed texts get an **"Add back"** button.
     - "Update" appears on installed packs that have a newer version.
     - "Install from file…" handles the offline archive.
  2. **Translations:** the existing `app/translations/TranslationsPanel.tsx`, embedded unchanged.
- **Setup screen `app/content/setup/page.tsx`:**
  - Shown whenever `state.json` has `setupDone: false`, which covers a fresh install and the first launch after upgrading from 0.8.x.
  - Every pack is pre-checked, with sizes and a total, plus a Download button, progress bars, and an "Install from file" link.
  - It is triggered by a redirect in the root layout and home page.
  - In dev mode, packs already present in `data/` are recorded as installed and setup is marked done automatically.
- **Updates:** a pack that was removed is never offered or installed by an app update or a content update. Only packs that are already installed get the "Update available" badge.

### 6. Packaging and CI
- `src-tauri/tauri.conf.json`: drop the `resources/databases/*.db` entries; keep `server`, `seed` and `user.db.template`.
- `src-tauri/src/lib.rs` `spawn_server`: set `STRUCTURA_CONTENT_DIR=<app_local_data_dir>/content` (create it if missing) and keep the debug-mode `data/` path.
- `scripts/copy-databases.mjs`: stop copying the databases into the bundle.
- New `scripts/build-content-packs.mjs` gzips each DB, computes sha256 and sizes, and writes `content-manifest.json` plus `Structura-Content-vN.zip`.
- `.github/workflows/build.yml`: a manual `content-release` workflow input publishes these to a `content-vN` release. This only needs to run when a text changes, not on every app release.

### 7. Microsoft Store (MSIX)
The Store package is built by `.github/workflows/build.yml` (MSIX identity from the `MSIX_PUBLISHER` secret). MSIX installs into a read-only folder and replaces the whole package on update, which this design already assumes. Downloading SQLite packs is data, not code, so Store policy allows it. Additions:
- **Storage:** content in `app_local_data_dir` (see §1).
- **Offline first launch:** the setup screen must stay usable without network: clear error text, Retry, and "Install from file" always visible. It must never show a blank or broken app, because certification requires the app to be functional.
- **Certification notes** (Partner Center → submission → Notes for certification): explain that the first launch downloads texts from GitHub over HTTPS, needs internet, and that SBLGNT (~30 MB) is a quick one to test with. Keep this text in `plans/` or the release checklist so it's reused each submission.
- **Privacy policy** (`docs/privacy-policy.html`): replace "never sent over the internet" with wording that says Structura contacts GitHub to check for updates and download texts; GitHub receives the device's IP address as with any download; no personal data or annotations are sent. Publish this before the first Store submission with content packs.
- **Not used:** Store optional packages / add-ons for content. They're Store-only and awkward with Tauri, and would mean a second delivery path next to macOS and Linux.

## Critical files
`lib/db/index.ts`, new `lib/content/{catalog,store}.ts`, `app/api/content/**`, `app/content/**`, `app/translations/page.tsx` (redirect), `lib/i18n/translations.ts`, `components/home/HomeContent.tsx`, `app/import/ImportForm.tsx`, `app/[book]/[source]/[chapter]/page.tsx` and the passage, synoptic and export pages, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`, `scripts/copy-databases.mjs`, `.github/workflows/build.yml`, `docs/privacy-policy.html`.

## Verification
1. **Dev, with a test content dir:** run with `STRUCTURA_CONTENT_DIR` pointing at a scratch folder, seeded with a local manifest served from `data/` by a test server.
   - The setup screen appears; install a subset.
   - A chapter of a missing text shows the Install card.
   - API routes return 409 rather than 500.
2. **Remove LXX and BDB:** the files are deleted, disk usage drops, they disappear from pickers, and they appear under Removed with "Add back".
3. **Restart the server** (simulating an app update): the removed packs stay removed and no download is triggered. "Add back" reinstalls with progress and a checksum check.
4. **Remove OSHB:** the warning shows the annotation count. Afterwards, Gen pages show the Install card, and reinstalling brings the annotations back unchanged.
5. **Install from file** with `Structura-Content-vN.zip`. A corrupted pack fails the sha256 check and leaves the existing file alone.
6. **Switch the language to Vietnamese:** all new strings are translated.
7. **Packaged build:** a `tauri build` bundle contains no databases and the first launch goes to setup. Upgrade over a 0.8.x install with a copy of the live `user.db`: annotations survive and setup is pre-checked.
8. **Windows MSIX:** install the built `.msix` (signed with the local test certificate), confirm content lands under `%LOCALAPPDATA%\Packages\<package>\LocalCache\content`, remove a text, install a newer `.msix` over it and confirm the text stays removed, then uninstall and confirm the content folder is gone. Repeat the first launch with networking disabled and check that setup shows the offline options.
