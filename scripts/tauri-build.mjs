/**
 * tauri-build.mjs
 *
 * Cross-platform Tauri build orchestrator. Replaces the bash-chained
 * `tauri:build` npm script so it works on macOS, Windows, and Linux.
 *
 * Steps:
 *   1. Download the sidecar Node.js binary for the current target triple
 *   2. Create the user.db template
 *   3. Copy the Synoptic seed data (texts are content packs, not bundled)
 *   4. Build Next.js + run `tauri build` with platform-appropriate bundles
 *   5. macOS only: fix the flattened server/ directory in the .app bundle
 *
 * Run: npm run tauri:build
 */
import { execSync } from "child_process";
import { writeFileSync, unlinkSync, existsSync, readdirSync, rmSync, readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function run(cmd, label, env) {
  console.log(`\n▶ ${label ?? cmd}`);
  execSync(cmd, { stdio: "inherit", cwd: ROOT, env: env ?? process.env });
}

const hostArch = process.arch === "arm64" ? "arm64" : "x64";

// 1. (No longer needed.) better-sqlite3 >= 13 ships prebuilt N-API binaries
//    for every platform/arch in a single npm install (node_modules/better-sqlite3/prebuilds/),
//    and resolves the right one at runtime by process.platform/arch — no
//    per-arch `npm rebuild --build-from-source` step required anymore.

// 2. Download sidecar Node binary
run("node scripts/download-node-binary.mjs", "Downloading sidecar Node binary");

// 3. Build user.db template
run("npx tsx scripts/create-user-db-template.ts", "Building user.db template");

// 4. Copy the Synoptic View seed data into the Tauri resources. The source
//    databases are not bundled: they're content packs, published separately
//    to a content-vN release (scripts/build-content-packs.ts, content-release
//    workflow) and downloaded by the app on demand.
run("node scripts/copy-seed.mjs", "Copying seed data to Tauri resources");

// 5. Build Next.js (beforeBuildCommand).
run("npm run build:next", "Building Next.js");

// 6/7. (No longer needed.) better-sqlite3's prebuilds/ directory — copied into
//    the server bundle as-is by copy-standalone.mjs / serverExternalPackages —
//    already contains every target's binary, and lib/binding.js picks the
//    right one at runtime by process.platform/arch. No arch-specific rebuild
//    or copy-in step required.
//    TAURI_BUILD_TARGET is only set by CI's cross-compile matrix; a plain
//    local `npm run tauri:build` doesn't set it, so fall back to the host arch.
const target = process.env.TAURI_BUILD_TARGET;
const npmArch = target ? (target.startsWith("aarch64") ? "arm64" : "x64") : hostArch;

// 8. Remove musl-libc Sharp variants on Linux.
//    sharp ships separate native binaries for glibc (Ubuntu/Debian) and musl libc
//    (Alpine). Both land in the Next.js standalone bundle. On a glibc runner the
//    musl binaries have an unsatisfied dependency on libc.musl-x86_64.so.1, which
//    makes linuxdeploy abort with "Could not find dependency". Strip them out before
//    Tauri packages the AppDir.
if (process.platform === "linux") {
  const imgDir = path.join(ROOT, "src-tauri/resources/server/node_modules/@img");
  if (existsSync(imgDir)) {
    console.log("\n▶ Removing musl Sharp variants from server bundle");
    for (const pkg of readdirSync(imgDir)) {
      if (pkg.includes("musl")) {
        rmSync(path.join(imgDir, pkg), { recursive: true });
        console.log(`  removed: @img/${pkg}`);
      }
    }
  }

  // better-sqlite3 ships one prebuilt .node addon per platform/arch/libc in
  // prebuilds/ (linux-x64, linux-arm64, linuxmusl-x64, linuxmusl-arm64,
  // darwin-*, win32-*); lib/binding.js picks exactly one by filename at
  // runtime, so only the current target's file is ever needed. linuxdeploy
  // scans every .node file as an ELF and tries to resolve its dynamic deps —
  // the linuxmusl-x64 build depends on libc.musl-x86_64.so.1, which doesn't
  // exist on a glibc runner, so it aborts the whole bundle with "Could not
  // find dependency". Strip everything but the matching prebuild first.
  const prebuildsDir = path.join(ROOT, "src-tauri/resources/server/node_modules/better-sqlite3/prebuilds");
  if (existsSync(prebuildsDir)) {
    const keep = `linux-${npmArch}.node`;
    console.log(`\n▶ Pruning better-sqlite3 prebuilds to ${keep}`);
    for (const file of readdirSync(prebuildsDir)) {
      if (file !== keep) {
        rmSync(path.join(prebuildsDir, file));
        console.log(`  removed: ${file}`);
      }
    }
  }
}

// 8b. macOS: keep only this target's better-sqlite3 prebuild (same reasoning as
//     the Linux pruning above). The Windows/Linux .node files are never loaded
//     on macOS, and step 9 can't sign them reliably: codesign stores a
//     non-Mach-O file's signature in xattrs and rejects the file ("timestamps
//     differ by N seconds - check your system clock") once its preserved
//     mtime and its ctime are more than a few minutes apart, which a slow local
//     build easily exceeds.
if (process.platform === "darwin") {
  const prebuildsDir = path.join(ROOT, "src-tauri/resources/server/node_modules/better-sqlite3/prebuilds");
  if (existsSync(prebuildsDir)) {
    const keep = `darwin-${npmArch}.node`;
    console.log(`\n▶ Pruning better-sqlite3 prebuilds to ${keep}`);
    for (const file of readdirSync(prebuildsDir)) {
      if (file !== keep) {
        rmSync(path.join(prebuildsDir, file));
        console.log(`  removed: ${file}`);
      }
    }
  }
}

// 9. macOS: re-sign all .node files in the server bundle with a secure timestamp.
//    Pre-built native binaries (e.g. sharp) ship unsigned or without a timestamp,
//    which causes Apple notarization to fail with "signature does not include a
//    secure timestamp". Re-signing forces codesign to add one.
if (process.platform === "darwin") {
  const tauriConf = JSON.parse(readFileSync(path.join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));
  const signingIdentity = process.env.APPLE_SIGNING_IDENTITY || tauriConf.bundle?.macOS?.signingIdentity;
  if (signingIdentity) {
    const serverDir = path.join(ROOT, "src-tauri/resources/server");
    // Sign both .node native addons and .dylib shared libraries (e.g. sharp-libvips)
    const nativeFiles = execSync(
      `find "${serverDir}" \\( -name "*.node" -o -name "*.dylib" \\)`,
      { encoding: "utf8" }
    ).trim().split("\n").filter(Boolean);
    if (nativeFiles.length > 0) {
      console.log(`\n▶ Re-signing ${nativeFiles.length} native file(s) with timestamp`);
      const keychainFlag = process.env.KEYCHAIN_PATH ? `--keychain "${process.env.KEYCHAIN_PATH}"` : "";
      for (const f of nativeFiles) {
        execSync(`codesign --force --sign "${signingIdentity}" ${keychainFlag} --timestamp "${f}"`, { stdio: "inherit", cwd: ROOT });
        console.log(`  signed: ${path.relative(ROOT, f)}`);
      }
    }
  }
}

// 11. Tauri build — platform-specific bundle targets
//    macOS:   build .app only (we create the DMG manually to fix server/ first)
//    Windows: NSIS installer
//    Linux:   AppImage + deb.  appimagetool is itself an AppImage; CI runners
//             lack kernel FUSE support, so the workflow sets
//             APPIMAGE_EXTRACT_AND_RUN=1 to use extract-and-run mode instead.
//             --verbose is added on Linux so Tauri surfaces linuxdeploy's
//             captured output in the CI log when bundling fails.
const bundleFlag =
  process.platform === "darwin"  ? "--bundles app" :
  process.platform === "win32"   ? "--bundles nsis" :
  npmArch === "arm64"            ? "--bundles deb" :
  /* linux x64 */                  "--bundles appimage,deb";

const verboseFlag = process.platform === "linux" ? "--verbose" : "";

const targetFlag = target ? `--target ${target}` : "";

// Strip empty Apple signing vars so Tauri skips code signing when secrets
// are not configured (GitHub Actions sets missing secrets to empty strings).
const tauriBuildEnv = { ...process.env };
for (const key of ["APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_SIGNING_IDENTITY", "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"]) {
  if (!tauriBuildEnv[key]) delete tauriBuildEnv[key];
}

// Skip beforeBuildCommand — we already ran Next.js in step 5, so Tauri must
// not run it again.
// Write config to a file to avoid shell-quoting issues on Windows (PowerShell
// strips double quotes from inside single-quoted strings).
const overrideCfgPath = path.join(ROOT, ".tauri-build-override.json");
writeFileSync(overrideCfgPath, JSON.stringify({ build: { beforeBuildCommand: "" } }));
try {
  const tauriBuildCmd = `npx tauri build ${targetFlag} ${bundleFlag} ${verboseFlag} --config .tauri-build-override.json`.replace(/\s+/g, " ").trim();
  const tauriBuildLabel = `tauri build ${targetFlag} ${bundleFlag}`.trim();
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      run(tauriBuildCmd, tauriBuildLabel, tauriBuildEnv);
      break;
    } catch (err) {
      // execSync with stdio:"inherit" doesn't capture output into the error
      // object, so we can't inspect stderr. On macOS, any failure here (after
      // a successful compile+sign) is almost certainly a notarization timeout.
      const isRetryable = process.platform === "darwin" && attempt < MAX_ATTEMPTS;
      if (isRetryable) {
        const delaySec = attempt * 30;
        console.log(`\n⚠ Notarization timed out (attempt ${attempt}/${MAX_ATTEMPTS}). Retrying in ${delaySec}s…`);
        await new Promise(r => setTimeout(r, delaySec * 1000));
      } else {
        throw err;
      }
    }
  }
} finally {
  unlinkSync(overrideCfgPath);
}

// 12. macOS: fix flattened server/ directory inside .app bundle
if (process.platform === "darwin") {
  run("node scripts/fix-app-bundle.mjs", "Fixing .app bundle server/ structure");
}

// 13. macOS: regenerate DMG background and create the drag-and-drop DMG installer
if (process.platform === "darwin") {
  run("npm run tauri:dmg", "Creating DMG installer");
}

// 14. Windows: create MSIX package for Microsoft Store submission
if (process.platform === "win32") {
  run("node scripts/create-msix.mjs", "Creating MSIX package for Microsoft Store");
}

console.log("\n✓ tauri:build complete.");
