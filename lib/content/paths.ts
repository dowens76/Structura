import path from "path";
import { getPack } from "./catalog";

// Where content packs live.
//
// - Packaged app: STRUCTURA_CONTENT_DIR, set by src-tauri to
//   <app_local_data_dir>/content.
// - `tauri dev` / older builds: STRUCTURA_RESOURCES_DIR (the project's data/,
//   or the bundled databases folder of a build from before content packs).
// - `npm run dev`: data/.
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
