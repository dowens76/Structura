# Microsoft Store submission: content packs

Reuse for every Store submission from the first version that downloads its
texts (content packs) instead of bundling them.

## Notes for certification

Paste into Partner Center → the submission → **Notes for certification**:

> Structura is a Bible study app. To keep the package small, its Bible texts
> and dictionaries are downloaded after installation rather than included in
> the package. They are data files (SQLite databases), not code.
>
> On first launch the app shows a "Choose your texts" screen with every text
> selected. Press "Download and install" to fetch them from the app's own
> GitHub releases over HTTPS (about 70 MB in total). For a quick check,
> untick everything except "Greek New Testament (SBLGNT)" (about 8 MB), install
> it, press Continue, then open any New Testament book (e.g. Matthew) from the
> home screen.
>
> An internet connection is needed for this download. Without one, the setup
> screen explains this and offers Retry, "Install from file…" (an offline
> archive from the same GitHub release) and "Skip for now". The app remains
> usable after skipping, and texts can be installed later from Manage Content
> on the home screen.
>
> No account, sign-in or payment is required. The app sends no personal data;
> see the privacy policy.

## Before submitting

- [ ] A `content-vN` release exists on GitHub (Actions → **Content release**)
      and includes `content-manifest.json`, the `.db.gz` packs and
      `Structura-Content-vN.zip`.
- [ ] The updated privacy policy (Internet Connections section) is live at
      <https://dowens76.github.io/Structura/privacy-policy.html>, and the
      privacy policy URL in Partner Center points to it.
- [ ] On a Windows test machine with the built `.msix` installed:
  - [ ] First launch shows "Choose your texts"; installing SBLGNT works.
  - [ ] Content lands under
        `%LOCALAPPDATA%\Packages\<package>\LocalCache\content`, and nothing
        is created under `%LOCALAPPDATA%\com.structura.app\content`.
  - [ ] Remove a text, install a newer `.msix` over it: the text stays removed.
  - [ ] Uninstall: the content folder is gone.
  - [ ] With networking disabled, first launch shows the offline message with
        Retry, "Install from file…" and "Skip for now", and "Skip for now"
        reaches a working home screen.
- [ ] Store listing text doesn't promise that texts are included in the
      download (they're downloaded on first launch).

## Policy notes

- Downloading SQLite data after install is data, not code, and is allowed.
  Store **optional packages / add-ons** are deliberately not used: they're
  Store-only and would mean a second delivery path next to macOS and Linux.
- The app must stay functional without a network: the setup screen never
  blocks, and missing texts show an "isn't installed" card rather than an
  error page.
