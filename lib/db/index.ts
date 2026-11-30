import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as sourceSchema from "./source-schema";
import * as userSchema from "./user-schema";
import * as lexicaSchema from "./lexica-schema";
import path from "path";
import fs from "fs";
import { CONTENT_DIR } from "../content/paths";
import { ContentNotInstalledError } from "../content/errors";

// ── Retry-on-lock DB open ────────────────────────────────────────────────────
//
// Windows enforces mandatory file locking, so a file that was just written
// (e.g. user.db copied from its template on first run) can briefly still be
// held by antivirus/indexer scanning when better-sqlite3 tries to open it,
// producing EBUSY/EPERM. macOS/Linux don't hit this because their locking is
// advisory. A handful of short retries lets that window pass instead of
// crashing every route that imports this module.
function openDbWithRetry(
  dbPath: string,
  options: Database.Options,
  attempts = 5,
  delayMs = 150,
): Database.Database {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return new Database(dbPath, options);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
      }
    }
  }
  throw lastErr;
}

// ── Retry-on-lock DB write ───────────────────────────────────────────────────
//
// openDbWithRetry() above only covers the initial `new Database(...)` open.
// A connection that's already open and cached (e.g. userDb, reused for the
// life of the process) gets no such protection on later writes — but the
// same class of transient Windows-only lock (antivirus real-time scanning,
// OneDrive syncing the WAL/SHM sidecar files, etc.) can just as easily hit a
// write mid-session. better-sqlite3's own `busy_timeout` pragma only handles
// contention between SQLite connections in the same process; it does nothing
// for an OS-level lock (EBUSY/EPERM) held by an external process. Wrap
// individual write calls in this so they ride out a brief external lock
// instead of throwing straight through to the caller.
function isTransientDbLockError(e: unknown): boolean {
  const code = (e as { code?: string } | null | undefined)?.code;
  const message = e instanceof Error ? e.message : String(e);
  return (
    code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" ||
    code === "EBUSY" || code === "EPERM" || code === "SQLITE_IOERR" ||
    /database is locked|disk i\/o error/i.test(message)
  );
}

export async function withWriteRetry<T>(fn: () => T | Promise<T>, attempts = 5, delayMs = 150): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (!isTransientDbLockError(e) || i === attempts - 1) throw e;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

// withWriteRetry() above has to be applied by hand at every call site, and in
// practice that's proven easy to forget — three separate features (line
// annotations, word arrows, speech sections) shipped without it and each hit
// this exact class of Windows-only lock failure. Patching retry in at the
// statement level instead means every current AND future query through this
// connection is covered automatically, with no per-call-site opt-in needed.
// better-sqlite3's `run`/`get`/`all`/`iterate` are synchronous, so the retry
// loop here has to block synchronously too (same Atomics.wait trick as
// openDbWithRetry) rather than `await`ing a delay.
function withStatementRetry(sqlite: Database.Database): Database.Database {
  const origPrepare = sqlite.prepare.bind(sqlite);
  const RETRYABLE_METHODS = ["run", "get", "all", "iterate"] as const;
  sqlite.prepare = ((sql: string) => {
    const stmt = origPrepare(sql);
    for (const method of RETRYABLE_METHODS) {
      const orig = (stmt[method] as (...args: unknown[]) => unknown).bind(stmt);
      (stmt as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
        let lastErr: unknown;
        for (let i = 0; i < 5; i++) {
          try {
            return orig(...args);
          } catch (e) {
            lastErr = e;
            if (!isTransientDbLockError(e) || i === 4) throw e;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
          }
        }
        throw lastErr;
      };
    }
    return stmt;
  }) as typeof sqlite.prepare;
  return sqlite;
}

// Strip Greek accents/breathings/iota-subscript and normalize final sigma +
// case, so a lemma typed with (or without) diacritics matches regardless of
// which source's convention is stored — SBLGNT/most lexica cite lemmas fully
// accented, while the LXX import and LSJ store unaccented lowercase forms.
export function normalizeGreekLemma(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // combining accents, breathings, iota-subscript
    .normalize("NFC")
    .replace(/ς/g, "σ")
    .toLowerCase();
}

function registerGreekNormalizeFn(sqlite: Database.Database): void {
  sqlite.function("greek_normalize", (s: unknown) =>
    typeof s === "string" ? normalizeGreekLemma(s) : s
  );
}

const RESOURCES_DIR = process.env.STRUCTURA_RESOURCES_DIR
  ?? path.join(process.cwd(), "data");
const USER_DATA_DIR = process.env.STRUCTURA_USER_DATA_DIR
  ?? path.join(process.cwd(), "data");
// Bundled at resources/seed in the packaged app, which sets it explicitly
// (see tauri.conf.json + src-tauri/src/lib.rs's spawn_server).
const SEED_DIR = process.env.STRUCTURA_SEED_DIR
  ?? path.join(RESOURCES_DIR, "seed");

// Texts and lexica are content packs (lib/content/): they live in CONTENT_DIR
// (the app's local data folder in the packaged app, data/ in dev). Any of
// them may be absent.
const SOURCE_DB_PATH  = path.join(CONTENT_DIR, "source.db");  // legacy — superseded by oshb.db/sblgnt.db
const OSHB_DB_PATH    = path.join(CONTENT_DIR, "oshb.db");
const SBLGNT_DB_PATH  = path.join(CONTENT_DIR, "sblgnt.db");
const LEXICA_DB_PATH  = path.join(CONTENT_DIR, "lexica.db");  // legacy fallback only
const LXX_DB_PATH     = path.join(CONTENT_DIR, "lxx.db");
const ULT_DB_PATH     = path.join(CONTENT_DIR, "ult.db");
const VCB_DB_PATH     = path.join(CONTENT_DIR, "vcb.db");
const USER_DB_PATH    = path.join(USER_DATA_DIR,  "user.db");
// Books-only catalog bundled with the app: last fallback for getSourceDb().
const BOOKS_CATALOG_PATH = path.join(SEED_DIR, "books.db");

// Per-lexicon DB paths (one file per lexicon source).
const LEXICON_DB_PATHS: Record<string, string> = {
  BDB:          path.join(CONTENT_DIR, "bdb.db"),
  Dodson:       path.join(CONTENT_DIR, "dodson.db"),
  AbbottSmith:  path.join(CONTENT_DIR, "abbott-smith.db"),
  LSJ:          path.join(CONTENT_DIR, "lsj.db"),
  UBSHebrew:    path.join(CONTENT_DIR, "ubs-hebrew.db"),
  UBSGreek:     path.join(CONTENT_DIR, "ubs-greek.db"),
};

export const HEBREW_LEXICON_SOURCES = ["BDB", "UBSHebrew"] as const;
export const GREEK_LEXICON_SOURCES  = ["AbbottSmith", "Dodson", "LSJ", "UBSGreek"] as const;

// ── Lookup maps ───────────────────────────────────────────────────────────────

export type LookupById    = Record<number, string>;
export type LookupByValue = Record<string, number>;

export interface LookupMaps {
  textSourceById:   LookupById;
  textSourceByValue: LookupByValue;
  languageById:     LookupById;
  partOfSpeechById: LookupById;
  personById:       LookupById;
  genderById:       LookupById;
  wordNumberById:   LookupById;
  tenseById:        LookupById;
  voiceById:        LookupById;
  moodById:         LookupById;
  stemById:         LookupById;
  stateById:        LookupById;
  verbCaseById:     LookupById;
  textSourceIdForFilter: (val: string) => number | null;
}

const EMPTY_LOOKUP_MAPS: LookupMaps = {
  textSourceById:    {},
  textSourceByValue: {},
  languageById:      {},
  partOfSpeechById:  {},
  personById:        {},
  genderById:        {},
  wordNumberById:    {},
  tenseById:         {},
  voiceById:         {},
  moodById:          {},
  stemById:          {},
  stateById:         {},
  verbCaseById:      {},
  textSourceIdForFilter: () => null,
};

