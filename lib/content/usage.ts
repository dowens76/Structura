// What a user stands to lose sight of by removing a pack: annotation counts
// per text, and translation-only workspaces (which read their translations
// through the OSHB / SBLGNT pages, so need those packs installed).

import { getUserSqlite } from "@/lib/db";

/** Pack id → the user-db text_source values whose annotations belong to it. */
const PACK_TEXT_SOURCES: Record<string, string[]> = {
  OSHB: ["OSHB"],
  SBLGNT: ["SBLGNT"],
  LXX: ["STEPBIBLE_LXX"],
};

/** Packs a translation-only workspace can't do without. */
export const TRANSLATION_ONLY_REQUIRED_PACKS = ["OSHB", "SBLGNT"] as const;

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Annotation rows per pack, across all workspaces. Counts every user table
 * with a text_source-style column, found from the schema so that tables
 * added later are included automatically.
 */
export function annotationCountsByPack(): Record<string, number> {
  const sqlite = getUserSqlite();
  const bySource = new Map<string, number>();
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];

  for (const { name } of tables) {
    const cols = (sqlite.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as { name: string }[])
      .map((c) => c.name)
      .filter((c) => c === "text_source" || c.endsWith("_text_source"));
    for (const col of cols) {
      const rows = sqlite
        .prepare(`SELECT ${quoteIdent(col)} AS ts, COUNT(*) AS n FROM ${quoteIdent(name)} GROUP BY ${quoteIdent(col)}`)
        .all() as { ts: string | null; n: number }[];
      for (const r of rows) if (r.ts) bySource.set(r.ts, (bySource.get(r.ts) ?? 0) + r.n);
    }
  }

  const out: Record<string, number> = {};
  for (const [packId, sources] of Object.entries(PACK_TEXT_SOURCES)) {
    out[packId] = sources.reduce((sum, s) => sum + (bySource.get(s) ?? 0), 0);
  }
  return out;
}

/** Names of translation-only workspaces. */
export function translationOnlyWorkspaces(): string[] {
  try {
    return (getUserSqlite()
      .prepare("SELECT name FROM workspaces WHERE translation_only = 1 ORDER BY id")
      .all() as { name: string }[]).map((r) => r.name);
  } catch {
    return [];
  }
}
