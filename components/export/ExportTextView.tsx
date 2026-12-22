"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import type {
  Word, Character, CharacterRef, SpeechSection,
  WordTag, WordTagRef, WordArrow, LineAnnotation, RstRelation, RstCustomType, LineGroup,
  TranslationFootnote, PoetryNotation,
} from "@/lib/db/schema";
import type { TranslationTextEntry, DisplayMode, InterlinearSubMode, GrammarFilterState } from "@/lib/morphology/types";
import type { ColorRule } from "@/lib/morphology/colorRules";
import { DEFAULT_GRAMMAR_FILTER } from "@/lib/export/exportViewParams";
import type { Translation, TranslationVerse } from "@/lib/db/schema";
import VerseDisplay from "@/components/text/VerseDisplay";
import WordArrowOverlay from "@/components/text/WordArrowOverlay";
import RstRelationOverlay from "@/components/text/RstRelationOverlay";
import LineGroupOverlay from "@/components/text/LineGroupOverlay";
import PoetryMarginOverlay from "@/components/text/PoetryMarginOverlay";
import RequirednessConnectorOverlay from "@/components/text/RequirednessConnectorOverlay";
import { computePoetryAnchorLayout, computePoetrySpacingMap, POETRY_STACK_STEP_PX, POETRY_STACK_BASE_PX } from "@/lib/poetry/computePoetryAnchorLayout";
import { buildLineGroupTree } from "@/lib/lineGroups/buildLineGroupTree";
import { computeLineSpacing } from "@/lib/lineGroups/computeLineSpacing";
import { defaultColorForLevel } from "@/lib/lineGroups/colors";
import { RELATIONSHIP_TYPES, localizeRstType } from "@/lib/morphology/clauseRelationships";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import type { RstTypeEntry } from "@/lib/morphology/clauseRelationships";
import { derivePoetryDisplayMaps } from "@/lib/poetry/derivePoetryDisplayMaps";
import { useExportVerseRange } from "@/components/export/exportVerseRange";
import { verseKey } from "@/lib/export/verseRange";
import { tokenizeTranslationText, translationSegmentStarts } from "@/lib/utils/translationTokens";

// Export view is read-only — no horizontal lines are ever toggled here, so a
// single stable empty Set avoids allocating a new one on every render.
const emptyStringSet = new Set<string>();

interface Props {
  words: Word[];
  book: string;
  chapter: number;
  isHebrew: boolean;
  paragraphBreakIds: string[];
  characters: Character[];
  characterRefs: CharacterRef[];
  speechSections: SpeechSection[];
  wordTags: WordTag[];
  wordTagRefs: WordTagRef[];
  lineIndents: { wordId: string; indentLevel: number }[];
  wordFormatting: {
    wordId: string; isBold: boolean; isItalic: boolean; isUnderline: boolean; textColor: string | null;
    letterColors: Record<number, string> | null; letterBold: number[] | null; letterItalic: number[] | null; letterUnderline: number[] | null;
  }[];
  sceneBreaks: { wordId: string; heading: string | null; level: number; verse: number; outOfSequence: boolean }[];
  availableTranslations: Translation[];
  translationVerseData: Record<number, TranslationVerse[]>;
  translationFootnoteData?: Record<number, TranslationFootnote[]>;
  wordArrows: WordArrow[];
  lineAnnotations: LineAnnotation[];
  rstRelations: RstRelation[];
  /** Translation-side relations (`tv:<source>` rows). */
  tvRstRelations?: RstRelation[];
  lineGroups: LineGroup[];
  poetryNotations: PoetryNotation[];
  // Interlinear mode — mirrors whatever the live chapter view currently has
  // displayed (see lib/export/interlinearExportData.ts), so the exported PDF
  // shows the same lemma/Strong's/morph/translit/constituent/dataset labels
  // (and, for a dataset, the same grouped values/colors) the user was looking
  // at when they clicked Export. Defaults preserve the old Clean-mode-only
  // export for callers that don't pass these.
  displayMode?: DisplayMode;
  interlinearSubMode?: InterlinearSubMode;
  constituentLabelMap?: Map<string, string>;
  constituentGroupMap?: Map<string, string>;
  transliterationFormatMap?: Map<string, string>;
  datasetEntryMap?: Map<string, string>;
  datasetGroupMap?: Map<string, string>;
  datasetLabelColors?: Map<string, string>;
  datasetDirection?: "ltr" | "rtl";
  // Color mode — the live view's grammar filter (which POS colors are on) and
  // custom color rules, so filter highlights carry into the export.
  grammarFilter?: GrammarFilterState;
  colorRules?: ColorRule[];
  // Translation-only workspace: hide the source-text column, and let the first
  // visible translation's own paragraph breaks define the paragraph segments
  // (mirrors ChapterDisplay's segmentTranslation / tvSegKeysByVerseStart).
  hideSourceText?: boolean;
}