function loadLookupMaps(dbPath: string): LookupMaps {
  if (!fs.existsSync(dbPath)) return EMPTY_LOOKUP_MAPS;
  let sqlite: Database.Database;
  try {
    sqlite = openDbWithRetry(dbPath, { readonly: true });
  } catch (e) {
    console.error(`[db] Failed to open ${dbPath}:`, e);
    return EMPTY_LOOKUP_MAPS;
  }
  try {
    function loadTable(table: string): { byId: LookupById; byValue: LookupByValue } {
      const rows = sqlite.prepare(`SELECT id, value FROM ${table}`).all() as { id: number; value: string }[];
      const byId: LookupById = {};
      const byValue: LookupByValue = {};
      for (const r of rows) { byId[r.id] = r.value; byValue[r.value] = r.id; }
      return { byId, byValue };
    }
    const ts  = loadTable("text_sources");
    const lng = loadTable("languages");
    const pos = loadTable("parts_of_speech");
    const per = loadTable("persons");
    const gen = loadTable("genders");
    const wn  = loadTable("word_numbers");
    const ten = loadTable("tenses");
    const voi = loadTable("voices");
    const mo  = loadTable("moods");
    const st  = loadTable("stems");
    const sta = loadTable("states");
    const vc  = loadTable("verb_cases");
    return {
      textSourceById:    ts.byId,
      textSourceByValue: ts.byValue,
      languageById:      lng.byId,
      partOfSpeechById:  pos.byId,
      personById:        per.byId,
      genderById:        gen.byId,
      wordNumberById:    wn.byId,
      tenseById:         ten.byId,
      voiceById:         voi.byId,
      moodById:          mo.byId,
      stemById:          st.byId,
      stateById:         sta.byId,
      verbCaseById:      vc.byId,
      textSourceIdForFilter: (val: string) => ts.byValue[val] ?? null,
    };
  } catch {
    return EMPTY_LOOKUP_MAPS;
  } finally {
    sqlite.close();
  }
}

// ── DB singletons ─────────────────────────────────────────────────────────────

export { USER_DB_PATH };

// Next.js dev mode re-evaluates this module (and re-runs the eager
// `export const x = getX()` calls below) whenever any file that transitively
// imports it changes — which in practice is nearly every file in the app.
// Plain module-level `let` singletons get reset on each re-evaluation, so
// every save-triggered reload silently opened a brand new better-sqlite3
// connection to the same on-disk file without ever closing the previous
// one. Multiple concurrent WAL-mode connections to one file from the same
// process can checkpoint/truncate the WAL out from under each other,
// silently dropping recently-committed writes (e.g. word-dataset groupings)
// the next time the dev server restarts. Caching on `globalThis` survives
// module re-evaluation, so the same connection is reused across reloads.
interface DbCache {
  sourceDb?:    ReturnType<typeof drizzle<typeof sourceSchema>>;
  sourceSqlite?: Database.Database;
  oshbDb?:      ReturnType<typeof drizzle<typeof sourceSchema>>;
  oshbSqlite?:  Database.Database;
  sblgntDb?:    ReturnType<typeof drizzle<typeof sourceSchema>>;
  sblgntSqlite?: Database.Database;
  lexicaDb?:    ReturnType<typeof drizzle<typeof lexicaSchema>> | null;
  lexicaSqlite?: Database.Database;
  lexiconDbCache?: Map<string, ReturnType<typeof drizzle<typeof lexicaSchema>> | null>;
  lexiconSqliteCache?: Map<string, Database.Database>;
  lookups?:     { oshb: LookupMaps; sblgnt: LookupMaps; lxx: LookupMaps };
  lxxDb?:       ReturnType<typeof drizzle<typeof sourceSchema>> | null;
  lxxSqlite?:   Database.Database | null;
  userDb?:      ReturnType<typeof drizzle<typeof userSchema>>;
  userSqlite?:  Database.Database;
  ultSqlite?:   Database.Database | null;
  vcbSqlite?:   Database.Database | null;
}
const globalForDb = globalThis as typeof globalThis & { __structuraDbCache?: DbCache };
const dbCache: DbCache = globalForDb.__structuraDbCache ?? (globalForDb.__structuraDbCache = {});

// Per-lexicon DB cache: keyed by source name.
const _lexiconDbCache = dbCache.lexiconDbCache ?? (dbCache.lexiconDbCache = new Map());
const _lexiconSqliteCache = dbCache.lexiconSqliteCache ?? (dbCache.lexiconSqliteCache = new Map());

/** The pack's own file, else the legacy combined source.db, else null. */
function resolveBiblePath(primary: string): string | null {
  if (fs.existsSync(primary)) return primary;
  if (fs.existsSync(SOURCE_DB_PATH)) return SOURCE_DB_PATH;
  return null;
}

/**
 * Returns the per-source DB for OSHB (Hebrew OT). Falls back to legacy
 * source.db if oshb.db is absent; throws ContentNotInstalledError if neither is.
 */
export function getOshbDb(): ReturnType<typeof drizzle<typeof sourceSchema>> {
  if (!dbCache.oshbDb) {
    const dbPath = resolveBiblePath(OSHB_DB_PATH);
    if (!dbPath) throw new ContentNotInstalledError("OSHB");
    const sqlite = openDbWithRetry(dbPath, { readonly: true });
    sqlite.pragma("foreign_keys = ON");
    dbCache.oshbSqlite = sqlite;
    dbCache.oshbDb = drizzle(sqlite, { schema: sourceSchema });
  }
  return dbCache.oshbDb;
}

/**
 * Returns the per-source DB for SBLGNT (Greek NT). Falls back to legacy
 * source.db if sblgnt.db is absent; throws ContentNotInstalledError if neither is.
 */
export function getSblgntDb(): ReturnType<typeof drizzle<typeof sourceSchema>> {
  if (!dbCache.sblgntDb) {
    const dbPath = resolveBiblePath(SBLGNT_DB_PATH);
    if (!dbPath) throw new ContentNotInstalledError("SBLGNT");
    const sqlite = openDbWithRetry(dbPath, { readonly: true });
    sqlite.pragma("foreign_keys = ON");
    registerGreekNormalizeFn(sqlite);
    dbCache.sblgntSqlite = sqlite;
    dbCache.sblgntDb = drizzle(sqlite, { schema: sourceSchema });
  }
  return dbCache.sblgntDb;
}

/** Route to the correct per-source DB and its lookup maps based on textSource. */
export function getDbAndLookups(textSource: string): { db: ReturnType<typeof drizzle<typeof sourceSchema>>; lookups: LookupMaps } {
  if (textSource === "SBLGNT") return { db: getSblgntDb(), lookups: sblgntLookups };
  return { db: getOshbDb(), lookups: oshbLookups };
}

/**
 * The book catalog (`books` table). Every bible pack (oshb.db, sblgnt.db,
 * lxx.db) carries an identical copy, so this opens whichever is installed,
 * which keeps the book list working when OSHB has been removed. With no
 * bible pack at all it falls back to the books-only seed/books.db shipped
 * with the app (scripts/build-books-catalog.ts). Use it only for `books`:
 * for words use getOshbDb() / getDbAndLookups(textSource).
 */
export function getSourceDb() {
  if (!dbCache.sourceDb) {
    const dbPath = [OSHB_DB_PATH, SBLGNT_DB_PATH, LXX_DB_PATH, SOURCE_DB_PATH, BOOKS_CATALOG_PATH]
      .find((p) => fs.existsSync(p));
    if (!dbPath) throw new ContentNotInstalledError("OSHB");
    const sqlite = openDbWithRetry(dbPath, { readonly: true });
    sqlite.pragma("foreign_keys = ON");
    dbCache.sourceSqlite = sqlite;
    dbCache.sourceDb = drizzle(sqlite, { schema: sourceSchema });
  }
  return dbCache.sourceDb;
}

export function getLexicaDb() {
  if (!dbCache.lexicaDb) {
    if (!fs.existsSync(LEXICA_DB_PATH)) return null;
    const sqlite = openDbWithRetry(LEXICA_DB_PATH, { readonly: true });
    dbCache.lexicaSqlite = sqlite;
    dbCache.lexicaDb = drizzle(sqlite, { schema: lexicaSchema });
  }
  return dbCache.lexicaDb;
}

/**
 * Return the Drizzle DB instance for a single named lexicon source,
 * e.g. "BDB", "AbbottSmith", "LSJ".
 * Returns null if the per-lexicon DB file does not exist.
 */
