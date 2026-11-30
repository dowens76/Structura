// Pure helpers for the export verse-range picker. Server- and client-safe
// (the React context lives in components/export/exportVerseRange.ts).

export interface ExportVerseRef {
  chapter: number;
  verse: number;
}

/** Sortable numeric key for a (chapter, verse) pair. */
export function verseKey(chapter: number, verse: number): number {
  return chapter * 10000 + verse;
}

/** Unique (chapter, verse) pairs in reading order. */
export function collectVerseRefs(words: { chapter: number; verse: number }[]): ExportVerseRef[] {
  const seen = new Set<number>();
  const refs: ExportVerseRef[] = [];
  for (const w of words) {
    const k = verseKey(w.chapter, w.verse);
    if (seen.has(k)) continue;
    seen.add(k);
    refs.push({ chapter: w.chapter, verse: w.verse });
  }
  return refs.sort((a, b) => verseKey(a.chapter, a.verse) - verseKey(b.chapter, b.verse));
}
