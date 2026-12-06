import { and, eq, inArray } from "drizzle-orm";
import { getLexiconDbsForLanguage } from "@/lib/db";
import { lexiconEntries } from "@/lib/db/lexica-schema";

/** Short glosses for Strong's numbers, preferring BDB for Hebrew and
 *  Abbott-Smith > Dodson > LSJ for Greek. */
export async function fetchGlosses(
  strongNums: string[],
  language: "hebrew" | "greek",
): Promise<Map<string, string>> {
  const glossMap = new Map<string, string>();
  if (strongNums.length === 0) return glossMap;

  const dbs = getLexiconDbsForLanguage(language);
  if (dbs.length === 0) return glossMap;

  // Priority: BDB for Hebrew; AbbottSmith > Dodson for Greek.
  const priority: Record<string, number> =
    language === "hebrew"
      ? { BDB: 0 }
      : { AbbottSmith: 0, Dodson: 1, LSJ: 2 };

  for (const { db, source } of dbs) {
    const lexRows = await db
      .select({
        strongNumber: lexiconEntries.strongNumber,
        shortGloss:   lexiconEntries.shortGloss,
        source:       lexiconEntries.source,
      })
      .from(lexiconEntries)
      .where(and(inArray(lexiconEntries.strongNumber, strongNums), eq(lexiconEntries.language, language)));

    const thisPriority = priority[source] ?? 99;
    for (const row of lexRows) {
      if (!row.strongNumber || !row.shortGloss) continue;
      const existing = glossMap.has(row.strongNumber);
      const existingPriority = existing ? (priority[row.source ?? ""] ?? 99) : Infinity;
      if (!existing || thisPriority < existingPriority) {
        glossMap.set(row.strongNumber, row.shortGloss);
      }
    }
  }
  return glossMap;
}