export function getLexiconDb(
  source: string,
): ReturnType<typeof drizzle<typeof lexicaSchema>> | null {
  if (_lexiconDbCache.has(source)) return _lexiconDbCache.get(source)!;
  const dbPath = LEXICON_DB_PATHS[source];
  if (!dbPath || !fs.existsSync(dbPath)) {
    _lexiconDbCache.set(source, null);
    return null;
  }
  const sqlite = openDbWithRetry(dbPath, { readonly: true });
  const db = drizzle(sqlite, { schema: lexicaSchema });
  _lexiconSqliteCache.set(source, sqlite);
  _lexiconDbCache.set(source, db);
  return db;
}

/**
 * Resolve a lexicon DB for a given source name.
 * 1. Try the per-lexicon DB file (e.g. bdb.db, lsj.db).
 * 2. Fall back to the legacy combined lexica.db if the per-lexicon file is absent.
 * Returns null only when neither file exists.
 */
export function getLexiconDbForSource(
  source: string | null | undefined,
): ReturnType<typeof drizzle<typeof lexicaSchema>> | null {
  if (source) {
    const per = getLexiconDb(source);
    if (per) return per;
  }
  return getLexicaDb();
}

/**
 * Return all available lexicon DBs for the given language.
 * Prefers per-lexicon DB files; falls back to the legacy combined lexica.db
 * only when no per-lexicon files exist at all.
 */
export function getLexiconDbsForLanguage(
  language: "hebrew" | "greek",
): Array<{ db: ReturnType<typeof drizzle<typeof lexicaSchema>>; source: string }> {
  const sources: readonly string[] =
    language === "hebrew" ? HEBREW_LEXICON_SOURCES : GREEK_LEXICON_SOURCES;

  const perDbs = sources.flatMap((s) => {
    const db = getLexiconDb(s);
    return db ? [{ db, source: s }] : [];
  });
  if (perDbs.length > 0) return perDbs;

  // Fall back to the legacy combined DB (no per-lexicon files present).
  const legacy = getLexicaDb();
  return legacy ? [{ db: legacy, source: "legacy" }] : [];
}

export function getLxxDb(): ReturnType<typeof drizzle<typeof sourceSchema>> | null {
  if (dbCache.lxxDb) return dbCache.lxxDb;
  if (!fs.existsSync(LXX_DB_PATH)) return null;
  const sqlite = openDbWithRetry(LXX_DB_PATH, { readonly: true });
  sqlite.pragma("foreign_keys = ON");
  registerGreekNormalizeFn(sqlite);
  dbCache.lxxSqlite = sqlite;
  dbCache.lxxDb = drizzle(sqlite, { schema: sourceSchema });
  return dbCache.lxxDb;
}

/** Raw better-sqlite3 connection to lxx.db (initialises getLxxDb if needed). */
export function getLxxSqlite(): Database.Database | null {
  if (dbCache.lxxSqlite) return dbCache.lxxSqlite;
  getLxxDb(); // ensures dbCache.lxxSqlite is populated
  return dbCache.lxxSqlite ?? null;
}

function migrateUserDb(sqlite: Database.Database): void {
  // Run the entire migration under an exclusive lock so concurrent Next.js
  // build workers (or worker threads) don't race each other.  The caller
  // already sets busy_timeout = 5000 ms, so the second worker will simply
  // wait for the first to finish and then find everything already done.
  sqlite.exec("BEGIN EXCLUSIVE");
  try {
    _migrateUserDbInner(sqlite);
    sqlite.exec("COMMIT");
  } catch (e) {
    try { sqlite.exec("ROLLBACK"); } catch { /* ignore */ }
    throw e;
  }
}

