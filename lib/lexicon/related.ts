import { sql, isNotNull, eq, and } from "drizzle-orm";
import { getLexiconDb, getOshbDb, getSblgntDb, getLxxDb, oshbLookups, sblgntLookups } from "@/lib/db";
import { lexiconEntries } from "@/lib/db/lexica-schema";
import { words } from "@/lib/db/source-schema";
import hebrewLemmas from "@/lib/data/hebrew-lemmas.json";
import { fetchGlosses } from "./glosses";

/**
 * Lemmas sharing a root, from the "related words" links in the head of each
 * UBS dictionary entry (`lex-base-form-head` → `data-lemma`).
 *
 * Hebrew: a word links to its root entry (a consonantal lemma such as שׁלם)
 * and the root links to its derivatives, so we follow links one step, then
 * through root entries only. Hopping through other entries would pull in
 * the second element of compound names (יְהוֹשֻׁעַ → יהוה, אֲבִישׁוּעַ → אָב).
 * Greek: words link to each other directly, so we follow two steps.
 */

export interface RelatedLemma {
  /** What a lemma tag stores: a Strong's number for Hebrew, the text's lemma for Greek. */
  id: string;
  strongNumber: string;
  /** Citation form as the interlinear shows it. */
  label: string;
  gloss: string | null;
  /** Occurrences in the Hebrew Bible (Hebrew) or NT + LXX (Greek). */
  count: number;
  language: "hebrew" | "greek";
  /** A proper name (person, place) rather than ordinary vocabulary. */
  isName: boolean;
}

type Lang = "hebrew" | "greek";

interface LinkIndex {
  links: Map<string, string[]>;   // strong → related lemma texts
  lemmaOf: Map<string, string>;   // strong → UBS lemma
  byLemma: Map<string, string[]>; // exact lemma → strongs
  byNorm: Map<string, string[]>;  // normalized lemma → strongs
  names: Set<string>;             // strongs whose entry is a proper name
}

interface CorpusIndex {
  count: Map<string, number>;     // strong → occurrences
  greekLemma: Map<string, string>; // strong → lemma as stored in the text (Greek)
  strongOfLemma: Map<string, string>; // normalized text lemma → strong (Greek)
}

/** Strip vowels, accents and breathings; lower-case; fold final sigma. */
function norm(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f\u0591-\u05C7]/g, "").toLowerCase().replace(/\u03C2/g, "\u03C3");
}

// A root entry is written without vowel points (shin/sin dots and dagesh may remain).
const isConsonantalRoot = (lemma: string) => /[\u05D0-\u05EA]/.test(lemma) && !/[\u05B0-\u05BB\u05C7]/.test(lemma);

const linkCache = new Map<Lang, { db: unknown; index: LinkIndex }>();
const corpusCache = new Map<Lang, CorpusIndex>();

async function getLinkIndex(lang: Lang): Promise<LinkIndex | null> {
  const db = getLexiconDb(lang === "hebrew" ? "UBSHebrew" : "UBSGreek");
  if (!db) return null;
  const cached = linkCache.get(lang);
  if (cached && cached.db === db) return cached.index;

  // The related-words header sits at the top of the entry; don't pull whole definitions.
  const rows = await db
    .select({ strong: lexiconEntries.strongNumber, lemma: lexiconEntries.lemma, head: sql<string>`substr(${lexiconEntries.definition}, 1, 6000)` })
    .from(lexiconEntries);

  const index: LinkIndex = { links: new Map(), lemmaOf: new Map(), byLemma: new Map(), byNorm: new Map(), names: new Set() };
  const push = (m: Map<string, string[]>, k: string, v: string) => { const a = m.get(k); if (a) { if (!a.includes(v)) a.push(v); } else m.set(k, [v]); };
  for (const r of rows) {
    if (!r.strong || !r.lemma) continue;
    index.lemmaOf.set(r.strong, r.lemma);
    push(index.byLemma, r.lemma, r.strong);
    push(index.byNorm, norm(r.lemma), r.strong);
    const head = r.head?.match(/class="lex-base-form-head">([\s\S]*?)<\/p>/);
    if (!head) continue;
    // The header opens with the part of speech: "name", "noun-name, m.", "verb"…
    if (/^\s*(noun-)?name\b/.test(head[1])) index.names.add(r.strong);
    const ls = [...head[1].matchAll(/data-lemma="([^"]+)"/g)].map((m) => m[1]);
    if (ls.length) index.links.set(r.strong, [...new Set(ls)]);
  }
  linkCache.set(lang, { db, index });
  return index;
}

