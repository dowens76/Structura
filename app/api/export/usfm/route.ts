import { NextRequest, NextResponse } from "next/server";
import {
  getBookTranslationVerses,
  getTranslationVerses,
  getChapterTranslationFootnotes,
  getBook,
} from "@/lib/db/queries";
import { userDb } from "@/lib/db";
import { paragraphBreaks, lineIndents, sceneBreaks, translations, translationHeadings } from "@/lib/db/schema";
import { and, eq, like } from "drizzle-orm";
import { exportToUsfm } from "@/lib/utils/usfm-exporter";
import type { UsfmExportData } from "@/lib/utils/usfm-exporter";
import { withContentGuard } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/export/usfm?translationId=N&book=Gen
 * Returns a USFM file download for the given translation + book.
 */
async function handleGET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const translationId = parseInt(searchParams.get("translationId") ?? "0", 10);
  const book          = searchParams.get("book") ?? "";
  const chapterParam  = searchParams.get("chapter");
  const chapter       = chapterParam ? parseInt(chapterParam, 10) : null;

  if (!translationId || !book) {
    return NextResponse.json({ error: "translationId and book are required" }, { status: 400 });
  }

  // Look up the translation
  const [trans] = await userDb
    .select()
    .from(translations)
    .where(eq(translations.id, translationId))
    .limit(1);
  if (!trans) {
    return NextResponse.json({ error: "Translation not found" }, { status: 404 });
  }

  // Look up the book
  const bookRecord = await getBook(book);
  if (!bookRecord) {
    return NextResponse.json({ error: `Book "${book}" not found` }, { status: 404 });
  }

  // Fetch all verses for the book
  const abbr = trans.abbreviation;
  const tvPrefix = chapter
    ? `tv:${abbr}:${book}.${chapter}.`
    : `tv:${abbr}:${book}.`;

  // Fetch verses — whole book or single chapter
  const verses = chapter
    ? await getTranslationVerses(translationId, book, chapter)
    : await getBookTranslationVerses(translationId, book);
  if (verses.length === 0) {
    return NextResponse.json({ error: "No verses found" }, { status: 404 });
  }

  // Fetch footnotes
  const allFootnotes = [];
  const chapters = chapter ? [chapter] : [...new Set(verses.map(v => v.chapter))];
  for (const ch of chapters) {
    allFootnotes.push(...await getChapterTranslationFootnotes(translationId, book, ch));
  }

  // Fetch paragraph breaks
  const allParaBreaks = await userDb
    .select()
    .from(paragraphBreaks)
    .where(and(eq(paragraphBreaks.book, book), like(paragraphBreaks.wordId, `${tvPrefix}%`)));

  const paraBreakSet = new Set<string>(
    allParaBreaks.map(pb => pb.wordId.slice(`tv:${abbr}:`.length))
  );

  // Fetch line indents
  const allLineIndents = await userDb
    .select()
    .from(lineIndents)
    .where(and(eq(lineIndents.book, book), like(lineIndents.wordId, `${tvPrefix}%`)));

  const indentMap = new Map<string, number>(
    allLineIndents.map(li => [li.wordId.slice(`tv:${abbr}:`.length), li.indentLevel])
  );

  // Fetch section headings — the translation's own heading set, plus any
  // tv:-prefixed scene breaks left by imports made before translation_headings
  // existed (the heading set wins where both have one).
  const legacySceneBreaks = await userDb
    .select()
    .from(sceneBreaks)
    .where(and(eq(sceneBreaks.book, book), like(sceneBreaks.wordId, `${tvPrefix}%`)));

  const headingRows = await userDb
    .select()
    .from(translationHeadings)
    .where(and(
      eq(translationHeadings.translationId, translationId),
      eq(translationHeadings.book, book),
      ...(chapter ? [eq(translationHeadings.chapter, chapter)] : []),
    ));

  const sectionMap = new Map<string, { heading: string; level: number }>([
    ...legacySceneBreaks
      .filter(sb => sb.heading)
      .map(sb => [sb.wordId.slice(`tv:${abbr}:`.length), { heading: sb.heading!, level: sb.level }] as const),
    ...headingRows.map(th => [th.osisRef, { heading: th.heading, level: th.level }] as const),
  ]);

  const exportData: UsfmExportData = {
    book,
    bookName: bookRecord.name,
    abbr,
    verses,
    footnotes:  allFootnotes,
    paraBreaks: paraBreakSet,
    indents:    indentMap,
    sections:   sectionMap,
  };

  const usfmText = exportToUsfm(exportData);
  const filename  = chapter ? `${abbr}_${book}_${chapter}.usfm` : `${abbr}_${book}.usfm`;

  return new NextResponse(usfmText, {
    status: 200,
    headers: {
      "Content-Type":        "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

export const GET = withContentGuard(handleGET);
