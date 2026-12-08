export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import {
  getPassage,
  getPassageWords,
  getBook,
  getCharacters,
  getWordTags,
  getChapterParagraphBreaks,
  getChapterCharacterRefs,
  getChapterSpeechSections,
  getChapterWordTagRefs,
  getChapterLineIndents,
  getChapterWordFormatting,
  getTranslations,
  getTranslationVerses,
  getChapterTranslationFootnotes,
  getChapterWordArrows,
  getChapterSceneBreaks,
  getChapterLineAnnotations,
  getChapterRstRelations,
  getChapterLineGroups,
  getChapterPoetryNotations,
  getAuthorName,
  getUltTranslation,
  getUltVerses,
  getVcbTranslation,
  getVcbVerses,
  getChapterMaxVerse,
  getNoteContents,
  getWorkspaceById,
  getAppSetting,
} from "@/lib/db/queries";
import type { TranslationVerse, TranslationFootnote } from "@/lib/db/schema";
import type { TextSource } from "@/lib/morphology/types";
import { OSIS_REF_BOOK_NAMES } from "@/lib/utils/osis";
import ExportLayout, { type ExportPrintHeader } from "@/components/export/ExportLayout";
import ExportTextView from "@/components/export/ExportTextView";
import { collectVerseRefs } from "@/lib/export/verseRange";
import { getActiveWorkspaceId } from "@/lib/workspace";
import { getActiveVersionId } from "@/lib/versions/activeVersion";
import { tiptapToHtml } from "@/lib/utils/tiptap-text";
import { parseExportViewParams, getInterlinearExportData } from "@/lib/export/interlinearExportData";
import { T, LocalizedRef } from "@/components/ui/Localized";
import ContentNotInstalled from "@/components/content/ContentNotInstalled";
import { missingPackForSource } from "@/lib/content/availability";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ t?: string; mode?: string; sub?: string; [key: string]: string | string[] | undefined }>;
}