async function getCorpusIndex(lang: Lang): Promise<CorpusIndex> {
  const cached = corpusCache.get(lang);
  if (cached) return cached;
  const idx: CorpusIndex = { count: new Map(), greekLemma: new Map(), strongOfLemma: new Map() };
  const add = (s: string | null, n: number) => { if (s) idx.count.set(s, (idx.count.get(s) ?? 0) + n); };

  if (lang === "hebrew") {
    const srcId = oshbLookups.textSourceByValue["OSHB"];
    if (srcId != null) {
      const rows = await getOshbDb()
        .select({ s: words.strongNumber, n: sql<number>`count(*)` })
        .from(words).where(and(eq(words.textSourceId, srcId), isNotNull(words.strongNumber)))
        .groupBy(words.strongNumber);
      for (const r of rows) add(r.s, r.n);
    }
  } else {
    // SBLGNT lemmas first (accented), so they win as the stored id; LXX fills in OT-only words.
    const srcId = sblgntLookups.textSourceByValue["SBLGNT"];
    const sources: Array<Promise<Array<{ s: string | null; l: string | null; n: number }>>> = [];
    if (srcId != null) {
      sources.push(getSblgntDb()
        .select({ s: words.strongNumber, l: words.lemma, n: sql<number>`count(*)` })
        .from(words).where(and(eq(words.textSourceId, srcId), isNotNull(words.strongNumber)))
        .groupBy(words.strongNumber, words.lemma));
    }
    const lxx = getLxxDb();
    if (lxx) {
      sources.push(lxx
        .select({ s: words.strongNumber, l: words.lemma, n: sql<number>`count(*)` })
        .from(words).where(isNotNull(words.strongNumber))
        .groupBy(words.strongNumber, words.lemma));
    }
    for (const rows of await Promise.all(sources)) {
      for (const r of rows) {
        add(r.s, r.n);
        if (r.s && r.l) {
          if (!idx.greekLemma.has(r.s)) idx.greekLemma.set(r.s, r.l);
          const k = norm(r.l);
          if (!idx.strongOfLemma.has(k)) idx.strongOfLemma.set(k, r.s);
        }
      }
    }
  }
  // Don't pin an empty index: the texts may be installed later.
  if (idx.count.size > 0) corpusCache.set(lang, idx);
  return idx;
}

function langOf(id: string): Lang | null {
  if (/^H\d+[a-z]?$/.test(id) || /[א-ת]/.test(id)) return "hebrew";
  if (/^G\d+[a-z]?$/.test(id) || /[Ͱ-Ͽἀ-῿]/.test(id)) return "greek";
  return null;
}

/**
 * Lemmas sharing a root with any of `ids` (lemma-tag ids: Hebrew Strong's
 * numbers or Greek lemmas), excluding `ids` themselves and anything that
 * never occurs in the texts. Vocabulary before names, closest relatives
 * first, then by frequency.
 */
export async function getRelatedLemmas(ids: string[], limit = 24): Promise<RelatedLemma[]> {
  const lang = ids.map(langOf).find((l): l is Lang => l != null);
  if (!lang) return [];
  const [links, corpus] = await Promise.all([getLinkIndex(lang), getCorpusIndex(lang)]);
  if (!links) return [];

  const resolve = (lemma: string) => links.byLemma.get(lemma) ?? links.byNorm.get(norm(lemma)) ?? [];

  // Seeds: the Strong's numbers behind the tag's lemmas.
  const seeds = new Set<string>();
  for (const id of ids) {
    if (/^[HG]\d+[a-z]?$/.test(id)) { seeds.add(id); continue; }
    const fromText = lang === "greek" ? corpus.strongOfLemma.get(norm(id)) : undefined;
    if (fromText) seeds.add(fromText);
    else for (const s of resolve(id)) seeds.add(s);
  }

  const rank = new Map<string, number>(); // strong → hop distance (1 or 2)
  const note = (strongs: string[], hop: number) => {
    for (const s of strongs) if (!seeds.has(s) && (rank.get(s) ?? 9) > hop) rank.set(s, hop);
  };

  for (const seed of seeds) {
    const first = links.links.get(seed) ?? [];
    const firstStrongs = first.flatMap(resolve);
    note(firstStrongs, 1);
    // Second step: Hebrew only through root entries (incl. the seed if it is
    // itself a root); Greek through every directly related word.
    const via = lang === "hebrew"
      ? [seed, ...firstStrongs].filter((s) => isConsonantalRoot(links.lemmaOf.get(s) ?? ""))
      : firstStrongs;
    for (const v of via) note((links.links.get(v) ?? []).flatMap(resolve), 2);
  }

  const candidates = [...rank.keys()].filter((s) => (corpus.count.get(s) ?? 0) > 0);
  // Ordinary vocabulary before proper names, then nearest relatives, then frequency.
  const isName = (s: string) => (links.names.has(s) ? 1 : 0);
  candidates.sort((a, b) => (isName(a) - isName(b)) || (rank.get(a)! - rank.get(b)!) || (corpus.count.get(b)! - corpus.count.get(a)!));
  const picked = candidates.slice(0, limit);
  const glosses = await fetchGlosses(picked, lang);

  const seenIds = new Set(ids);
  const out: RelatedLemma[] = [];
  for (const s of picked) {
    const id = lang === "hebrew" ? s : (corpus.greekLemma.get(s) ?? links.lemmaOf.get(s)!);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const label = lang === "hebrew"
      ? ((hebrewLemmas as Record<string, string>)[s] ?? links.lemmaOf.get(s)!)
      : (/[̀-ͯ]/.test(id.normalize("NFD")) ? id : links.lemmaOf.get(s)!);
    out.push({ id, strongNumber: s, label, gloss: glosses.get(s) ?? null, count: corpus.count.get(s) ?? 0, language: lang, isName: links.names.has(s) });
  }
  return out;
}
