/**
 * build-content-packs.ts
 *
 * Builds the downloadable content packs for a `content-vN` GitHub release:
 *
 *   dist/content/
 *     <file>.db.gz                one per pack in lib/content/catalog.ts
 *     content-manifest.json       { release, packs: { id: { version, url, bytes, gzBytes, sha256 } } }
 *     Structura-Content-vN.zip    all of the above, for offline "Install from file"
 *
 * Each database is first copied with SQLite's backup API, checkpointed,
 * switched to DELETE journal mode (so opening it never needs -wal/-shm
 * sidecars) and VACUUMed. The sha256 and byte count are of that cleaned copy,
 * which is exactly what the app writes to disk after gunzipping.
 *
 * `version` is the first 12 hex digits of the sha256, so a pack is only
 * offered as an update when its content actually changed.
 *
 * Usage:  npm run build:content -- --release content-v1 [--data data] [--out dist/content]
 */
import Database from "better-sqlite3";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { pipeline } from "stream/promises";
import JSZip from "jszip";
import { PACKS } from "../lib/content/catalog";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (!v) {
    console.error(`Missing --${name}`);
    process.exit(1);
  }
  return v;
}

const ROOT = path.resolve(__dirname, "..");
const RELEASE = arg("release");
if (!/^content-v\d+$/.test(RELEASE)) {
  console.error(`--release must look like content-v1 (got ${RELEASE})`);
  process.exit(1);
}
const DATA_DIR = path.resolve(ROOT, arg("data", "data"));
const OUT_DIR = path.resolve(ROOT, arg("out", "dist/content"));
const TMP_DIR = path.join(OUT_DIR, ".tmp");

interface ManifestPack { version: string; url: string; bytes: number; gzBytes: number; sha256: string }

async function cleanCopy(src: string, dest: string): Promise<void> {
  fs.rmSync(dest, { force: true });
  const source = new Database(src, { readonly: true, fileMustExist: true });
  try {
    await source.backup(dest);
  } finally {
    source.close();
  }
  const db = new Database(dest);
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.pragma("journal_mode = DELETE");
    db.prepare("VACUUM").run();
  } finally {
    db.close();
  }
}

async function sha256Of(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

async function main() {
  const missing = PACKS.filter((p) => !fs.existsSync(path.join(DATA_DIR, p.file)));
  if (missing.length) {
    console.error(`Missing in ${DATA_DIR}: ${missing.map((p) => p.file).join(", ")}`);
    console.error("Run the import scripts first (see the content-release workflow for the full list).");
    process.exit(1);
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const manifest: { release: string; packs: Record<string, ManifestPack> } = { release: RELEASE, packs: {} };

  for (const pack of PACKS) {
    process.stdout.write(`  ${pack.id.padEnd(12)} ${pack.file.padEnd(16)} `);
    const clean = path.join(TMP_DIR, pack.file);
    await cleanCopy(path.join(DATA_DIR, pack.file), clean);
    const bytes = fs.statSync(clean).size;
    const sha256 = await sha256Of(clean);

    const gzName = `${pack.file}.gz`;
    const gzPath = path.join(OUT_DIR, gzName);
    await pipeline(fs.createReadStream(clean), zlib.createGzip({ level: 9 }), fs.createWriteStream(gzPath));
    const gzBytes = fs.statSync(gzPath).size;

    manifest.packs[pack.id] = { version: sha256.slice(0, 12), url: gzName, bytes, gzBytes, sha256 };
    console.log(`${(bytes / 1e6).toFixed(1).padStart(6)} MB → ${(gzBytes / 1e6).toFixed(1).padStart(5)} MB`);
    fs.rmSync(clean);
  }
  fs.rmSync(TMP_DIR, { recursive: true, force: true });

  const manifestPath = path.join(OUT_DIR, "content-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  // Offline archive: everything inside one top-level folder. The .gz files
  // are already compressed, so store them as-is.
  const n = RELEASE.replace(/^content-v/, "");
  const folder = `Structura-Content-v${n}`;
  const zip = new JSZip();
  zip.file(`${folder}/content-manifest.json`, fs.readFileSync(manifestPath));
  for (const pack of PACKS) {
    const gzName = `${pack.file}.gz`;
    zip.file(`${folder}/${gzName}`, fs.createReadStream(path.join(OUT_DIR, gzName)), { compression: "STORE" });
  }
  const zipPath = path.join(OUT_DIR, `${folder}.zip`);
  await pipeline(
    zip.generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "STORE" }),
    fs.createWriteStream(zipPath),
  );

  const total = (key: "bytes" | "gzBytes") =>
    Object.values(manifest.packs).reduce((s, p) => s + p[key], 0) / 1e6;
  console.log(`\n${RELEASE}: ${PACKS.length} packs, ${total("bytes").toFixed(1)} MB on disk, ${total("gzBytes").toFixed(1)} MB to download`);
  console.log(`Wrote ${path.relative(ROOT, OUT_DIR)}/ (manifest, .gz packs, ${folder}.zip)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
