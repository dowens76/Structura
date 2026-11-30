import type { PackOverview } from "@/lib/content/api-types";

/** Translations are read through these packs' chapter pages (OT and NT). */
const SOURCE_PACKS = ["OSHB", "SBLGNT"];

/**
 * Translations that would be present (per `willHave`) with neither the
 * Hebrew OT nor the Greek NT, and so no books to open. Either source is
 * enough: a translation shows only the books its installed source covers.
 */
export function translationsWithoutSource(
  packs: PackOverview[],
  willHave: (p: PackOverview) => boolean,
): PackOverview[] {
  if (packs.some((p) => SOURCE_PACKS.includes(p.id) && willHave(p))) return [];
  return packs.filter((p) => p.kind === "translation" && willHave(p));
}
