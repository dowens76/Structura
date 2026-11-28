/**
 * build-books-catalog.ts
 *
 * Writes data/seed/books.db: just the `books` table (91 rows), copied from
 * oshb.db. Every Bible content pack carries an identical copy of this table;
 * this small file ships inside the app (resources/seed) so the book list,
 * translation import and USFM export keep working even when no Bible text is
 * installed (lib/db/index.ts getSourceDb falls back to it last).
 *
 * Re-run only if the books table changes: npm run build:books-catalog
 */
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "data", "oshb.db");
const DEST = path.join(ROOT, "data", "seed", "books.db");

const src = new Database(SRC, { readonly: true, fileMustExist: true });
const ddl = src
  .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'books' AND sql IS NOT NULL ORDER BY type DESC")
  .all() as { sql: string }[]; // "table" sorts before "index" descending
const rows = src.prepare("SELECT * FROM books ORDER BY id").all() as Record<string, unknown>[];
src.close();

fs.rmSync(DEST, { force: true });
const dest = new Database(DEST);
dest.pragma("journal_mode = DELETE");
for (const { sql } of ddl) dest.exec(sql);
const cols = Object.keys(rows[0]);
const insert = dest.prepare(`INSERT INTO books (${cols.join(", ")}) VALUES (${cols.map((c) => "@" + c).join(", ")})`);
dest.transaction(() => { for (const r of rows) insert.run(r); })();
dest.exec("VACUUM");
dest.close();
console.log(`Wrote ${path.relative(ROOT, DEST)}: ${rows.length} books, ${fs.statSync(DEST).size} bytes`);
