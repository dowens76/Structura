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
}

export default function ExportTextView({
  words,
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
  wordArrows,
  lineAnnotations,
  rstRelations,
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
}: Props) {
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
    const posMap = new Map(words.map((w, i) => [w.wordId, i]));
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
      for (let i = si; i <= ei; i++) {
        const wid = words[i].wordId;
        const arr = result.get(wid);
        if (arr) arr.push(section);
        else result.set(wid, [section]);
      }
    }
    return result;
  }, [words, speechSections]);

  const wordTagMap = useMemo(
    () => new Map(wordTags.map((t) => [t.id, t])),
    [wordTags]
  );

  const wordTagRefMap = useMemo(
    () => new Map(wordTagRefs.map((r) => [r.wordId, r])),
    [wordTagRefs]
  );

  const lineIndentMap = useMemo(
    () => new Map(lineIndents.map((li) => [li.wordId, li.indentLevel])),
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

  // First word of every paragraph segment — needed by RstRelationOverlay
  const paragraphFirstWordIds = useMemo(() => {
    if (!words.length) return [];
    return words
      .filter((w, i) =>
        i === 0 ||
        paragraphBreakIds.has(w.wordId) ||
        words[i - 1].verse !== w.verse
      )
      .map((w) => w.wordId);
  }, [words, paragraphBreakIds]);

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
    const segIds = paragraphFirstWordIds;
    const posMap = new Map(segIds.map((id, i) => [id, i]));
    const map = new Map<string, SegAnnotationEntry[]>();
    for (const ann of lineAnnotations) {
      const startPos = posMap.get(ann.startWordId) ?? -1;
      const endPos   = posMap.get(ann.endWordId)   ?? -1;
      if (startPos < 0) continue;
      const lo = startPos;
      const hi = endPos >= 0 ? Math.max(startPos, endPos) : startPos;
      for (let i = lo; i <= hi; i++) {
        const segId = segIds[i];
        if (!map.has(segId)) map.set(segId, []);
        map.get(segId)!.push({ annotation: ann, isStart: i === lo, isEnd: i === hi });
      }
    }
    return map;
  }, [lineAnnotations, paragraphFirstWordIds]);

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
  const verseGroups = useMemo(() => {
    const map = new Map<number, Word[]>();
    for (const w of words) {
      if (!map.has(w.verse)) map.set(w.verse, []);
      map.get(w.verse)!.push(w);
    }
    return map;
  }, [words]);

  const verseNums = useMemo(
    () => [...verseGroups.keys()].sort((a, b) => a - b),
    [verseGroups]
  );

  // ── Translation text entries per verse ──────────────────────────────────
  // availableTranslations is already filtered to the active set by the server
  // page (via the ?t= query param written by NavLinks / PassageExportLink).
  const translationVerseMap = useMemo(() => {
    const map = new Map<number, TranslationTextEntry[]>();
    for (const t of availableTranslations) {
      const verses = translationVerseData[t.id] ?? [];
      for (const v of verses) {
        if (!map.has(v.verse)) map.set(v.verse, []);
        map.get(v.verse)!.push({ abbr: t.abbreviation, text: v.text, translationId: t.id, language: t.language });
      }
    }
    return map;
  }, [availableTranslations, translationVerseData]);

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
      <div ref={containerRef} className="relative px-6 py-6 max-w-4xl mx-auto" data-png-crop-to="true">
        <RstRelationOverlay
          relations={rstRelations}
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

        {verseNums.map((verseNum) => {
          const verseWords = verseGroups.get(verseNum)!;
          const allWordIds = words.map((w) => w.wordId);
          const firstWordIdx = allWordIds.indexOf(verseWords[0].wordId);
          const prevVerseLastWordId = firstWordIdx > 0 ? words[firstWordIdx - 1].wordId : null;
          const lastWordIdx = allWordIds.indexOf(verseWords[verseWords.length - 1].wordId);
          const nextVerseFirstWordId = lastWordIdx < words.length - 1 ? words[lastWordIdx + 1].wordId : null;

          // Filter by verse only — translationFootnoteData is already keyed/fetched
          // per chapter, so a redundant chapter check would silently drop footnotes
          // whose stored chapter number doesn't exactly match the word's chapter
          // (can happen with standalone-chapter USFM imports).
          const verseFootnotes = translationFootnoteData
            ? Object.values(translationFootnoteData).flat().filter(
                (fn) => fn.verse === verseNum
              )
            : [];

          return (
            <VerseDisplay
              key={verseNum}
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
              translationTexts={translationVerseMap.get(verseNum) ?? []}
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
              chapter={chapter}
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
              rstSourcePad={Math.max(rstRelations.length > 0 ? 48 : 0, lineGroups.length > 0 ? 32 : 0)}
              lineSpacingMap={lineSpacingMap}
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
            />
          );
        })}
      </div>
    </div>
  );
}