export default function ExportTextView({
  words: allWords,
  book,
  chapter,
  isHebrew,
  paragraphBreakIds: paragraphBreakIdArray,
  characters,
  characterRefs,
  speechSections,
  wordTags,
  wordTagRefs,
  lineIndents,
  wordFormatting,
  sceneBreaks,
  availableTranslations,
  translationVerseData,
  translationFootnoteData,
  wordArrows: allWordArrows,
  lineAnnotations,
  rstRelations: allRstRelations,
  tvRstRelations: allTvRstRelations = [],
  lineGroups,
  poetryNotations,
  displayMode = "clean",
  interlinearSubMode = "lemma",
  constituentLabelMap = new Map(),
  constituentGroupMap = new Map(),
  transliterationFormatMap = new Map(),
  datasetEntryMap = new Map(),
  datasetGroupMap = new Map(),
  datasetLabelColors = new Map(),
  datasetDirection = "ltr",
  grammarFilter = DEFAULT_GRAMMAR_FILTER,
  colorRules = [],
  hideSourceText = false,
}: Props) {
  // Verse range picked in the export toolbar (null = the whole view). Every
  // per-word map below is built from the filtered list, so annotations whose
  // words fall outside the range simply find nothing to anchor to.
  const verseRange = useExportVerseRange();
  const words = useMemo(
    () => verseRange
      ? allWords.filter((w) => {
          const k = verseKey(w.chapter, w.verse);
          return k >= verseRange.from && k <= verseRange.to;
        })
      : allWords,
    [allWords, verseRange],
  );
  // RST relations that reach outside the picked verse range are dropped
  // whole — otherwise a label like "Cause" would point at a verse that isn't
  // there. A relation's member (segWordId) is either a segment's first word
  // or another relation's groupId, so a group is kept only if every member is
  // an in-range word or a kept group.
  const filterRstToRange = useMemo(() => {
    if (!verseRange) return (rels: RstRelation[]) => rels;
    const inRange = new Set(words.map((w) => w.wordId));
    // Translation segment keys (`tv:ABBR:Book.Ch.V.wi`) aren't word ids —
    // keep them when their verse falls inside the range.
    const segInRange = (id: string) => {
      if (inRange.has(id)) return true;
      const m = /^tv:[^:]+:.+\.(\d+)\.(\d+)\.\d+$/.exec(id);
      if (!m) return false;
      const k = verseKey(Number(m[1]), Number(m[2]));
      return k >= verseRange.from && k <= verseRange.to;
    };
    return (rels: RstRelation[]) => {
      const byGroup = new Map<string, RstRelation[]>();
      for (const r of rels) {
        const arr = byGroup.get(r.groupId);
        if (arr) arr.push(r); else byGroup.set(r.groupId, [r]);
      }
      const memo = new Map<string, boolean>();
      const keep = (groupId: string, seen: Set<string>): boolean => {
        const cached = memo.get(groupId);
        if (cached !== undefined) return cached;
        if (seen.has(groupId)) return false; // malformed cycle
        seen.add(groupId);
        const ok = (byGroup.get(groupId) ?? []).every((r) =>
          byGroup.has(r.segWordId) ? keep(r.segWordId, seen) : segInRange(r.segWordId)
        );
        memo.set(groupId, ok);
        return ok;
      };
      return rels.filter((r) => keep(r.groupId, new Set()));
    };
  }, [words, verseRange]);
  const rstRelations = useMemo(() => filterRstToRange(allRstRelations), [filterRstToRange, allRstRelations]);
  // Translation-side tree, drawn only when it diverges from the source tree
  // (made in unlinked mode) — linked-mode rows just mirror the source.
  const tvRstRelations = useMemo(() => {
    if (allTvRstRelations.length === 0) return undefined;
    const srcGroups = new Set(allRstRelations.map((r) => r.groupId));
    if (!allTvRstRelations.some((r) => !srcGroups.has(r.groupId))) return undefined;
    return filterRstToRange(allTvRstRelations);
  }, [filterRstToRange, allRstRelations, allTvRstRelations]);

  // Word arrows are drawn only when both ends are in the picked range.
  const wordArrows = useMemo(() => {
    if (!verseRange) return allWordArrows;
    const inRange = new Set(words.flatMap((w) => [w.wordId, ...(w.qere ?? []).map((q) => q.wordId)]));
    // An end is a source word id, or a translation word "tv:ABBR:Book.ch.v.n".
    const endInRange = (id: string) => {
      if (inRange.has(id)) return true;
      const m = /^tv:[^:]+:[^.]+\.(\d+)\.(\d+)\.\d+$/.exec(id);
      if (!m) return false;
      const k = verseKey(Number(m[1]), Number(m[2]));
      return k >= verseRange.from && k <= verseRange.to;
    };
    return allWordArrows.filter((a) => endInRange(a.fromWordId) && endInRange(a.toWordId));
  }, [allWordArrows, words, verseRange]);

  const allWordIndex = useMemo(
    () => new Map(allWords.map((w, i) => [w.wordId, i])),
    [allWords],
  );

  // ── Refs for overlay positioning ─────────────────────────────────────────
  // outerRef: non-clipping wrapper — WordArrowOverlay SVG positions relative to this
  // containerRef: content container — overlay SVGs + DOM queries
  const outerRef     = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // ── Custom RST types (fetched on mount, same as ChapterDisplay) ─────────────
  const [customRstTypes, setCustomRstTypes] = useState<RstCustomType[]>([]);
  useEffect(() => {
    fetch("/api/rst-custom-types")
      .then((r) => r.json())
      .then((rows: RstCustomType[]) => setCustomRstTypes(rows))
      .catch(() => {});
  }, []);
  const { t } = useTranslation();
  const allRstTypes = useMemo<RstTypeEntry[]>(
    () => [...RELATIONSHIP_TYPES.map((r) => localizeRstType(t, r)), ...customRstTypes],
    [customRstTypes, t],
  );

  // ── Build lookup maps ───────────────────────────────────────────────────
  const paragraphBreakIds = useMemo(
    () => new Set(paragraphBreakIdArray),
    [paragraphBreakIdArray]
  );

  const characterMap = useMemo(
    () => new Map(characters.map((c) => [c.id, c])),
    [characters]
  );

  // In the export view every word-tag assignment is shown at "highlighted" opacity
  // so all tag markup is visible. Character highlights are intentionally omitted —
  // only the per-word underline (rendered by WordToken) is shown for characters.
  const allWordTagIds = useMemo(() => new Set(wordTags.map((t) => t.id)), [wordTags]);

  const characterRefMap = useMemo(
    () => new Map(characterRefs.map((r) => [r.wordId, r])),
    [characterRefs]
  );

  // wordId → SpeechSection[] sorted largest-range-first (outermost → innermost).
  const wordSpeechMap = useMemo<Map<string, SpeechSection[]>>(() => {
    // Positions come from the full view so a section that starts or ends
    // outside the picked verse range still covers its in-range words.
    const posMap = allWordIndex;
    const sorted = [...speechSections].sort((a, b) => {
      const aLen = (posMap.get(a.endWordId) ?? 0) - (posMap.get(a.startWordId) ?? 0);
      const bLen = (posMap.get(b.endWordId) ?? 0) - (posMap.get(b.startWordId) ?? 0);
      return bLen - aLen;
    });
    const result = new Map<string, SpeechSection[]>();
    for (const section of sorted) {
      const si = posMap.get(section.startWordId) ?? -1;
      const ei = posMap.get(section.endWordId)   ?? -1;
      if (si < 0 || ei < 0) continue;
      for (const w of words) {
        const i = posMap.get(w.wordId) ?? -1;
        if (i < si || i > ei) continue;
        const arr = result.get(w.wordId);
        if (arr) arr.push(section);
        else result.set(w.wordId, [section]);
      }
    }
    return result;
  }, [words, allWordIndex, speechSections]);

  const wordTagMap = useMemo(
    () => new Map(wordTags.map((t) => [t.id, t])),
    [wordTags]
  );

  const wordTagRefMap = useMemo(
    () => new Map(wordTagRefs.map((r) => [r.wordId, r])),
    [wordTagRefs]
  );

  // Source and translation indents are stored separately: tv:-prefixed wordIds
  // hold the translation column's indent level (same split as ChapterDisplay).
  const lineIndentMap = useMemo(
    () => new Map(lineIndents.filter((li) => !li.wordId.startsWith("tv:")).map((li) => [li.wordId, li.indentLevel])),
    [lineIndents]
  );
  const tvLineIndentMap = useMemo(
    () => new Map(lineIndents.filter((li) => li.wordId.startsWith("tv:")).map((li) => [li.wordId.slice(3), li.indentLevel])),
    [lineIndents]
  );

  // wordId → first wordId of its paragraph segment.
  // Verse boundaries reset the paragraph start so indent levels from the last
  // segment of verse N never leak into the first segment of verse N+1.
  const wordToParaStart = useMemo(() => {
    const map = new Map<string, string>();
    let currentStart = words[0]?.wordId ?? "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (i > 0 && words[i - 1].verse !== word.verse) currentStart = word.wordId;
      if (paragraphBreakIds.has(word.wordId)) currentStart = word.wordId;
      map.set(word.wordId, currentStart);
      for (const q of word.qere ?? []) map.set(q.wordId, currentStart);
    }
    return map;
  }, [words, paragraphBreakIds]);

  const wordFormattingMap = useMemo(
    () => new Map(wordFormatting.map((f) => [f.wordId, {
      isBold: f.isBold, isItalic: f.isItalic, isUnderline: f.isUnderline, textColor: f.textColor,
      letterColors: f.letterColors, letterBold: f.letterBold, letterItalic: f.letterItalic, letterUnderline: f.letterUnderline,
    }])),
    [wordFormatting]
  );

  // ── Poetry Notation (Gestalt) — chapter-wide word order + derived display
  // maps, mirroring ChapterDisplay so the export view shows every mark. ──
  // A Qere (OSHB) takes its Ketiv's index, as in ChapterDisplay.
  const wordIndexMap = useMemo(
    () => new Map(words.flatMap((w, i) => [[w.wordId, i] as const, ...(w.qere ?? []).map((q) => [q.wordId, i] as const)])),
    [words]
  );
  const {
    poetryWordMarkMap,
    poetryRequirednessUnderlineSet,
    poetryRequirednessUnderlineRangesByAbbr,
    poetryRequirednessConnectors,
    poetryClosureWeakSet,
    poetryClosureCompleteSet,
    poetryClosureWeakRangesByAbbr,
    poetryClosureCompleteStartIds,
    balanceMarks,
    symmetryMarks,
    similarityMarkByWord,
  } = useMemo(
    () => derivePoetryDisplayMaps(poetryNotations, words, wordToParaStart, wordIndexMap),
    [poetryNotations, words, wordToParaStart, wordIndexMap]
  );

  const sceneBreakMap = useMemo(() => {
    const m = new Map<string, Array<{ heading: string | null; level: number; verse: number; outOfSequence: boolean; extendedThrough: number | null; thematic: boolean; thematicLetter: string | null; transitional: boolean }>>();
    for (const sb of sceneBreaks) {
      const arr = m.get(sb.wordId) ?? [];
      arr.push({ heading: sb.heading, level: sb.level, verse: sb.verse, outOfSequence: sb.outOfSequence, extendedThrough: null, thematic: false, thematicLetter: null, transitional: false });
      m.set(sb.wordId, arr);
    }
    return m;
  }, [sceneBreaks]);

  // Translation whose paragraph breaks drive the segments when source is
  // hidden — the first visible translation, same as the live view.
  const segmentTranslation = useMemo(
    () => (hideSourceText ? availableTranslations[0] ?? null : null),
    [hideSourceText, availableTranslations]
  );

  // verse-first source wordId → ordered segment keys for that verse. Must
  // match the row keys VerseDisplay builds from `segmentTranslationAbbr`.
  const tvSegKeysByVerseStart = useMemo(() => {
    if (!segmentTranslation || !words.length) return null;
    const abbr = segmentTranslation.abbreviation;
    // Latest text per (chapter, verse) — DB has no unique constraint.
    const textByVerse = new Map<string, { id: number; text: string }>();
    for (const tv of translationVerseData[segmentTranslation.id] ?? []) {
      const key = `${tv.chapter}:${tv.verse}`;
      const prev = textByVerse.get(key);
      if (!prev || tv.id > prev.id) textByVerse.set(key, { id: tv.id, text: tv.text });
    }
    const map = new Map<string, string[]>();
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (i > 0 && words[i - 1].verse === w.verse && words[i - 1].chapter === w.chapter) continue;
      const text = textByVerse.get(`${w.chapter}:${w.verse}`)?.text ?? "";
      const starts = translationSegmentStarts(tokenizeTranslationText(text).length, abbr, book, w.chapter, w.verse, paragraphBreakIds);
      map.set(w.wordId, starts.map((st, si) => si === 0 ? w.wordId : `tv:${abbr}:${book}.${w.chapter}.${w.verse}.${st}`));
    }
    return map;
  }, [segmentTranslation, words, translationVerseData, book, paragraphBreakIds]);

  // First word of every paragraph segment — needed by RstRelationOverlay
  const paragraphFirstWordIds = useMemo(() => {
    if (!words.length) return [];
    if (tvSegKeysByVerseStart) {
      return words.flatMap((w) => tvSegKeysByVerseStart.get(w.wordId) ?? []);
    }
    return words
      .filter((w, i) =>
        i === 0 ||
        paragraphBreakIds.has(w.wordId) ||
        words[i - 1].verse !== w.verse
      )
      .map((w) => w.wordId);
  }, [words, paragraphBreakIds, tvSegKeysByVerseStart]);

  const lineGroupTree = useMemo(
    () => buildLineGroupTree(lineGroups, paragraphFirstWordIds),
    [lineGroups, paragraphFirstWordIds]
  );
  const lineGroupSpacingMap = useMemo(
    () => computeLineSpacing(lineGroupTree, paragraphFirstWordIds),
    [lineGroupTree, paragraphFirstWordIds]
  );
  const poetryAnchorLayout = useMemo(
    () => computePoetryAnchorLayout(balanceMarks, symmetryMarks, paragraphFirstWordIds),
    [balanceMarks, symmetryMarks, paragraphFirstWordIds]
  );
  const poetrySpacingMap = useMemo(
    () => computePoetrySpacingMap(poetryAnchorLayout, paragraphFirstWordIds, POETRY_STACK_STEP_PX, POETRY_STACK_BASE_PX),
    [poetryAnchorLayout, paragraphFirstWordIds]
  );
  const lineSpacingMap = useMemo(() => {
    if (poetrySpacingMap.size === 0) return lineGroupSpacingMap;
    const merged = new Map(lineGroupSpacingMap);
    for (const [key, val] of poetrySpacingMap) {
      merged.set(key, Math.max(val, merged.get(key) ?? 0));
    }
    return merged;
  }, [lineGroupSpacingMap, poetrySpacingMap]);

  // ── Annotation coverage map (mirrors ChapterDisplay logic) ───────────────
  type SegAnnotationEntry = { annotation: LineAnnotation; isStart: boolean; isEnd: boolean };
  const annotationsBySegment = useMemo<Map<string, SegAnnotationEntry[]>>(() => {
    // Segment positions come from the full view (allWordIndex) so a clause
    // label that starts before or ends after the picked verse range still
    // shows on its in-range segments.
    // Map keys are inserted in text order (segments sorted by position) so
    // VerseDisplay's theme subscripts (A₁, A₂, …) number by document order,
    // not by the order the annotations were created in.
    const orderedSegIds = [...paragraphFirstWordIds].sort(
      (a, b) => (allWordIndex.get(a) ?? -1) - (allWordIndex.get(b) ?? -1)
    );
    const buckets = new Map<string, SegAnnotationEntry[]>();
    for (const ann of lineAnnotations) {
      const lo = allWordIndex.get(ann.startWordId) ?? -1;
      if (lo < 0) continue;
      const endIdx = allWordIndex.get(ann.endWordId) ?? -1;
      const hi = endIdx >= 0 ? Math.max(lo, endIdx) : lo;
      for (const segId of orderedSegIds) {
        const i = allWordIndex.get(segId) ?? -1;
        if (i < lo || i > hi) continue;
        if (!buckets.has(segId)) buckets.set(segId, []);
        buckets.get(segId)!.push({ annotation: ann, isStart: i === lo, isEnd: i === hi });
      }
    }
    const map = new Map<string, SegAnnotationEntry[]>();
    for (const segId of orderedSegIds) {
      const list = buckets.get(segId);
      if (list) map.set(segId, list);
    }
    return map;
  }, [lineAnnotations, paragraphFirstWordIds, allWordIndex]);

  const themeColorsByLabel = useMemo<Map<string, string>>(() => {
    const map = new Map<string, string>();
    for (const ann of lineAnnotations) {
      if (ann.annotType === "theme" && !map.has(ann.label)) {
        map.set(ann.label, ann.color);
      }
    }
    return map;
  }, [lineAnnotations]);

  // ── Group words by verse ──────────────────────────────────────────────
  // Keyed by (chapter, verse) — a multi-chapter passage has e.g. both 1:1
  // and 2:1, which must stay separate verses.
  const verseGroups = useMemo(() => {
    const map = new Map<number, Word[]>();
    for (const w of words) {
      const k = verseKey(w.chapter, w.verse);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(w);
    }
    return map;
  }, [words]);

  const verseKeys = useMemo(
    () => [...verseGroups.keys()].sort((a, b) => a - b),
    [verseGroups]
  );
  const isMultiChapter = useMemo(
    () => allWords.length > 0 && allWords[0].chapter !== allWords[allWords.length - 1].chapter,
    [allWords]
  );

  // ── Translation text entries per verse ──────────────────────────────────
  // availableTranslations is already filtered to the active set by the server
  // page (via the ?t= query param written by NavLinks / PassageExportLink).
  const translationVerseMap = useMemo(() => {
    const map = new Map<number, TranslationTextEntry[]>();
    for (const t of availableTranslations) {
      const verses = translationVerseData[t.id] ?? [];
      for (const v of verses) {
        const k = verseKey(isMultiChapter ? v.chapter : chapter, v.verse);
        if (!map.has(k)) map.set(k, []);
        map.get(k)!.push({ abbr: t.abbreviation, text: v.text, translationId: t.id, language: t.language });
      }
    }
    return map;
  }, [availableTranslations, translationVerseData, isMultiChapter, chapter]);

  const hasTranslation = availableTranslations.some(
    (t) => (translationVerseData[t.id]?.length ?? 0) > 0
  );

  // ── Noop callbacks (read-only view) ───────────────────────────────────
  const noop = () => {};
  const noopWord = (_w: Word) => {};

  return (
    // outerRef: full-width wrapper — used as PNG capture root so nothing is clipped
    <div ref={outerRef} style={{ position: "relative" }} data-png-target="true">
      <WordArrowOverlay
        arrows={wordArrows}
        containerRef={containerRef}
        outerRef={outerRef}
        editing={false}
        selectedFromWordId={null}
        onDeleteArrow={noop}
        onUpdateArrow={async () => {}}
        isHebrew={isHebrew}
        hasTranslation={hasTranslation}
      />

      {/* containerRef: content container — overlay SVGs are absolute inside this */}
      {/* data-png-crop-to: ExportLayout uses this rect to strip empty side margins from the PNG */}
      {/* --source-lh: the screen line height (2.5× Hebrew, 2.25× Greek) leaves
          far too much air between wrapped lines in an export. Cut the space
          above the glyphs by 60%: 1 + 1.5×0.4 = 1.6 (Hebrew), 1 + 1.25×0.4 = 1.5 (Greek). */}
      <div
        ref={containerRef}
        className="relative px-6 py-6 max-w-4xl mx-auto"
        data-png-crop-to="true"
        style={{
          "--source-lh": isHebrew ? "1.6" : "1.5",
          // Half-leading = (line-height − 1) / 2 × font size; keeps the verse
          // labels aligned with the first text line at the tighter height.
          "--source-half-leading": isHebrew
            ? "calc(0.3 * var(--hebrew-font-size, 1.375rem))"
            : "calc(0.25 * var(--greek-font-size, 1.25rem))",
        } as React.CSSProperties}
      >
        <RstRelationOverlay
          relations={rstRelations}
          tvRelations={tvRstRelations}
          hideSourceTree={hideSourceText}
          containerRef={containerRef}
          isHebrew={isHebrew}
          hasTranslation={hasTranslation}
          editing={false}
          paragraphFirstWordIds={paragraphFirstWordIds}
          selectedNucleusWordId={null}
          selectedSatelliteWordId={null}
          editingGroupId={null}
          onSelectSegment={noop}
          onDeleteGroup={noop}
          customTypes={allRstTypes}
        />
        <LineGroupOverlay
          groups={lineGroups}
          containerRef={containerRef}
          isHebrew={isHebrew}
          hasTranslation={hasTranslation}
          editing={false}
          paragraphFirstWordIds={paragraphFirstWordIds}
          selectedSegA={null}
          getColor={defaultColorForLevel}
          onSelectSegment={noop}
          onSelectGroup={noop}
          onDeleteGroup={noop}
        />
        <RequirednessConnectorOverlay
          connectors={poetryRequirednessConnectors}
          containerRef={containerRef}
          isHebrew={isHebrew}
        />
        <PoetryMarginOverlay
          balanceMarks={balanceMarks}
          symmetryMarks={symmetryMarks}
          containerRef={containerRef}
          paragraphFirstWordIds={paragraphFirstWordIds}
          editing={false}
          activePrinciple=""
          pendingAnchor={null}
          openNotationId={null}
          onOpenNotation={noop}
        />

        {verseKeys.map((vk, idx) => {
          const verseWords = verseGroups.get(vk)!;
          const verseNum = verseWords[0].verse;
          const verseChapter = verseWords[0].chapter;
          const isFirstOfChapter = idx === 0 || verseGroups.get(verseKeys[idx - 1])![0].chapter !== verseChapter;
          const allWordIds = words.map((w) => w.wordId);
          const firstWordIdx = allWordIds.indexOf(verseWords[0].wordId);
          const prevVerseLastWordId = firstWordIdx > 0 ? words[firstWordIdx - 1].wordId : null;
          const lastWordIdx = allWordIds.indexOf(verseWords[verseWords.length - 1].wordId);
          const nextVerseFirstWordId = lastWordIdx < words.length - 1 ? words[lastWordIdx + 1].wordId : null;

          // In a single-chapter view, filter by verse only — translationFootnoteData
          // is already fetched per chapter, so a redundant chapter check would
          // silently drop footnotes whose stored chapter number doesn't exactly
          // match the word's chapter (can happen with standalone-chapter USFM
          // imports). A multi-chapter passage has to match the chapter too.
          const verseFootnotes = translationFootnoteData
            ? Object.values(translationFootnoteData).flat().filter(
                (fn) => fn.verse === verseNum && (!isMultiChapter || fn.chapter === verseChapter)
              )
            : [];

          return (
            <div key={vk}>
            {isMultiChapter && isFirstOfChapter && (
              <h2
                className="text-xs font-semibold uppercase tracking-widest mb-3 pb-1 border-b"
                style={{
                  color: "var(--accent)",
                  borderColor: "var(--border)",
                  fontFamily: "Georgia, 'Times New Roman', serif",
                }}
              >
                Chapter {verseChapter}
              </h2>
            )}
            <VerseDisplay
              verseNum={verseNum}
              words={verseWords}
              displayMode={displayMode}
              interlinearSubMode={interlinearSubMode}
              constituentLabelMap={constituentLabelMap}
              constituentGroupMap={constituentGroupMap}
              transliterationFormatMap={transliterationFormatMap}
              datasetEntryMap={datasetEntryMap}
              datasetGroupMap={datasetGroupMap}
              datasetLabelColors={datasetLabelColors}
              datasetDirection={datasetDirection}
              grammarFilter={grammarFilter}
              colorRules={colorRules}
              onSelectWord={noopWord}
              selectedWordId={null}
              isHebrew={isHebrew}
              showTooltips={false}
              translationTexts={translationVerseMap.get(vk) ?? []}
              useLinguisticTerms={false}
              paragraphBreakIds={paragraphBreakIds}
              editingParagraphs={false}
              horizontalLineIds={emptyStringSet}
              editingHorizontalLines={false}
              characterRefMap={characterRefMap}
              characterMap={characterMap}
              wordSpeechMap={wordSpeechMap}
              prevVerseLastWordId={prevVerseLastWordId}
              nextVerseFirstWordId={nextVerseFirstWordId}
              editingRefs={false}
              editingSpeech={false}
              activeCharId={null}
              speechRangeStartWordId={null}
              book={book}
              chapter={verseChapter}
              onSelectTranslationWord={noop}
              onToggleTranslationParagraphBreak={noop}
              onToggleTranslationHorizontalLine={noop}
              highlightCharIds={new Set()}
              onDeleteSpeechSection={noop}
              wordTagRefMap={wordTagRefMap}
              wordTagMap={wordTagMap}
              editingWordTags={false}
              highlightWordTagIds={allWordTagIds}
              lineIndentMap={lineIndentMap}
              translationIndentMap={tvLineIndentMap}
              wordToParaStart={wordToParaStart}
              editingIndents={false}
              onSetSegmentIndent={noop}
              wordFormattingMap={wordFormattingMap}
              editingFormatting={false}
              sceneBreakMap={sceneBreakMap}
              editingScenes={false}
              annotationsBySegment={annotationsBySegment}
              themeColorsByLabel={themeColorsByLabel}
              editingAnnotations={false}
              annotRangeStartWordId={null}
              annotRangeEndWordId={null}
              showAnnotationCol={lineAnnotations.length > 0}
              rstSourcePad={Math.max(rstRelations.length > 0 || tvRstRelations ? 48 : 0, lineGroups.length > 0 ? 32 : 0)}
              lineSpacingMap={lineSpacingMap}
              compactVerseSpacing
              translationFootnotes={verseFootnotes}
              showPoetryCol={symmetryMarks.length > 0 || balanceMarks.length > 0}
              poetryWordMarkMap={poetryWordMarkMap}
              poetryRequirednessUnderlineSet={poetryRequirednessUnderlineSet}
              poetryRequirednessUnderlineRangesByAbbr={poetryRequirednessUnderlineRangesByAbbr}
              poetryClosureWeakSet={poetryClosureWeakSet}
              poetryClosureWeakRangesByAbbr={poetryClosureWeakRangesByAbbr}
              poetryClosureCompleteSet={poetryClosureCompleteSet}
              poetryClosureCompleteStartIds={poetryClosureCompleteStartIds}
              similarityMarkByWord={similarityMarkByWord}
              hideSourceText={hideSourceText}
              segmentTranslationAbbr={segmentTranslation?.abbreviation ?? null}
            />
            </div>
          );
        })}
      </div>
    </div>
  );
}