export default async function ExportPassagePage({ params, searchParams }: PageProps) {
  const { id: idStr } = await params;
  const sp = searchParams ? await searchParams : {};
  const id = parseInt(idStr, 10);

  if (isNaN(id)) notFound();

  const passage = await getPassage(id);
  if (!passage) notFound();

  const workspaceId = await getActiveWorkspaceId();
  // Translation-only workspaces hide the source text in the live view; the
  // export must too (see ExportTextView's hideSourceText).
  const workspace = await getWorkspaceById(workspaceId).catch(() => null);
  const translationOnly = workspace?.translationOnly ?? false;

  const osisBook   = passage.book;
  const textSource = passage.textSource as TextSource;
  // The text may have been removed (Manage Content) or not downloaded yet.
  const missingPack = missingPackForSource(textSource);
  if (missingPack) return <ContentNotInstalled packId={missingPack} />;

  const [bookRecord, words] = await Promise.all([
    getBook(osisBook),
    getPassageWords(
      osisBook, textSource,
      passage.startChapter, passage.startVerse,
      passage.endChapter,   passage.endVerse,
    ),
  ]);

  if (!bookRecord) notFound();
  if (!words || words.length === 0) notFound();

  // Build the list of chapters covered by this passage
  const chapterRange: number[] = [];
  for (let ch = passage.startChapter; ch <= passage.endChapter; ch++) chapterRange.push(ch);

  const [characters, wordTags, perChapterResults, availableTranslations] = await Promise.all([
    getCharacters(osisBook, workspaceId),
    getWordTags(osisBook, workspaceId),
    Promise.all(
      chapterRange.map(async (ch) => {
        const versionId = await getActiveVersionId(workspaceId, osisBook, ch);
        return Promise.all([
          getChapterParagraphBreaks(osisBook, ch, workspaceId, versionId),
          getChapterCharacterRefs(osisBook, ch, workspaceId, versionId),
          getChapterSpeechSections(osisBook, ch, textSource, workspaceId, versionId),
          getChapterWordTagRefs(osisBook, ch, workspaceId, versionId),
          getChapterLineIndents(osisBook, ch, workspaceId, versionId),
          getChapterWordFormatting(osisBook, ch, workspaceId, versionId),
          getChapterSceneBreaks(osisBook, ch, workspaceId, versionId),
          getChapterWordArrows(osisBook, ch, textSource, workspaceId, versionId),
          getChapterLineAnnotations(osisBook, ch, textSource, workspaceId, versionId),
          getChapterRstRelations(osisBook, ch, textSource, workspaceId, versionId),
          getChapterRstRelations(osisBook, ch, `tv:${textSource}`, workspaceId, versionId),
          getChapterLineGroups(osisBook, ch, textSource, workspaceId, versionId),
          getChapterPoetryNotations(osisBook, ch, workspaceId, versionId),
        ]);
      })
    ),
    getTranslations(workspaceId),
  ]);

  // Flatten per-chapter data
  const paragraphBreakIds   = perChapterResults.flatMap(([p]) => p);
  const characterRefs       = perChapterResults.flatMap(([, r]) => r);
  const speechSections      = perChapterResults.flatMap(([,, s]) => s);
  const wordTagRefs         = perChapterResults.flatMap(([,,, t]) => t);
  const lineIndents         = perChapterResults.flatMap(([,,,, l]) => l);
  const wordFormatting      = perChapterResults.flatMap(([,,,,, f]) => f);
  const sceneBreaks         = perChapterResults.flatMap(([,,,,,, sb]) => sb);
  const wordArrows          = perChapterResults.flatMap(([,,,,,,, wa]) => wa);
  const lineAnnotations     = perChapterResults.flatMap(([,,,,,,,, la]) => la);
  const rstRelations        = perChapterResults.flatMap(([,,,,,,,,, rr]) => rr);
  const tvRstRelations      = perChapterResults.flatMap(([,,,,,,,,,, tr]) => tr);
  const lineGroups          = perChapterResults.flatMap(([,,,,,,,,,,, lg]) => lg);
  const poetryNotations     = perChapterResults.flatMap(([,,,,,,,,,,,, pn]) => pn);

  // Include built-in ULT and VCB translations (same as ChapterDisplay does).
  const ultBaseVersesByChapter = new Map(
    chapterRange.map((ch) => [ch, getUltVerses(osisBook, ch)])
  );
  const vcbBaseVersesByChapter = new Map(
    chapterRange.map((ch) => [ch, getVcbVerses(osisBook, ch)])
  );
  const hasUltBase = [...ultBaseVersesByChapter.values()].some(v => v.length > 0);
  const hasVcbBase = [...vcbBaseVersesByChapter.values()].some(v => v.length > 0);
  const [ultTranslation, vcbTranslation] = await Promise.all([
    hasUltBase ? getUltTranslation(workspaceId) : Promise.resolve(null),
    hasVcbBase ? getVcbTranslation(workspaceId) : Promise.resolve(null),
  ]);
  // Merge ULT/VCB with user translations, then deduplicate by abbreviation so a
  // custom translation named the same as a built-in never creates two entries with
  // the same key in the rendered translation list.
  const allTranslationsRaw = [
    ...(ultTranslation && !availableTranslations.some(t => t.id === ultTranslation.id) ? [ultTranslation] : []),
    ...availableTranslations,
    ...(vcbTranslation && !availableTranslations.some(t => t.id === vcbTranslation.id) ? [vcbTranslation] : []),
  ];
  const _seenAbbr = new Set<string>();
  const allTranslations = allTranslationsRaw.filter(t => {
    const key = t.abbreviation.toLowerCase();
    if (_seenAbbr.has(key)) return false;
    _seenAbbr.add(key);
    return true;
  });

  // If the caller passed ?t=ESV,NIV (written by PassageExportLink from localStorage),
  // show only those translations.  No ?t= means the user has no translation
  // active, so show nothing.  Case-insensitive comparison guards against minor
  // casing differences between localStorage and the DB abbreviation.
  // No fallback-to-all: showing all when only one was intended is more confusing
  // than showing none.
  // In a translation-only workspace a missing ?t= would export an empty page
  // (no source, no translation), so fall back to the DB-backed active set —
  // localStorage, which the export link reads, can be lost in the Tauri app
  // when its server port changes.
  let requestedAbbrs: string[] | null = sp.t
    ? String(sp.t).split(",").map((a) => decodeURIComponent(a.trim())).filter(Boolean)
    : null;
  if (requestedAbbrs === null && translationOnly) {
    try {
      const raw = await getAppSetting("activeTranslations");
      const stored: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(stored) && stored.length > 0) requestedAbbrs = stored.filter((a): a is string => typeof a === "string");
    } catch { /* malformed setting — leave empty */ }
  }
  const visibleTranslations = requestedAbbrs === null
    ? []
    : allTranslations.filter((t) =>
        requestedAbbrs.some((abbr) => abbr.toLowerCase() === t.abbreviation.toLowerCase())
      );

  // Translation verses for all covered chapters
  const translationVerseData: Record<number, TranslationVerse[]> = {};
  await Promise.all(
    visibleTranslations.map(async (t) => {
      const versesPerChapter = await Promise.all(
        chapterRange.map((ch) => getTranslationVerses(t.id, osisBook, ch, workspaceId))
      );
      translationVerseData[t.id] = versesPerChapter.flat();
    })
  );

  // Merge ULT/VCB base verses with user edits (same logic as ChapterDisplay).
  if (ultTranslation && hasUltBase && visibleTranslations.some(t => t.id === ultTranslation.id)) {
    const allBase = chapterRange.flatMap(ch =>
      (ultBaseVersesByChapter.get(ch) ?? []).map((base, i) => ({ ...base, chapter: ch, idx: i }))
    );
    const editedMap = new Map((translationVerseData[ultTranslation.id] ?? []).map(v => [`${v.chapter}:${v.verse}`, v]));
    translationVerseData[ultTranslation.id] = allBase.map(base =>
      editedMap.get(`${base.chapter}:${base.verse}`) ?? {
        id: -(base.idx + 1), workspaceId: ultTranslation!.workspaceId,
        translationId: ultTranslation!.id, osisRef: `${osisBook}.${base.chapter}.${base.verse}`,
        bookId: 0, chapter: base.chapter, verse: base.verse, text: base.text,
      }
    );
  }
  if (vcbTranslation && hasVcbBase && visibleTranslations.some(t => t.id === vcbTranslation.id)) {
    const allBase = chapterRange.flatMap(ch =>
      (vcbBaseVersesByChapter.get(ch) ?? []).map((base, i) => ({ ...base, chapter: ch, idx: i }))
    );
    const editedMap = new Map((translationVerseData[vcbTranslation.id] ?? []).map(v => [`${v.chapter}:${v.verse}`, v]));
    translationVerseData[vcbTranslation.id] = allBase.map(base =>
      editedMap.get(`${base.chapter}:${base.verse}`) ?? {
        id: -(base.idx + 1), workspaceId: vcbTranslation!.workspaceId,
        translationId: vcbTranslation!.id, osisRef: `${osisBook}.${base.chapter}.${base.verse}`,
        bookId: 0, chapter: base.chapter, verse: base.verse, text: base.text,
      }
    );
  }

  const translationFootnoteData: Record<number, TranslationFootnote[]> = {};
  await Promise.all(
    visibleTranslations.map(async (t) => {
      const footnotesPerChapter = await Promise.all(
        chapterRange.map((ch) => getChapterTranslationFootnotes(t.id, osisBook, ch))
      );
      translationFootnoteData[t.id] = footnotesPerChapter.flat();
    })
  );

  const activeTranslationAbbrevs = visibleTranslations
    .filter((t) => (translationVerseData[t.id]?.length ?? 0) > 0)
    .map((t) => t.abbreviation);

  // Reproduce whatever interlinear sub-mode (if any) was active in the live
  // (or Color-mode filters) view when the user clicked Export — see NavLinks.tsx/PassageExportLink.tsx.
  const { displayMode, interlinearSubMode, grammarFilter, colorRules } = parseExportViewParams(sp);
  const interlinearData = await getInterlinearExportData({
    osisBook, chapters: chapterRange, textSource, workspaceId,
    translationAbbrs: activeTranslationAbbrevs,
    displayMode, interlinearSubMode,
  });

  const bookName   = OSIS_REF_BOOK_NAMES[osisBook] ?? osisBook;
  const isHebrew   = words[0]?.language === "hebrew";
  const authorName = await getAuthorName(workspaceId);

  // Use first chapter for API route (single chapter passages most common)
  // For multi-chapter passages, include passageId
  const passageLabel = passage.label
    || (passage.startChapter === passage.endChapter
      ? (passage.startVerse === passage.endVerse
        ? `${bookName} ${passage.startChapter}:${passage.startVerse}`
        : `${bookName} ${passage.startChapter}:${passage.startVerse}–${passage.endVerse}`)
      : `${bookName} ${passage.startChapter}:${passage.startVerse}–${passage.endChapter}:${passage.endVerse}`);
  const filename = `passage-${id}`;
  const revealHref = `/api/export/reveal?passageId=${id}`;

  // Build note keys: passage-level, then per-chapter, then per-verse (ordered).
  const verseRefsSorted = [...new Set(words.map((w) => `${w.chapter}:${w.verse}`))]
    .sort((a, b) => {
      const [ac, av] = a.split(":").map(Number);
      const [bc, bv] = b.split(":").map(Number);
      return ac !== bc ? ac - bc : av - bv;
    });

  // Determine if passage is exactly one whole chapter (same logic as PassageView).
  const isWholeChapter = chapterRange.length === 1 &&
    !passage.endBook &&
    passage.startVerse === 1 &&
    passage.endVerse === await getChapterMaxVerse(osisBook, passage.startChapter, textSource);
  const overviewMetaKey = isWholeChapter
    ? `meta:chapter:${osisBook}.${passage.startChapter}`
    : `meta:passage:${id}`;
  const overviewSermonKey = isWholeChapter
    ? `sermon:chapter:${osisBook}.${passage.startChapter}`
    : `sermon:passage:${id}`;

  // Fetch meta + sermon notes for the print header
  const noteContents = await getNoteContents([overviewMetaKey, overviewSermonKey], workspaceId);
  const rawMeta = noteContents[overviewMetaKey] ?? "{}";
  let parsedMeta: { mainIdea?: string; customFields?: Array<{ id: string; name: string; value: string }> } = {};
  try { parsedMeta = JSON.parse(rawMeta); } catch { /* ignore */ }
  const outlineHtml = tiptapToHtml(noteContents[overviewSermonKey] ?? "{}");

  const printHeader: ExportPrintHeader = {
    title: passageLabel,
    subtitle: `Structura · ${[...(translationOnly ? [] : [textSource]), ...activeTranslationAbbrevs].join(" – ")}`,
    authorName: authorName || undefined,
    mainIdea: parsedMeta.mainIdea || undefined,
    outlineHtml: outlineHtml || undefined,
    customFields: parsedMeta.customFields ?? [],
  };

  const noteContext = {
    title: passageLabel,
    keys: [
      overviewSermonKey,
      `passage:${id}`,
      ...chapterRange.map((ch) => `chapter:${osisBook}.${ch}`),
      ...verseRefsSorted.map((ref) => { const [ch, v] = ref.split(":"); return `verse:${osisBook}.${ch}.${v}`; }),
    ],
    metaKey: overviewMetaKey,
  };

  return (
    <div data-export-page style={{ backgroundColor: "var(--background)", minHeight: "100vh" }}>
      <ExportLayout revealHref={revealHref} filename={filename} backHref={`/${encodeURIComponent(osisBook)}/${textSource}/passage/${id}`} noteContext={noteContext} printHeader={printHeader} verses={collectVerseRefs(words)} bookName={bookName}>
        <div className="px-6 pt-4 pb-2 print:hidden" style={{ borderBottom: "1px solid var(--border)" }}>
          <h1
            style={{
              fontSize: "1.25rem",
              fontWeight: "bold",
              fontFamily: "Georgia, 'Times New Roman', serif",
              color: "var(--foreground)",
            }}
          >
            <LocalizedRef label={passageLabel} />
          </h1>
          <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "0.125rem" }}>
            <T k="ui.words" params={{ n: words.length.toLocaleString() }} /> · {textSource}
          </p>
        </div>

        <ExportTextView
          words={words}
          book={osisBook}
          chapter={passage.startChapter}
          isHebrew={isHebrew}
          paragraphBreakIds={paragraphBreakIds}
          characters={characters}
          characterRefs={characterRefs}
          speechSections={speechSections}
          wordTags={wordTags}
          wordTagRefs={wordTagRefs}
          lineIndents={lineIndents}
          wordFormatting={wordFormatting}
          sceneBreaks={sceneBreaks}
          availableTranslations={visibleTranslations}
          translationVerseData={translationVerseData}
          translationFootnoteData={translationFootnoteData}
          wordArrows={wordArrows}
          lineAnnotations={lineAnnotations}
          rstRelations={rstRelations}
          tvRstRelations={tvRstRelations}
          lineGroups={lineGroups}
          poetryNotations={poetryNotations}
          displayMode={displayMode}
          interlinearSubMode={interlinearSubMode}
          grammarFilter={grammarFilter}
          colorRules={colorRules}
          hideSourceText={translationOnly}
          constituentLabelMap={interlinearData.constituentLabelMap}
          constituentGroupMap={interlinearData.constituentGroupMap}
          transliterationFormatMap={interlinearData.transliterationFormatMap}
          datasetEntryMap={interlinearData.datasetEntryMap}
          datasetGroupMap={interlinearData.datasetGroupMap}
          datasetLabelColors={interlinearData.datasetLabelColors}
          datasetDirection={interlinearData.datasetDirection}
        />
      </ExportLayout>
    </div>
  );
}

export async function generateMetadata({ params }: PageProps) {
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!isNaN(id)) {
    const passage = await getPassage(id);
    if (passage) {
      const bookName = OSIS_REF_BOOK_NAMES[passage.book] ?? passage.book;
      const label    = passage.label
        || (passage.startChapter === passage.endChapter
          ? (passage.startVerse === passage.endVerse
            ? `${bookName} ${passage.startChapter}:${passage.startVerse}`
            : `${bookName} ${passage.startChapter}:${passage.startVerse}–${passage.endVerse}`)
          : `${bookName} ${passage.startChapter}:${passage.startVerse}–${passage.endChapter}:${passage.endVerse}`);
      return { title: `Export ${label} — Structura` };
    }
  }
  return { title: "Export Passage — Structura" };
}
