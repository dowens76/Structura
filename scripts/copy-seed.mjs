/**
 * copy-seed.mjs
 *
 * Copies the seed data into src-tauri/resources/seed/:
 * - the built-in Synoptic View sets (Gospel harmony, Kings/Chronicles,
 *   Psalm 18 / 2 Sam 22), self-seeded on first launch (see the SEED_DIR read
 *   in lib/db/index.ts's _migrateUserDbInner);
 * - books.db, the books-only catalog that keeps the book list working when no
 *   Bible text is installed (scripts/build-books-catalog.ts).
 *
 * The source databases are no longer bundled: they're content packs,
 * published to a content-vN release by scripts/build-content-packs.ts and
 * downloaded by the app on demand.
 *
 * Run automatically as part of: npm run tauri:build
 */
import { mkdirSync, existsSync, copyFileSync, rmSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT          = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SEED_SRC_DIR  = path.join(ROOT, "data", "seed");
const SEED_DEST_DIR = path.join(ROOT, "src-tauri", "resources", "seed");

// Databases copied here by older builds are no longer referenced by
// tauri.conf.json; remove them so they can't be mistaken for bundle content.
rmSync(path.join(ROOT, "src-tauri", "resources", "databases"), { recursive: true, force: true });

const SEED_FILES = [
  "synoptic-gospels.json",
  "synoptic-kings-chronicles.json",
  "synoptic-psalms.json",
  "books.db",
];

if (!existsSync(SEED_SRC_DIR)) {
  console.warn(`WARNING: ${SEED_SRC_DIR} not found — packaged app will ship with zero built-in Synoptic sets.`);
} else {
  mkdirSync(SEED_DEST_DIR, { recursive: true });
  for (const name of SEED_FILES) {
    const src = path.join(SEED_SRC_DIR, name);
    if (!existsSync(src)) {
      console.warn(`  WARNING: ${src} not found — skipping (built-in Synoptic sets from this file won't ship)`);
      continue;
    }
    copyFileSync(src, path.join(SEED_DEST_DIR, name));
    console.log(`  ${name} ... copied`);
  }
  console.log("Seed data copied to src-tauri/resources/seed/");
}