function _migrateUserDbInner(sqlite: Database.Database): void {
  const sceneBreakCols = (sqlite.prepare("PRAGMA table_info(scene_breaks)").all() as { name: string }[]).map(r => r.name);
  if (!sceneBreakCols.includes("thematic"))
    try { sqlite.exec("ALTER TABLE scene_breaks ADD COLUMN thematic INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
  if (!sceneBreakCols.includes("thematic_letter"))
    try { sqlite.exec("ALTER TABLE scene_breaks ADD COLUMN thematic_letter TEXT"); } catch { /* already exists */ }
  if (!sceneBreakCols.includes("transitional"))
    try { sqlite.exec("ALTER TABLE scene_breaks ADD COLUMN transitional INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }

  const lineAnnotCols = (sqlite.prepare("PRAGMA table_info(line_annotations)").all() as { name: string }[]).map(r => r.name);
  if (!lineAnnotCols.includes("transitional"))
    try { sqlite.exec("ALTER TABLE line_annotations ADD COLUMN transitional INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
  if (!lineAnnotCols.includes("comm_function"))
    try { sqlite.exec("ALTER TABLE line_annotations ADD COLUMN comm_function TEXT"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS intertextual_links (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id         INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      source_book          TEXT    NOT NULL,
      source_chapter       INTEGER NOT NULL,
      source_verse         INTEGER NOT NULL,
      source_end_verse     INTEGER,
      source_text_source   TEXT    NOT NULL,
      source_start_word_id TEXT,
      source_end_word_id   TEXT,
      target_book          TEXT    NOT NULL,
      target_chapter       INTEGER NOT NULL,
      target_verse         INTEGER NOT NULL,
      target_end_verse     INTEGER,
      target_text_source   TEXT    NOT NULL,
      target_start_word_id TEXT,
      target_end_word_id   TEXT,
      link_type            TEXT    NOT NULL,
      strength             INTEGER NOT NULL DEFAULT 3,
      notes                TEXT,
      direction            TEXT    NOT NULL DEFAULT 'source_to_target',
      tags                 TEXT    NOT NULL DEFAULT '[]',
      created_at           TEXT
    );
    CREATE INDEX IF NOT EXISTS il_workspace_idx ON intertextual_links(workspace_id);
    CREATE INDEX IF NOT EXISTS il_source_idx    ON intertextual_links(source_book, source_chapter);
    CREATE INDEX IF NOT EXISTS il_target_idx    ON intertextual_links(target_book, target_chapter);
  `);

  const ilCols = (sqlite.prepare("PRAGMA table_info(intertextual_links)").all() as { name: string }[]).map(r => r.name);
  if (!ilCols.includes("tags"))
    try { sqlite.exec("ALTER TABLE intertextual_links ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'"); } catch { /* already exists */ }

  const charCols = (sqlite.prepare("PRAGMA table_info(characters)").all() as { name: string }[]).map(r => r.name);
  if (!charCols.includes("sort_order"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN sort_order INTEGER DEFAULT 0"); } catch { /* already exists */ }
  if (!charCols.includes("corpus_grouping_id"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN corpus_grouping_id INTEGER"); } catch { /* already exists */ }
  if (!charCols.includes("corpus_type"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN corpus_type TEXT NOT NULL DEFAULT 'book'"); } catch { /* already exists */ }
  if (!charCols.includes("corpus_chapter"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN corpus_chapter INTEGER"); } catch { /* already exists */ }
  if (!charCols.includes("corpus_passage_id"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN corpus_passage_id INTEGER"); } catch { /* already exists */ }
  if (!charCols.includes("lemmas"))
    try { sqlite.exec("ALTER TABLE characters ADD COLUMN lemmas TEXT"); } catch { /* already exists */ }

  const tagCols = (sqlite.prepare("PRAGMA table_info(word_tags)").all() as { name: string }[]).map(r => r.name);
  if (!tagCols.includes("sort_order"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN sort_order INTEGER DEFAULT 0"); } catch { /* already exists */ }
  if (!tagCols.includes("corpus_grouping_id"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN corpus_grouping_id INTEGER"); } catch { /* already exists */ }
  if (!tagCols.includes("lemmas"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN lemmas TEXT"); } catch { /* already exists */ }
  if (!tagCols.includes("highlighted"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN highlighted INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
  if (!tagCols.includes("corpus_type")) {
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN corpus_type TEXT NOT NULL DEFAULT 'book'"); } catch { /* already exists */ }
    // Backfill: any tag that already had a grouping set was implicitly "grouping"-scoped.
    try { sqlite.exec("UPDATE word_tags SET corpus_type = 'grouping' WHERE corpus_grouping_id IS NOT NULL"); } catch { /* already exists */ }
  }
  if (!tagCols.includes("corpus_chapter"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN corpus_chapter INTEGER"); } catch { /* already exists */ }
  if (!tagCols.includes("corpus_passage_id"))
    try { sqlite.exec("ALTER TABLE word_tags ADD COLUMN corpus_passage_id INTEGER"); } catch { /* already exists */ }

  const rstCols = (sqlite.prepare("PRAGMA table_info(rst_relations)").all() as { name: string }[]).map(r => r.name);
  if (!rstCols.includes("intersect_point"))
    try { sqlite.exec("ALTER TABLE rst_relations ADD COLUMN intersect_point TEXT NOT NULL DEFAULT 'mid'"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS line_groups (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      version_id   INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      group_id     TEXT    NOT NULL,
      member_id    TEXT    NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL,
      created_at   TEXT    DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS lg_book_ch_src_idx ON line_groups(book, chapter, text_source);
    CREATE INDEX IF NOT EXISTS lg_group_idx ON line_groups(group_id);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS passages (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      book         TEXT    NOT NULL,
      text_source  TEXT    NOT NULL,
      label        TEXT    NOT NULL DEFAULT '',
      start_chapter INTEGER NOT NULL,
      start_verse   INTEGER NOT NULL,
      end_book      TEXT,
      end_chapter   INTEGER NOT NULL,
      end_verse     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS passages_book_src_idx ON passages(book, text_source);
  `);

  const passageCols = (sqlite.prepare("PRAGMA table_info(passages)").all() as { name: string }[]).map(r => r.name);
  if (!passageCols.includes("end_book"))
    try { sqlite.exec("ALTER TABLE passages ADD COLUMN end_book TEXT"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS synoptic_sets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      title        TEXT    NOT NULL,
      corpus       TEXT    NOT NULL DEFAULT 'custom',
      source       TEXT    NOT NULL DEFAULT 'custom',
      slug         TEXT,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS ss_ws_idx ON synoptic_sets(workspace_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ss_ws_slug_idx ON synoptic_sets(workspace_id, slug);

    CREATE TABLE IF NOT EXISTS synoptic_category_types (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      key          TEXT    NOT NULL,
      label        TEXT    NOT NULL,
      color        TEXT    NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sct_ws_key_idx ON synoptic_category_types(workspace_id, key);

    CREATE TABLE IF NOT EXISTS synoptic_word_marks (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id  INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      category_key  TEXT    NOT NULL,
      color         TEXT    NOT NULL,
      start_word_id TEXT    NOT NULL,
      end_word_id   TEXT    NOT NULL,
      text_source   TEXT    NOT NULL,
      book          TEXT    NOT NULL,
      chapter       INTEGER NOT NULL,
      created_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS swm_book_ch_src_idx ON synoptic_word_marks(book, chapter, text_source);
  `);

  if (!passageCols.includes("synoptic_set_id"))
    try { sqlite.exec("ALTER TABLE passages ADD COLUMN synoptic_set_id INTEGER REFERENCES synoptic_sets(id) ON DELETE CASCADE"); } catch { /* already exists */ }
  if (!passageCols.includes("column_index"))
    try { sqlite.exec("ALTER TABLE passages ADD COLUMN column_index INTEGER"); } catch { /* already exists */ }
  if (!passageCols.includes("column_label"))
    try { sqlite.exec("ALTER TABLE passages ADD COLUMN column_label TEXT"); } catch { /* already exists */ }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS passages_synoptic_set_idx ON passages(synoptic_set_id)"); } catch { /* already exists */ }

  // Seed the 3 default synoptic-comparison categories for every workspace that
  // doesn't have any yet (new workspaces get this via the /api/workspaces POST
  // handler instead — this only backfills workspaces that already existed
  // before this feature shipped).
  const DEFAULT_SYNOPTIC_CATEGORIES = [
    { key: "shared-all",     label: "Shared Across All",        color: "#16a34a", sortOrder: 0 },
    { key: "shared-some",    label: "Shared By Some",           color: "#d97706", sortOrder: 1 },
    { key: "unique-column",  label: "Unique to This Column",    color: "#dc2626", sortOrder: 2 },
  ] as const;
  const workspaceIds = (sqlite.prepare("SELECT id FROM workspaces").all() as { id: number }[]).map(r => r.id);
  const insertCategory = sqlite.prepare(
    "INSERT OR IGNORE INTO synoptic_category_types (workspace_id, key, label, color, sort_order) VALUES (?, ?, ?, ?, ?)"
  );
  for (const workspaceId of workspaceIds) {
    const hasAny = sqlite.prepare("SELECT id FROM synoptic_category_types WHERE workspace_id = ? LIMIT 1").get(workspaceId);
    if (hasAny) continue;
    for (const c of DEFAULT_SYNOPTIC_CATEGORIES) {
      insertCategory.run(workspaceId, c.key, c.label, c.color, c.sortOrder);
    }
  }

  // Seed the built-in Gospel-harmony / parallel-passage sets (John the
  // Baptist, Cleansing of the Temple, etc.) for every workspace that doesn't
  // already have them. Idempotent by (workspace_id, slug) — a set already
  // present is never touched again, so a user's own edits to a seeded set's
  // scope always survive a later launch. This used to only happen via a
  // one-off `npm run import:synoptic` script run against the dev database,
  // which meant a fresh install (including the packaged Tauri app's
  // per-user database, created empty from a template on first launch) never
  // got the built-in sets. Running it here, on every startup, fixes that for
  // both dev and packaged installs. SEED_DIR resolves to data/seed in dev
  // and to the bundled resources/seed in the packaged app (see
  // scripts/copy-databases.mjs, tauri.conf.json's resources map, and
  // src-tauri/src/lib.rs's spawn_server, which sets STRUCTURA_SEED_DIR).
  interface SynopticSeedColumn {
    book: string;
    textSource: string;
    columnLabel: string;
    startChapter: number;
    startVerse: number;
    endChapter: number;
    endVerse: number;
    endBook?: string | null;
  }
  interface SynopticSeedSet {
    slug: string;
    title: string;
    corpus: string;
    columns: SynopticSeedColumn[];
  }
  const SYNOPTIC_SEED_FILES = [
    "synoptic-gospels.json",
    "synoptic-kings-chronicles.json",
    "synoptic-psalms.json",
  ];
  const synopticSeedSets: SynopticSeedSet[] = [];
  for (const file of SYNOPTIC_SEED_FILES) {
    try {
      const raw = fs.readFileSync(path.join(SEED_DIR, file), "utf-8");
      synopticSeedSets.push(...(JSON.parse(raw) as SynopticSeedSet[]));
    } catch {
      // Seed file not bundled/present — app still works fine with zero built-in sets.
    }
  }
  if (synopticSeedSets.length > 0) {
    const findExistingSet = sqlite.prepare(
      "SELECT id FROM synoptic_sets WHERE workspace_id = ? AND slug = ?"
    );
    const insertSet = sqlite.prepare(
      `INSERT INTO synoptic_sets (workspace_id, title, corpus, source, slug, sort_order, created_at)
       VALUES (?, ?, ?, 'seed', ?, ?, ?)`
    );
    const insertColumn = sqlite.prepare(
      `INSERT INTO passages
         (workspace_id, book, text_source, label, start_chapter, start_verse, end_book, end_chapter, end_verse,
          synoptic_set_id, column_index, column_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const nowIso = new Date().toISOString();
    for (const workspaceId of workspaceIds) {
      synopticSeedSets.forEach((set, sortOrder) => {
        if (findExistingSet.get(workspaceId, set.slug)) return;
        const result = insertSet.run(workspaceId, set.title, set.corpus, set.slug, sortOrder, nowIso);
        const setId = result.lastInsertRowid as number;
        set.columns.forEach((col, columnIndex) => {
          insertColumn.run(
            workspaceId, col.book, col.textSource, col.columnLabel,
            col.startChapter, col.startVerse,
            col.endBook && col.endBook !== col.book ? col.endBook : null,
            col.endChapter, col.endVerse,
            setId, columnIndex, col.columnLabel
          );
        });
      });
    }
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS auto_backup_settings (
      id               INTEGER PRIMARY KEY,
      enabled          INTEGER NOT NULL DEFAULT 0,
      folder_path      TEXT,
      interval_type    TEXT    NOT NULL DEFAULT 'daily',
      interval_hours   INTEGER NOT NULL DEFAULT 24,
      retention_type   TEXT    NOT NULL DEFAULT 'smart',
      retention_count  INTEGER NOT NULL DEFAULT 10,
      last_backup_at   TEXT,
      last_error       TEXT,
      updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    INSERT OR IGNORE INTO auto_backup_settings (id) VALUES (1);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS paragraph_headings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL,
      verse        INTEGER NOT NULL,
      heading      TEXT    NOT NULL,
      created_at   TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ph_ws_bkchv_idx ON paragraph_headings(workspace_id, book, chapter, verse);
    CREATE INDEX IF NOT EXISTS ph_book_ch_idx ON paragraph_headings(book, chapter);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS constituent_labels (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      label        TEXT    NOT NULL,
      group_id     TEXT,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS conlbl_ws_word_idx ON constituent_labels(workspace_id, word_id);
    CREATE INDEX IF NOT EXISTS conlbl_book_ch_src_idx ON constituent_labels(book, chapter, text_source);
  `);

  const conlblCols = (sqlite.prepare("PRAGMA table_info(constituent_labels)").all() as { name: string }[]).map(r => r.name);
  if (!conlblCols.includes("group_id")) {
    try { sqlite.exec("ALTER TABLE constituent_labels ADD COLUMN group_id TEXT"); } catch { /* already exists */ }
  }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS conlbl_ws_group_idx ON constituent_labels(workspace_id, group_id)"); } catch { /* already exists */ }

  const waCols = (sqlite.prepare("PRAGMA table_info(word_arrows)").all() as { name: string }[]).map(r => r.name);
  if (!waCols.includes("color"))       try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN color TEXT"); } catch { /* already exists */ }
  if (!waCols.includes("midpoint_dx"))  try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN midpoint_dx REAL");  } catch { /* already exists */ }
  if (!waCols.includes("midpoint_dy"))  try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN midpoint_dy REAL");  } catch { /* already exists */ }
  if (!waCols.includes("midpoint2_dx")) try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN midpoint2_dx REAL"); } catch { /* already exists */ }
  if (!waCols.includes("midpoint2_dy")) try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN midpoint2_dy REAL"); } catch { /* already exists */ }
  if (!waCols.includes("similarity_group_id")) try { sqlite.exec("ALTER TABLE word_arrows ADD COLUMN similarity_group_id INTEGER"); } catch { /* already exists */ }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS wa_similarity_group_idx ON word_arrows(similarity_group_id)"); } catch { /* already exists */ }

  const wfmtCols = (sqlite.prepare("PRAGMA table_info(word_formatting)").all() as { name: string }[]).map(r => r.name);
  if (!wfmtCols.includes("is_small_caps"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN is_small_caps INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
  if (!wfmtCols.includes("text_color"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN text_color TEXT"); } catch { /* already exists */ }
  if (!wfmtCols.includes("letter_colors"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN letter_colors TEXT"); } catch { /* already exists */ }
  if (!wfmtCols.includes("is_underline"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN is_underline INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
  if (!wfmtCols.includes("letter_bold"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN letter_bold TEXT"); } catch { /* already exists */ }
  if (!wfmtCols.includes("letter_italic"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN letter_italic TEXT"); } catch { /* already exists */ }
  if (!wfmtCols.includes("letter_underline"))
    try { sqlite.exec("ALTER TABLE word_formatting ADD COLUMN letter_underline TEXT"); } catch { /* already exists */ }

  // Poetry Notation tool tables — added after some installed apps' user.db
  // was already created from an older template, so a packaged app that
  // never re-copies the template (first-run-only) needs these backfilled
  // here or every chapter load throws "no such table: poetry_notations".
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS poetry_notations (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id          INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      version_id            INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      principle             TEXT    NOT NULL,
      subtype               TEXT,
      direction             TEXT,
      start_word_id         TEXT    NOT NULL,
      end_word_id           TEXT,
      start_grapheme_index  INTEGER,
      end_grapheme_index    INTEGER,
      similarity_group_id   INTEGER,
      resolved_start_word_id TEXT,
      resolved_end_word_id   TEXT,
      note                  TEXT,
      text_source           TEXT    NOT NULL,
      book                  TEXT    NOT NULL,
      chapter               INTEGER NOT NULL,
      created_at            TEXT    DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS pn_book_ch_src_idx ON poetry_notations(book, chapter, text_source);

    CREATE TABLE IF NOT EXISTS poetry_line_bracket_exclusions (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id          INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      version_id            INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      word_id               TEXT    NOT NULL,
      text_source           TEXT    NOT NULL,
      book                  TEXT    NOT NULL,
      chapter               INTEGER NOT NULL,
      created_at            TEXT    DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS plbe_ws_ver_word_idx ON poetry_line_bracket_exclusions(workspace_id, version_id, word_id);
    CREATE INDEX IF NOT EXISTS plbe_book_ch_src_idx ON poetry_line_bracket_exclusions(book, chapter, text_source);
  `);

  const pnCols = (sqlite.prepare("PRAGMA table_info(poetry_notations)").all() as { name: string }[]).map(r => r.name);
  if (!pnCols.includes("similarity_group_id")) try { sqlite.exec("ALTER TABLE poetry_notations ADD COLUMN similarity_group_id INTEGER"); } catch { /* already exists */ }
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS pn_similarity_group_idx ON poetry_notations(similarity_group_id)"); } catch { /* already exists */ }
  // Requiredness ("arrow" subtype)'s resolved word/phrase — see user-schema.ts's doc comment.
  if (!pnCols.includes("resolved_start_word_id")) try { sqlite.exec("ALTER TABLE poetry_notations ADD COLUMN resolved_start_word_id TEXT"); } catch { /* already exists */ }
  if (!pnCols.includes("resolved_end_word_id"))   try { sqlite.exec("ALTER TABLE poetry_notations ADD COLUMN resolved_end_word_id TEXT"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS book_groupings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      name         TEXT    NOT NULL,
      books        TEXT    NOT NULL DEFAULT '[]',
      features     TEXT    NOT NULL DEFAULT '[]',
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS bg_ws_idx ON book_groupings(workspace_id);
  `);

  const workspaceCols = (sqlite.prepare("PRAGMA table_info(workspaces)").all() as { name: string }[]).map(r => r.name);
  if (!workspaceCols.includes("translation_only"))
    try { sqlite.exec("ALTER TABLE workspaces ADD COLUMN translation_only INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS translation_footnotes (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id   INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      translation_id INTEGER NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
      osis_ref       TEXT    NOT NULL,
      type           TEXT    NOT NULL,
      content        TEXT    NOT NULL,
      word_index     INTEGER NOT NULL DEFAULT 0,
      book           TEXT    NOT NULL,
      chapter        INTEGER NOT NULL,
      verse          INTEGER NOT NULL,
      created_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS tf_trans_book_ch_idx ON translation_footnotes(translation_id, book, chapter);
    CREATE INDEX IF NOT EXISTS tf_osis_ref_idx ON translation_footnotes(osis_ref);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS translation_headings (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      translation_id INTEGER NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
      osis_ref       TEXT    NOT NULL,
      book           TEXT    NOT NULL,
      chapter        INTEGER NOT NULL,
      verse          INTEGER NOT NULL,
      level          INTEGER NOT NULL DEFAULT 1,
      heading        TEXT    NOT NULL,
      created_at     TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS th_trans_ref_level_idx ON translation_headings(translation_id, osis_ref, level);
    CREATE INDEX IF NOT EXISTS th_trans_book_ch_idx ON translation_headings(translation_id, book, chapter);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS translation_versions (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id   INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      translation_id INTEGER NOT NULL REFERENCES translations(id) ON DELETE CASCADE,
      osis_ref       TEXT    NOT NULL,
      text           TEXT    NOT NULL,
      label          TEXT,
      created_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS tv_ver_trans_osis_idx ON translation_versions(translation_id, osis_ref);
    CREATE INDEX IF NOT EXISTS tv_ver_ws_trans_idx ON translation_versions(workspace_id, translation_id);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS text_critical_marks (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      mark_type    TEXT    NOT NULL,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL,
      created_at   TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS tcm_ws_word_idx ON text_critical_marks(workspace_id, word_id);
    CREATE INDEX IF NOT EXISTS tcm_book_ch_idx ON text_critical_marks(book, chapter);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS bookmarks (
      id           TEXT    PRIMARY KEY,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      label        TEXT    NOT NULL DEFAULT '',
      href         TEXT    NOT NULL,
      translations TEXT    NOT NULL DEFAULT '[]',
      created_at   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS bookmarks_workspace_idx ON bookmarks(workspace_id);

    CREATE TABLE IF NOT EXISTS notes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      key          TEXT    NOT NULL,
      note_type    TEXT    NOT NULL,
      content      TEXT    NOT NULL DEFAULT '{}',
      book         TEXT,
      chapter      INTEGER,
      updated_at   TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS notes_ws_key_idx ON notes(workspace_id, key);
    CREATE INDEX IF NOT EXISTS notes_book_ch_idx ON notes(book, chapter);

    CREATE TABLE IF NOT EXISTS word_formatting (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      is_bold      INTEGER NOT NULL DEFAULT 0,
      is_italic    INTEGER NOT NULL DEFAULT 0,
      is_small_caps INTEGER NOT NULL DEFAULT 0,
      text_color   TEXT,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wfmt_ws_word_idx ON word_formatting(workspace_id, word_id);
    CREATE INDEX IF NOT EXISTS wfmt_book_ch_idx ON word_formatting(book, chapter);

    CREATE TABLE IF NOT EXISTS word_datasets (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      name         TEXT    NOT NULL,
      direction    TEXT    NOT NULL DEFAULT 'ltr',
      created_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS wds_ws_idx ON word_datasets(workspace_id);

    CREATE TABLE IF NOT EXISTS word_dataset_entries (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id  INTEGER NOT NULL REFERENCES word_datasets(id) ON DELETE CASCADE,
      word_id     TEXT    NOT NULL,
      value       TEXT    NOT NULL,
      group_id    TEXT,
      text_source TEXT    NOT NULL,
      book        TEXT    NOT NULL,
      chapter     INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wde_ds_word_idx ON word_dataset_entries(dataset_id, word_id);
    CREATE INDEX IF NOT EXISTS wde_ds_book_ch_idx ON word_dataset_entries(dataset_id, book, chapter, text_source);

    CREATE TABLE IF NOT EXISTS word_dataset_label_colors (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id  INTEGER NOT NULL REFERENCES word_datasets(id) ON DELETE CASCADE,
      value       TEXT    NOT NULL,
      color       TEXT    NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wdlc_ds_value_idx ON word_dataset_label_colors(dataset_id, value);

    CREATE TABLE IF NOT EXISTS transliteration_formats (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      format       TEXT    NOT NULL,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS trf_ws_word_idx ON transliteration_formats(workspace_id, word_id);
    CREATE INDEX IF NOT EXISTS trf_book_ch_src_idx ON transliteration_formats(book, chapter, text_source);

    CREATE TABLE IF NOT EXISTS comm_function_custom_types (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      key          TEXT    NOT NULL,
      category     TEXT    NOT NULL,
      label        TEXT    NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cfct_ws_key_idx ON comm_function_custom_types(workspace_id, key);

    CREATE TABLE IF NOT EXISTS word_tag_columns (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      tag_name     TEXT    NOT NULL,
      name         TEXT    NOT NULL,
      type         TEXT    NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wtc_ws_tagname_name_idx ON word_tag_columns(workspace_id, tag_name, name);
    CREATE INDEX IF NOT EXISTS wtc_ws_tagname_idx ON word_tag_columns(workspace_id, tag_name);

    CREATE TABLE IF NOT EXISTS word_tag_column_options (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      column_id  INTEGER NOT NULL REFERENCES word_tag_columns(id) ON DELETE CASCADE,
      value      TEXT    NOT NULL,
      color      TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS wtco_col_value_idx ON word_tag_column_options(column_id, value);

    CREATE TABLE IF NOT EXISTS word_tag_column_values (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      column_id  INTEGER NOT NULL REFERENCES word_tag_columns(id) ON DELETE CASCADE,
      word_id    TEXT    NOT NULL,
      option_id  INTEGER REFERENCES word_tag_column_options(id) ON DELETE CASCADE,
      text_value TEXT,
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS wtcv_col_word_idx ON word_tag_column_values(column_id, word_id);
    CREATE UNIQUE INDEX IF NOT EXISTS wtcv_col_word_option_idx ON word_tag_column_values(column_id, word_id, option_id);
  `);

  const wdsCols = (sqlite.prepare("PRAGMA table_info(word_datasets)").all() as { name: string }[]).map(r => r.name);
  if (!wdsCols.includes("direction")) {
    try { sqlite.exec("ALTER TABLE word_datasets ADD COLUMN direction TEXT NOT NULL DEFAULT 'ltr'"); } catch { /* already exists */ }
  }

  const wdeCols = (sqlite.prepare("PRAGMA table_info(word_dataset_entries)").all() as { name: string }[]).map(r => r.name);
  if (!wdeCols.includes("group_id")) {
    try { sqlite.exec("ALTER TABLE word_dataset_entries ADD COLUMN group_id TEXT"); } catch { /* already exists */ }
  }
  // Runs unconditionally (own try/catch, same as conlbl_ws_group_idx below) —
  // must never sit in the same unguarded exec() block as the CREATE TABLE
  // above: on a pre-existing table from before group_id existed, CREATE TABLE
  // IF NOT EXISTS is a no-op and an inline index on group_id there would
  // throw "no such column: group_id" before the ALTER above ever runs.
  try { sqlite.exec("CREATE INDEX IF NOT EXISTS wde_ds_group_idx ON word_dataset_entries(dataset_id, group_id)"); } catch { /* already exists */ }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS syllable_stress_overrides (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      version_id   INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      stresses     INTEGER NOT NULL,
      syllables    INTEGER NOT NULL,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS sso_ws_word_idx ON syllable_stress_overrides(workspace_id, version_id, word_id);
    CREATE INDEX IF NOT EXISTS sso_book_ch_idx ON syllable_stress_overrides(book, chapter);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS horizontal_lines (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL DEFAULT 1 REFERENCES workspaces(id) ON DELETE CASCADE,
      version_id   INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
      word_id      TEXT    NOT NULL,
      text_source  TEXT    NOT NULL,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL,
      created_at   TEXT    DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS hl_ws_word_idx ON horizontal_lines(workspace_id, version_id, word_id);
    CREATE INDEX IF NOT EXISTS hl_book_ch_source_idx ON horizontal_lines(book, chapter, text_source);
  `);

  const translationsCols = (sqlite.prepare("PRAGMA table_info(translations)").all() as { name: string }[]).map(r => r.name);
  if (!translationsCols.includes("uses_kjv_versification")) {
    try { sqlite.exec("ALTER TABLE translations ADD COLUMN uses_kjv_versification INTEGER NOT NULL DEFAULT 0"); } catch { /* already exists */ }
    // Backfill: ULT/VCB already don't count Psalm superscriptions as verse 1
    // (see getUltVerses/getVcbVerses), so mark any pre-existing rows for them
    // the same way the seed inserts below mark newly-created ones.
    try { sqlite.exec("UPDATE translations SET uses_kjv_versification = 1 WHERE abbreviation IN ('ULT', 'VCB')"); } catch { /* best effort */ }
  }
  if (!translationsCols.includes("versification_scheme")) {
    try { sqlite.exec("ALTER TABLE translations ADD COLUMN versification_scheme TEXT NOT NULL DEFAULT 'mt'"); } catch { /* already exists */ }
    // Superseded by the versification_scheme column (see Manage Translations —
    // 'kjv'/'mt'/'lxx'/'vietnamese', lib/versification/schemes.ts), which
    // replaces this simple boolean. Backfill from it: VCB gets its own
    // 'vietnamese' label, a pre-existing built-in LXX row gets 'lxx' (both
    // behave identically to 'mt' — no offset — but read better in the Manage
    // Translations UI), every other translation previously flagged true gets
    // 'kjv'; everything else keeps the column's 'mt' default.
    try {
      sqlite.exec("UPDATE translations SET versification_scheme = 'vietnamese' WHERE abbreviation = 'VCB' AND uses_kjv_versification = 1");
      sqlite.exec("UPDATE translations SET versification_scheme = 'lxx' WHERE abbreviation = 'LXX'");
      sqlite.exec("UPDATE translations SET versification_scheme = 'kjv' WHERE abbreviation NOT IN ('VCB', 'LXX') AND uses_kjv_versification = 1");
    } catch { /* best effort */ }
  }

  dedupeTranslationVerses(sqlite);

  seedBuiltinTranslationRows(sqlite);

  // Must stay last: it rewrites unique indexes that earlier steps above
  // (re)create in their pre-versions shape via CREATE ... IF NOT EXISTS.
  migrateToVersions(sqlite);
}

/**
 * Removes duplicate translation_verses rows (same translation_id + osis_ref).
 * They came from two write bugs, both fixed (Nov 2026):
 *  - USFM/paste re-imports deleted the old rows by `book_id`, a snapshot of a
 *    source-db id that drifts across rebuilds, so a re-import after drift
 *    deleted nothing and inserted a second copy of every verse.
 *  - Workspace import copied a shared translation's verses into the target
 *    workspace as new rows of the same translation.
 * Readers already pick the highest id per verse (getTranslationVerses); this
 * just clears the dead rows. Exact-text duplicates are deleted outright. An
 * older row whose book_id differs from the newest row's is a superseded
 * import: it is copied into translation_verses_superseded (in case an edit
 * landed on it) and then deleted. Same-book_id rows with different text
 * (one USFM file repeating a \v number) are left alone. Idempotent and cheap.
 */
function dedupeTranslationVerses(sqlite: Database.Database): void {
  try {
    sqlite.exec(`
      DELETE FROM translation_verses WHERE id IN (
        SELECT a.id FROM translation_verses a
        JOIN translation_verses b
          ON b.translation_id = a.translation_id AND b.osis_ref = a.osis_ref
         AND b.id > a.id AND b.text = a.text
      );
    `);

    const staleSelect = `
      WITH newest AS (
        SELECT translation_id, osis_ref, MAX(id) AS max_id
        FROM translation_verses GROUP BY translation_id, osis_ref HAVING COUNT(*) > 1
      )
      SELECT a.id AS id, n.max_id AS superseded_by
      FROM newest n
      JOIN translation_verses b ON b.id = n.max_id
      JOIN translation_verses a
        ON a.translation_id = n.translation_id AND a.osis_ref = n.osis_ref
       AND a.id <> n.max_id AND a.book_id <> b.book_id
    `;
    const stale = sqlite.prepare(staleSelect).all() as { id: number; superseded_by: number }[];
    if (stale.length === 0) return;

    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS translation_verses_superseded (
        id INTEGER PRIMARY KEY,
        workspace_id INTEGER, translation_id INTEGER, osis_ref TEXT,
        book_id INTEGER, chapter INTEGER, verse INTEGER, text TEXT,
        superseded_by INTEGER,
        superseded_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    const archive = sqlite.prepare(`
      INSERT OR IGNORE INTO translation_verses_superseded
        (id, workspace_id, translation_id, osis_ref, book_id, chapter, verse, text, superseded_by)
      SELECT id, workspace_id, translation_id, osis_ref, book_id, chapter, verse, text, ?
      FROM translation_verses WHERE id = ?
    `);
    const del = sqlite.prepare("DELETE FROM translation_verses WHERE id = ?");
    for (const { id, superseded_by } of stale) {
      archive.run(superseded_by, id);
      del.run(id);
    }
  } catch (e) {
    console.error("[migrate] translation_verses dedupe failed:", e);
  }
}

/**
 * The 11 chapter-scoped markup tables that carry a version_id (see
 * VERSIONABLE_FEATURES / lib/versions/registry.ts).
 */
const VERSIONED_MARKUP_TABLES = [
  "paragraph_breaks",
  "character_refs",
  "speech_sections",
  "word_tag_refs",
  "line_indents",
  "scene_breaks",
  "rst_relations",
  "word_arrows",
  "line_annotations",
  "word_formatting",
  "text_critical_marks",
] as const;

/**
 * Unique indexes on versioned tables that must include version_id — otherwise
 * the same word can't carry markup in two versions of a chapter. Pre-versions
 * DBs have these keyed on (workspace_id, word_id[, level]) instead.
 */
const VERSIONED_UNIQUE_INDEXES: { name: string; table: string; cols: string[] }[] = [
  { name: "pb_ws_word_idx",       table: "paragraph_breaks",    cols: ["workspace_id", "version_id", "word_id"] },
  { name: "cr_ws_word_idx",       table: "character_refs",      cols: ["workspace_id", "version_id", "word_id"] },
  { name: "wtr_ws_word_idx",      table: "word_tag_refs",       cols: ["workspace_id", "version_id", "word_id"] },
  { name: "li_ws_word_idx",       table: "line_indents",        cols: ["workspace_id", "version_id", "word_id"] },
  { name: "sb_ws_word_level_idx", table: "scene_breaks",        cols: ["workspace_id", "version_id", "word_id", "level"] },
  { name: "wfmt_ws_word_idx",     table: "word_formatting",     cols: ["workspace_id", "version_id", "word_id"] },
  { name: "tcm_ws_word_idx",      table: "text_critical_marks", cols: ["workspace_id", "version_id", "word_id"] },
];

/**
 * Brings a pre-versions user.db (anything created before Aug 2026) up to the
 * versions schema. This used to live only in the hand-run
 * scripts/migrate-add-versions.ts (+ migrate-add-version-content-revision.ts,
 * migrate-add-translations-sort-order.ts), so a packaged install upgraded from
 * an older build crashed opening any chapter with
 * "no such table: active_version_selections".
 *
 * Unlike the script, this adds version_id with ALTER TABLE rather than
 * rebuilding each table, so it can't drop columns added to these tables by
 * other migrations. The column is therefore nullable at the SQL level (SQLite
 * can't ADD a NOT NULL REFERENCES column); every app write supplies it, and
 * all existing rows are backfilled here. Idempotent.
 */
function migrateToVersions(sqlite: Database.Database): void {
  const colsOf = (table: string) =>
    (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS versions (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id     INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      book             TEXT    NOT NULL,
      chapter          INTEGER NOT NULL,
      name             TEXT    NOT NULL,
      sort_order       INTEGER NOT NULL DEFAULT 0,
      group_key        TEXT,
      content_revision INTEGER NOT NULL DEFAULT 0,
      created_at       TEXT    DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS ver_ws_book_ch_idx ON versions(workspace_id, book, chapter);
    CREATE INDEX IF NOT EXISTS ver_group_idx ON versions(group_key);

    CREATE TABLE IF NOT EXISTS active_version_selections (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      book         TEXT    NOT NULL,
      chapter      INTEGER NOT NULL,
      version_id   INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS avs_ws_book_ch_idx ON active_version_selections(workspace_id, book, chapter);
  `);
  if (!colsOf("versions").includes("content_revision"))
    sqlite.exec("ALTER TABLE versions ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0");

  if (!colsOf("translations").includes("sort_order"))
    sqlite.exec("ALTER TABLE translations ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");

  // Add version_id where missing, then backfill every pre-existing row to its
  // locus's first version, seeding a "Version 1" for loci that have none.
  const added: string[] = [];
  for (const table of VERSIONED_MARKUP_TABLES) {
    const cols = colsOf(table);
    if (cols.length === 0 || cols.includes("version_id")) continue;
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN version_id INTEGER REFERENCES versions(id) ON DELETE CASCADE`);
    added.push(table);
  }
  if (added.length > 0) {
    const loci = added
      .map((t) => `SELECT workspace_id, book, chapter FROM ${t} WHERE version_id IS NULL`)
      .join(" UNION ");
    sqlite.exec(`
      INSERT INTO versions (workspace_id, book, chapter, name, sort_order)
      SELECT l.workspace_id, l.book, l.chapter, 'Version 1', 0
      FROM (${loci}) l
      WHERE NOT EXISTS (
        SELECT 1 FROM versions v
        WHERE v.workspace_id = l.workspace_id AND v.book = l.book AND v.chapter = l.chapter
      )
    `);
    for (const t of added) {
      sqlite.exec(`
        UPDATE ${t} SET version_id = (
          SELECT v.id FROM versions v
          WHERE v.workspace_id = ${t}.workspace_id AND v.book = ${t}.book AND v.chapter = ${t}.chapter
          ORDER BY v.sort_order, v.id LIMIT 1
        )
        WHERE version_id IS NULL
      `);
    }
  }

  for (const { name, table, cols } of VERSIONED_UNIQUE_INDEXES) {
    if (colsOf(table).length === 0) continue;
    const current = (sqlite.prepare(`PRAGMA index_info(${name})`).all() as { name: string }[]).map((c) => c.name);
    if (current.join(",") === cols.join(",")) continue;
    sqlite.exec(`DROP INDEX IF EXISTS ${name}`);
    sqlite.exec(`CREATE UNIQUE INDEX ${name} ON ${table}(${cols.join(", ")})`);
  }
}

/**
 * Add the translations row for each built-in translation pack (VCB, ULT)
 * whose file is present but whose row is missing. Runs at startup and again
 * when one of those packs is installed.
 */
function seedBuiltinTranslationRows(sqlite: Database.Database): void {
  // Seed VCB translation record if vcb.db is present but the translations row is missing
  if (fs.existsSync(VCB_DB_PATH)) {
    const existing = sqlite.prepare("SELECT id FROM translations WHERE abbreviation = 'VCB' LIMIT 1").get();
    if (!existing) {
      sqlite.prepare(
        "INSERT OR IGNORE INTO users (id, name, email) VALUES (1, 'User', 'user@structura.app')"
      ).run();
      sqlite.prepare(
        "INSERT OR IGNORE INTO workspaces (id, user_id, name) VALUES (1, 1, 'Default')"
      ).run();
      sqlite.prepare(
        "INSERT OR IGNORE INTO translations (workspace_id, name, abbreviation, language, uses_kjv_versification, versification_scheme) VALUES (1, 'Vietnamese Contemporary Bible 2015', 'VCB', 'Vietnamese', 1, 'vietnamese')"
      ).run();
    }
  }

  // Seed ULT translation record if ult.db is present but the translations row is missing
  if (fs.existsSync(ULT_DB_PATH)) {
    const existing = sqlite.prepare("SELECT id FROM translations WHERE abbreviation = 'ULT' LIMIT 1").get();
    if (!existing) {
      sqlite.prepare(
        "INSERT OR IGNORE INTO users (id, name, email) VALUES (1, 'User', 'user@structura.app')"
      ).run();
      sqlite.prepare(
        "INSERT OR IGNORE INTO workspaces (id, user_id, name) VALUES (1, 1, 'Default')"
      ).run();
      sqlite.prepare(
        "INSERT OR IGNORE INTO translations (workspace_id, name, abbreviation, language, uses_kjv_versification, versification_scheme) VALUES (1, 'UnfoldingWord Literal Text', 'ULT', 'English', 1, 'kjv')"
      ).run();
    }
  }
}

export function getUserDb() {
  if (!dbCache.userDb) {
    const sqlite = openDbWithRetry(USER_DB_PATH, {});
    sqlite.pragma("busy_timeout = 5000");
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("foreign_keys = ON");
    // user.db is the only writable database in the app — every insert/update/
    // delete anywhere (annotations, tags, characters, arrows, etc.) goes
    // through this one connection, so this is where the Windows-lock retry
    // needs to live to cover all of them without relying on every call site
    // remembering to opt in via withWriteRetry().
    withStatementRetry(sqlite);
    migrateUserDb(sqlite);
    dbCache.userSqlite = sqlite;
    dbCache.userDb = drizzle(sqlite, { schema: userSchema });
  }
  return dbCache.userDb;
}

/** Raw better-sqlite3 instance for user.db — used by backup/restore. */
export function getUserSqlite(): Database.Database {
  if (!dbCache.userSqlite) getUserDb(); // ensure initialized
  return dbCache.userSqlite!;
}

/** Read-only better-sqlite3 instance for ult.db — null if not yet imported. */
export function getUltSqlite(): Database.Database | null {
  if (dbCache.ultSqlite) return dbCache.ultSqlite;
  if (!fs.existsSync(ULT_DB_PATH)) return null;
  dbCache.ultSqlite = openDbWithRetry(ULT_DB_PATH, { readonly: true });
  return dbCache.ultSqlite;
}

/** Read-only better-sqlite3 instance for vcb.db — null if not yet imported. */
export function getVcbSqlite(): Database.Database | null {
  if (dbCache.vcbSqlite) return dbCache.vcbSqlite;
  if (!fs.existsSync(VCB_DB_PATH)) return null;
  dbCache.vcbSqlite = openDbWithRetry(VCB_DB_PATH, { readonly: true });
  return dbCache.vcbSqlite;
}

// The book catalog, opened lazily on first use rather than at import: no
// bible pack may be installed, and every route imports this module. Using it
// with none installed throws ContentNotInstalledError at the call site.
export const sourceDb = new Proxy({} as ReturnType<typeof getSourceDb>, {
  get(_target, prop) {
    const db = getSourceDb();
    const value = Reflect.get(db, prop, db);
    return typeof value === "function" ? value.bind(db) : value;
  },
});
export const userDb       = getUserDb();
export const userSqlite   = getUserSqlite();

// Per-source lookup maps.  oshbLookups also serves as the canonical lookup for
// source-independent queries (books, languages) since all lookup tables are
// identical across oshb.db and sblgnt.db.
//
// Each map is one object shared through dbCache, updated in place, so that a
// pack installed or removed at runtime is reflected everywhere the map was
// imported (including duplicate module instances in Next.js dev).
const _lookups = dbCache.lookups ?? (dbCache.lookups = {
  oshb: { ...EMPTY_LOOKUP_MAPS }, sblgnt: { ...EMPTY_LOOKUP_MAPS }, lxx: { ...EMPTY_LOOKUP_MAPS },
});
function refreshLookups(which: "oshb" | "sblgnt" | "lxx"): void {
  const dbPath =
    which === "oshb"   ? resolveBiblePath(OSHB_DB_PATH) :
    which === "sblgnt" ? resolveBiblePath(SBLGNT_DB_PATH) :
    LXX_DB_PATH;
  Object.assign(_lookups[which], dbPath ? loadLookupMaps(dbPath) : EMPTY_LOOKUP_MAPS);
}
refreshLookups("oshb");
refreshLookups("sblgnt");
refreshLookups("lxx");
export const oshbLookups   = _lookups.oshb;
export const sblgntLookups = _lookups.sblgnt;
export const sourceLookups = oshbLookups; // tense map: X=perfect, Y=pluperfect
export const lxxLookups    = _lookups.lxx;

// ── Content pack lifecycle ────────────────────────────────────────────────────

function closeQuietly(sqlite: Database.Database | null | undefined): void {
  try { sqlite?.close(); } catch { /* already closed */ }
}

/** The book catalog may be open on any bible pack; reopen it on next use. */
function closeBookCatalog(): void {
  closeQuietly(dbCache.sourceSqlite);
  dbCache.sourceDb = dbCache.sourceSqlite = undefined;
}

/**
 * Close and forget every cached connection to a content pack's file. Needed
 * before replacing or deleting it (Windows locks open files) and so the next
 * use reopens the new file instead of a stale or cached-missing handle.
 */
export function closeContentDb(packId: string): void {
  switch (packId) {
    case "OSHB":
      closeQuietly(dbCache.oshbSqlite);
      dbCache.oshbDb = dbCache.oshbSqlite = undefined;
      closeBookCatalog();
      break;
    case "SBLGNT":
      closeQuietly(dbCache.sblgntSqlite);
      dbCache.sblgntDb = dbCache.sblgntSqlite = undefined;
      closeBookCatalog();
      break;
    case "LXX":
      closeQuietly(dbCache.lxxSqlite);
      dbCache.lxxDb = dbCache.lxxSqlite = undefined;
      closeBookCatalog();
      break;
    case "ULT":
      closeQuietly(dbCache.ultSqlite);
      dbCache.ultSqlite = undefined;
      break;
    case "VCB":
      closeQuietly(dbCache.vcbSqlite);
      dbCache.vcbSqlite = undefined;
      break;
    default:
      if (packId in LEXICON_DB_PATHS) {
        closeQuietly(_lexiconSqliteCache.get(packId));
        _lexiconSqliteCache.delete(packId);
        _lexiconDbCache.delete(packId);
      }
  }
}

/**
 * Called by the content store (lib/content/store.ts) around installs and
 * removals. "before-replace" releases the file; "installed" / "removed"
 * refresh everything derived from it.
 */
export function onContentChanged(packId: string, phase: "before-replace" | "installed" | "removed"): void {
  closeContentDb(packId);
  if (phase === "before-replace") return;
  if (packId === "OSHB")   refreshLookups("oshb");
  if (packId === "SBLGNT") refreshLookups("sblgnt");
  if (packId === "LXX")    refreshLookups("lxx");
  if (phase === "installed" && (packId === "ULT" || packId === "VCB")) {
    seedBuiltinTranslationRows(getUserSqlite());
  }
}
