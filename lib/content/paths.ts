import path from "path";
import { getPack } from "./catalog";

// Where content packs live.
//
// - Packaged app (once packaging is switched over): STRUCTURA_CONTENT_DIR,
//   set by src-tauri to <app_local_data_dir>/content.
// - Until then, the packaged app still sets only STRUCTURA_RESOURCES_DIR
//   (the bundled databases folder), so fall back to that and behaviour is
//   unchanged.
// - Dev: data/, as before.
export const CONTENT_DIR =
  process.env.STRUCTURA_CONTENT_DIR
  ?? process.env.STRUCTURA_RESOURCES_DIR
  ?? path.join(process.cwd(), "data");

/**
 * True when packs live in a dedicated, writable content folder. Install and
 * remove are refused otherwise, so the bundled (signed, read-only) databases
 * and the dev data/ folder are never modified by accident.
 */
export const HAS_DEDICATED_CONTENT_DIR = !!process.env.STRUCTURA_CONTENT_DIR;

export const STATE_PATH = path.join(CONTENT_DIR, "state.json");
export const MANIFEST_CACHE_PATH = path.join(CONTENT_DIR, "manifest-cache.json");

export function packPath(id: string): string {
  const pack = getPack(id);
  if (!pack) throw new Error(`Unknown content pack: ${id}`);
  return path.join(CONTENT_DIR, pack.file);
}
