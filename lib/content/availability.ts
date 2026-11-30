import fs from "fs";
import path from "path";
import { packIdFor } from "./catalog";
import { CONTENT_DIR, packPath } from "./paths";

// The legacy combined source.db still stands in for OSHB and SBLGNT
// (see resolveBiblePath in lib/db/index.ts).
const LEGACY_SOURCE_DB = path.join(CONTENT_DIR, "source.db");

/** Whether the pack's data can be read (its file, or the legacy fallback). */
export function isPackAvailable(packId: string): boolean {
  if (fs.existsSync(packPath(packId))) return true;
  return (packId === "OSHB" || packId === "SBLGNT") && fs.existsSync(LEGACY_SOURCE_DB);
}

/**
 * The pack a textSource (URL `[source]` segment) needs, if it isn't
 * available. Null when it's available or the source isn't a built-in pack.
 */
export function missingPackForSource(textSource: string): string | null {
  const id = packIdFor(textSource);
  if (!id) return null;
  return isPackAvailable(id) ? null : id;
}

/** textSource values whose pack is available, in catalog order. */
export function availableTextSources(): string[] {
  return ["OSHB", "SBLGNT", "STEPBIBLE_LXX"].filter((s) => !missingPackForSource(s));
}
