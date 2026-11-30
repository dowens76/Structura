// Static definitions of the built-in texts ("content packs").
//
// Each pack is a single SQLite file that lives in CONTENT_DIR (see paths.ts).
// This file must stay free of runtime imports from lib/db so that the DB
// layer can import it without creating a cycle.

export type PackKind = "bible" | "translation" | "lexicon";

export interface PackDef {
  /** Stable id, used in state.json, the remote manifest and API calls. */
  id: string;
  name: { en: string; vi: string };
  kind: PackKind;
  /** File name inside CONTENT_DIR. */
  file: string;
  language: "hebrew" | "greek" | "english" | "vietnamese";
  /** The textSource (bible), translation abbreviation, or lexicon source this pack provides. */
  provides: string;
  /** Core texts get an extra warning before removal. */
  core?: boolean;
}

export const PACKS: readonly PackDef[] = [
  { id: "OSHB",        kind: "bible",       file: "oshb.db",         language: "hebrew",     provides: "OSHB",        core: true,
    name: { en: "Hebrew Bible (OSHB)",                 vi: "Kinh Thánh Hê-bơ-rơ (OSHB)" } },
  { id: "SBLGNT",      kind: "bible",       file: "sblgnt.db",       language: "greek",      provides: "SBLGNT",      core: true,
    name: { en: "Greek New Testament (SBLGNT)",        vi: "Tân Ước Hy Lạp (SBLGNT)" } },
  { id: "LXX",         kind: "bible",       file: "lxx.db",          language: "greek",      provides: "STEPBIBLE_LXX",
    name: { en: "Septuagint (LXX Rahlfs 1935)",        vi: "Bản Bảy Mươi (LXX Rahlfs 1935)" } },
  { id: "ULT",         kind: "translation", file: "ult.db",          language: "english",    provides: "ULT",
    name: { en: "unfoldingWord Literal Text (ULT)",    vi: "unfoldingWord Literal Text (ULT)" } },
  { id: "VCB",         kind: "translation", file: "vcb.db",          language: "vietnamese", provides: "VCB",
    name: { en: "Vietnamese Contemporary Bible (VCB)", vi: "Kinh Thánh Hiện Đại (VCB)" } },
  { id: "BDB",         kind: "lexicon",     file: "bdb.db",          language: "hebrew",     provides: "BDB",
    name: { en: "Brown-Driver-Briggs (BDB)",           vi: "Brown-Driver-Briggs (BDB)" } },
  { id: "UBSHebrew",   kind: "lexicon",     file: "ubs-hebrew.db",   language: "hebrew",     provides: "UBSHebrew",
    name: { en: "UBS Hebrew Dictionary",               vi: "Từ điển Hê-bơ-rơ UBS" } },
  { id: "AbbottSmith", kind: "lexicon",     file: "abbott-smith.db", language: "greek",      provides: "AbbottSmith",
    name: { en: "Abbott-Smith Greek Lexicon",          vi: "Từ điển Hy Lạp Abbott-Smith" } },
  { id: "Dodson",      kind: "lexicon",     file: "dodson.db",       language: "greek",      provides: "Dodson",
    name: { en: "Dodson Greek Lexicon",                vi: "Từ điển Hy Lạp Dodson" } },
  { id: "LSJ",         kind: "lexicon",     file: "lsj.db",          language: "greek",      provides: "LSJ",
    name: { en: "Liddell-Scott-Jones (LSJ)",           vi: "Liddell-Scott-Jones (LSJ)" } },
  { id: "UBSGreek",    kind: "lexicon",     file: "ubs-greek.db",    language: "greek",      provides: "UBSGreek",
    name: { en: "UBS Greek Dictionary",                vi: "Từ điển Hy Lạp UBS" } },
];

const BY_ID = new Map(PACKS.map((p) => [p.id, p]));

export function getPack(id: string): PackDef | undefined {
  return BY_ID.get(id);
}

/** Pack id for a bible textSource ("OSHB", "SBLGNT", "LXX"), lexicon source, or translation abbreviation. */
export function packIdFor(provides: string): string | undefined {
  return PACKS.find((p) => p.provides === provides)?.id;
}
