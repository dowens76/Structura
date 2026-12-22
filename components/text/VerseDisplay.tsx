"use client";

import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import type { Word, CharacterRef, Character, SpeechSection, WordTag, WordTagRef, LineAnnotation, PoetryNotation, TranslationFootnote } from "@/lib/db/schema";
import { POETRY_COLORS } from "@/lib/poetry/constants";
import { renderClickableGraphemes, renderGraphemesWithSimilarityHighlight } from "@/lib/poetry/graphemeRender";
import PoetryNotePopover from "./PoetryNotePopover";
import SimilarityNotePopover from "./SimilarityNotePopover";
import PoetryArrowIcon from "./PoetryArrowIcon";
import IntertextualWebIcon from "./IntertextualWebIcon";
import { renderUsfmText } from "@/lib/utils/usfm-renderer";
import type { DisplayMode, GrammarFilterState, TranslationTextEntry, InterlinearSubMode } from "@/lib/morphology/types";
import type { ColorRule } from "@/lib/morphology/colorRules";
import { PLOT_ELEMENTS, ANNOTATION_PALETTE, LEGACY_PLOT_LABEL_ALIASES, getPlotElement, badgeTextColor, isOffArcPlotLabel } from "@/lib/utils/annotations";
import { usePlotLabelColors } from "@/lib/hooks/usePlotLabelColors";
import { resolvedDatasetColor } from "@/lib/utils/datasetColors";
import { encodeUsfmTokens, decodeUsfmToken, tokenizeTranslationText, translationSegmentStarts, TEXT_COLOR_EXCLUDED_PUNCTUATION } from "@/lib/utils/translationTokens";
import { wordFallsInPassageRange } from "@/lib/utils/passageRange";
import { analyzeHebrewLine } from "@/lib/phonology/hebrew-syllables";

/** Width of the hanging-indent space (px). RST lines are drawn inside this space. */
const HANG_PX = 32;

/**
 * OSIS codes for books that contain exactly one chapter.
 * Section-heading range labels omit the chapter number for these books
 * (there is only ever one chapter, so it adds no information).
 */
const SINGLE_CHAPTER_BOOKS = new Set(["Obad", "Phlm", "2John", "3John", "Jude"]);

/** Hebrew Unicode ranges: basic Hebrew block + presentation forms A. */
const HEBREW_RE = /[֐-׿יִ-ﭏ]+/g;

/**
 * Renders footnote content with inline Hebrew text displayed using Ezra SIL.
 * Non-Hebrew runs stay italic (inherited); Hebrew runs switch to upright Ezra SIL
 * with unicode-bidi:embed so they flow naturally inside an LTR sentence.
 */
function renderFootnoteContent(text: string): React.ReactNode {
  if (!text) return null;
  const parts: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  HEBREW_RE.lastIndex = 0;
  while ((m = HEBREW_RE.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(
      <span
        key={m.index}
        style={{
          fontFamily: '"Ezra SIL", "SBL Hebrew", serif',
          fontStyle: "normal",
          fontSize: "1.25em",
          lineHeight: 1,
          direction: "rtl",
          unicodeBidi: "embed",
          display: "inline-block",
        }}
      >
        {m[0]}
      </span>
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length === 1 ? parts[0] : <>{parts}</>;
}

/** Split a translation token into leading punctuation, core word text, and trailing
 *  punctuation so that only the core is wrapped in the styled/clickable span. */
const LEADING_PUNCT = /^["""''\u2018\u2019\u201C\u201D.,:;?·\u00B7\u2014]+/;
const TRAILING_PUNCT = /["""''\u2018\u2019\u201C\u201D.,:;?·\u00B7\u2014]+$/;
function splitTokenPunctuation(token: string): { leading: string; core: string; trailing: string } {
  const leading = token.match(LEADING_PUNCT)?.[0] ?? "";
  const rest = token.slice(leading.length);
  const trailing = rest.match(TRAILING_PUNCT)?.[0] ?? "";
  return { leading, core: rest.slice(0, rest.length - trailing.length), trailing };
}

import { CommunicativeFunctionPicker, getCommFunctionLeafLabel, useCommFunctionCustoms } from "./CommunicativeFunctionPicker";
import WordToken from "./WordToken";
import TranslationDatasetLabel from "./TranslationDatasetLabel";
import ParseTooltip from "./ParseTooltip";
import { useTranslation } from "@/lib/i18n/LocaleContext";

/** Localized name of a plot element; stored labels stay English. */
function plotName(t: (key: string) => string, label: string): string {
  const full = LEGACY_PLOT_LABEL_ALIASES[label] ?? label;
  const key = `plotElements.${full}`;
  const s = t(key);
  // Legacy abbreviations stay as stored unless the locale actually translates them.
  return s === key || (full !== label && s === full) ? label : s;
}

/**
 * Renders a single LXX word token in the translation column with the same
 * hover-tooltip behavior as source-text WordToken instances. Kept as its own
 * component (rather than inlined in the render loop) because it needs its
 * own hover state per word.
 */
interface LxxWordSpanProps {
  word: Word;
  wordId: string;
  style: React.CSSProperties;
  className?: string;
  isRangeStart?: boolean;
  onClick?: React.MouseEventHandler<HTMLSpanElement>;
  showTooltip: boolean;
  useLinguisticTerms: boolean;
}
function LxxWordSpan({ word, wordId, style, className, isRangeStart, onClick, showTooltip, useLinguisticTerms }: LxxWordSpanProps) {
  const [hovering, setHovering] = useState(false);
  const [tooltipBelow, setTooltipBelow] = useState(false);
  const wordRef = useRef<HTMLSpanElement>(null);

  function handleMouseEnter() {
    if (wordRef.current) {
      const rect = wordRef.current.getBoundingClientRect();
      setTooltipBelow(rect.top < 350);
    }
    setHovering(true);
  }

  return (
    <span
      ref={wordRef}
      style={style}
      className={className}
      data-word-id={wordId}
      data-range-start={isRangeStart ? "true" : undefined}
      onClick={onClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={() => setHovering(false)}
    >
      {word.surfaceText.replace(/\//g, "")}
      {showTooltip && hovering && (
        <ParseTooltip word={word} flipped={tooltipBelow} useLinguisticTerms={useLinguisticTerms} />
      )}
    </span>
  );
}

interface VerseDisplayProps {
  verseNum: number;
  words: Word[];
  displayMode: DisplayMode;
  grammarFilter: GrammarFilterState;
  colorRules: ColorRule[];
  onSelectWord: (word: Word, shiftHeld?: boolean) => void;
  selectedWordId: string | null;
  isHebrew: boolean;
  showTooltips: boolean;
  translationTexts: TranslationTextEntry[];
  /** True only for the very first verse rendered in the whole passage — shows
   *  the "ABBR | ABBR" translation-column header once there instead of
   *  repeating each translation's abbreviation on every verse. */
  isFirstVerseOfPassage?: boolean;
  useLinguisticTerms: boolean;
  paragraphBreakIds: Set<string>;
  editingParagraphs: boolean;
  horizontalLineIds: Set<string>;
  editingHorizontalLines: boolean;
  // Character tagging
  characterRefMap: Map<string, CharacterRef>;
  characterMap: Map<number, Character>;
  wordSpeechMap: Map<string, SpeechSection[]>;
  // Synoptic word-level comparison marking — arbitrary word-range background
  // tint, independent of paragraph segments (see ChapterDisplay.tsx).
  synopticWordMarkColorMap?: Map<string, string>;
  editingWordCompare?: boolean;
  wordCompareRangeStartWordId?: string | null;
  /** When true, the verse-number label column narrows from 5rem to a tight
   *  ~3ch (enough for a 2-3 digit verse number plus a 1-2 character gap
   *  before the text) — used by SynopticView, where every pixel of a narrow
   *  column matters. Defaults to false (unchanged in the regular chapter/
   *  passage view). */
  compactVerseLabels?: boolean;
  /** When true, the gaps between verses and paragraphs shrink by ~60%
   *  (mb-4→mb-1.5, mt-5→mt-2, pt/pb-4→pt/pb-1.5, mt-4→mt-1.5) — used by the
   *  passage export, where the screen spacing wastes a lot of paper. */
  compactVerseSpacing?: boolean;
  prevVerseLastWordId: string | null;
  nextVerseFirstWordId: string | null;
  editingRefs: boolean;
  editingSpeech: boolean;
  activeCharId: number | null;
  speechRangeStartWordId: string | null;
  tagRangeStartWordId?: string | null;
  // Translation word tagging
  book: string;
  chapter: number;
  onSelectTranslationWord: (wordId: string, abbr: string, shiftHeld?: boolean) => void;
  // Translation paragraph breaks
  onToggleTranslationParagraphBreak: (wordId: string, abbr: string) => void;
  // Translation horizontal lines
  onToggleTranslationHorizontalLine: (wordId: string, abbr: string) => void;
  // Character highlight
  highlightCharIds: Set<number>;
  // Speech section delete (via × button) and reassign (via character badge)
  onDeleteSpeechSection: (sectionId: number) => void;
  onReassignSpeechSection?: (sectionId: number, newCharId: number) => void;
  // Word / concept tag highlighting
  wordTagRefMap: Map<string, WordTagRef>;
  wordTagMap: Map<number, WordTag>;
  // Verse-range bounds (by passage id) for clipping "passage"-scoped tags to
  // their actual start/end verse — see resolveTag() below.
  passageBoundsById?: Map<number, import("@/lib/utils/passageRange").PassageVerseRange>;
  editingWordTags: boolean;
  highlightWordTagIds: Set<number>;
  // True while a lemma-tag editor is armed to receive a word click (see WordTagPanel's
  // "↑ Text" picker). Word clicks should fill the lemma instead of applying the active tag.
  clusterPickingActive?: boolean;
  // Temporary search hit highlighting (word IDs in the current chapter)
  searchHits?: Set<string>;
  // Find-in-page highlighting
  findHits?: Set<string>;
  findFocusId?: string | null;
  // Paragraph indentation
  lineIndentMap: Map<string, number>;
  translationIndentMap?: Map<string, number>;
  indentsLinked?: boolean;
  wordToParaStart: Map<string, string>;
  editingIndents: boolean;
  onSetSegmentIndent: (paraStartWordId: string, level: number) => void;
  onSetSegmentTvIndent?: (paraStartWordId: string, level: number) => void;
  // Bold / italic / underline / color formatting
  wordFormattingMap?: Map<string, {
    isBold: boolean; isItalic: boolean; isUnderline: boolean; textColor: string | null;
    letterColors: Record<number, string> | null; letterBold: number[] | null; letterItalic: number[] | null; letterUnderline: number[] | null;
  }>;
  editingFormatting?: boolean;
  // Letter-level selection (translation text only) — while any of
  // editingBold/editingItalic/editingUnderline/editingTextColor is active,
  // translation words render as individually-clickable letters; a plain
  // click on any letter formats the whole word (same as before), while a
  // shift-click anchors/commits a letter range, per the click's own
  // e.shiftKey (not a separately-tracked held-key state, which is prone to
  // missing a keyup between two quick clicks).
  editingBold?: boolean;
  editingItalic?: boolean;
  editingUnderline?: boolean;
  editingTextColor?: boolean;
  letterFormatAnchor?: { wordId: string; graphemeIndex: number } | null;
  onFormattingGraphemeClick?: (wordId: string, graphemeIndex: number, textSource: string, coreText: string, shiftHeld: boolean) => void;
  // Text critical markup
  tcMarkMap?: Map<string, string>;
  editingTc?: boolean;
  onTcMarkWord?: (wordId: string, textSource: string) => void;
  // Interlinear sub-mode
  interlinearSubMode?: InterlinearSubMode;
  constituentLabelMap?: Map<string, string>;
  constituentGroupMap?: Map<string, string>;
  datasetEntryMap?: Map<string, string>;
  // Text direction for the active dataset's labels/inputs — explicit so it
  // doesn't silently inherit dir="rtl" from a Hebrew source-text ancestor.
  datasetDirection?: "ltr" | "rtl";
  transliterationFormatMap?: Map<string, string>;
  onSaveConstituentLabel?: (wordId: string, label: string | null) => void;
  onSaveDatasetEntry?: (wordId: string, value: string | null) => void;
  onSaveTransliterationFormat?: (wordId: string, format: string | null) => void;
  onLemmaClick?: (word: Word) => void;
  // Dataset word grouping
  datasetGroupMap?: Map<string, string>;
  datasetLabelColors?: Map<string, string>;
  datasetGroupingActive?: boolean;
  pendingGroupWordIds?: Set<string>;
  onToggleDatasetGroupMember?: (wordId: string) => void;
  // Source text visibility
  hideSourceText?: boolean;
  /** Translation-only workspaces: this translation's own paragraph breaks
   *  define the verse's rows (and their segment keys) instead of the hidden
   *  source text's. Row 0 keeps the verse's first source word id as its key;
   *  later rows are keyed by the translation token that starts them. */
  segmentTranslationAbbr?: string | null;
  // Translation text editing
  editingTranslation?: boolean;
  editingTranslationSource?: boolean;
  onUpdateTranslationVerse?: (abbr: string, book: string, chapter: number, verse: number, newText: string) => void;
  onCancelTranslationVerse?: (abbr: string, book: string, chapter: number, verse: number) => void;
  // Free-form arrows (applies to both source and translation words)
  editingArrows?: boolean;
  onSelectArrowWordById?: (wordId: string) => void;
  // Section breaks — multiple breaks per wordId (one per level), stacked in display
  sceneBreakMap?: Map<string, Array<{ heading: string | null; level: number; verse: number; outOfSequence: boolean; extendedThrough: number | null; thematic: boolean; thematicLetter: string | null; transitional: boolean }>>;
  editingScenes?: boolean;
  onToggleSceneBreak?: (wordId: string, level: number, verse: number) => void;
  onChangeSceneHeading?: (wordId: string, level: number, heading: string) => void;
  onUpdateSceneHeading?: (wordId: string, level: number, heading: string) => void;
  onUpdateSceneOutOfSequence?: (wordId: string, level: number, outOfSequence: boolean) => void;
  onUpdateSceneExtendedThrough?: (wordId: string, level: number, extendedThrough: number | null) => void;
  onUpdateSceneThematic?: (wordId: string, level: number, thematic: boolean, thematicLetter: string | null) => void;
  onUpdateSceneTransitional?: (wordId: string, level: number, transitional: boolean) => void;
  onChangeSceneBreakLevel?: (wordId: string, fromLevel: number, toLevel: number, verse: number) => void;
  // Precomputed verse ranges: key = `${wordId}:${level}` → { endChapter, endVerse }
  sectionRanges?: Map<string, { endChapter: number; endVerse: number }>;
  // Line annotations
  annotationsBySegment?: Map<string, { annotation: LineAnnotation; isStart: boolean; isEnd: boolean }[]>;
  themeColorsByLabel?: Map<string, string>;
  editingAnnotations?: boolean;
  annotRangeStartWordId?: string | null;
  annotRangeEndWordId?: string | null;
  editingAnnotationId?: number | null;
  onSetEditingAnnotationId?: (id: number | null) => void;
  onSelectAnnotationSegment?: (wordId: string, shiftHeld?: boolean) => void;
  onSaveAnnotation?: (data: { annotType: string; label: string; commFunction?: string | null; color: string; description: string | null; outOfSequence: boolean; transitional: boolean }) => Promise<string | null>;
  onCancelAnnotation?: () => void;
  onDeleteAnnotation?: (id: number) => void;
  onUpdateAnnotation?: (id: number, updates: { annotType?: string; label?: string; commFunction?: string | null; color?: string; description?: string | null; outOfSequence?: boolean; transitional?: boolean }) => void;
  onExpandAnnotationRange?: (id: number, direction: "expand-start" | "shrink-start" | "expand-end" | "shrink-end") => void;
  showAnnotationCol?: boolean;
  // Poetry notation (Gestalt: continuation/balance/requiredness/symmetry/similarity/closure)
  // Balance/Imbalance and Symmetry render entirely via PoetryMarginOverlay (a
  // sibling of this component) now — showPoetryCol just reserves this row's
  // spacer width for it; see renderPoetryColForSeg.
  showPoetryCol?: boolean;
  editingPoetryNotation?: boolean;
  /** The word currently pending as Requiredness (underline)'s range start (highlighted while awaiting the shift-click end). */
  requirednessRangeStart?: string | null;
  /** The word currently pending as Closure (weak)'s range start (highlighted,
   *  same outline as a range-start word tag/speech selection, while awaiting
   *  the shift-click that completes the range). */
  closureRangeStart?: string | null;
  /** The word currently anchoring Requiredness's resolved-range pick
   *  (highlighted the same way, while awaiting an optional shift-click to
   *  extend it into a phrase). */
  requirednessResolvingStart?: string | null;
  /** Word-anchored poetry click from a TRANSLATION token — wordId is a
   *  `tv:ABBR:...` id, segFirstWordId is the SOURCE line (paragraph segment)
   *  the translation row belongs to. Balance/Symmetry no longer react to this
   *  at all (both are picked entirely via PoetryMarginOverlay's anchor dots).
   *  tvSegFirstWordId, when supplied, is the translation's OWN line's first
   *  word id (`tv:ABBR:...`) — used for Closure (complete) so a mark created
   *  on translation text is anchored to and displays on that same text.
   *  shiftHeld drives Closure (weak)'s range picking: click the first word,
   *  shift-click the last. */
  onSelectPoetryWord?: (wordId: string, segFirstWordId: string, tvSegFirstWordId?: string, shiftHeld?: boolean) => void;
  /** Word-anchored marks (continuation ↓ / requiredness →), keyed by wordId. */
  poetryWordMarkMap?: Map<string, { continuation?: PoetryNotation; requiredness?: PoetryNotation }>;
  /** Words covered by a "requiredness — underline" range (gray underline), SOURCE text only. */
  poetryRequirednessUnderlineSet?: Set<string>;
  /** Requiredness-underline ranges anchored on translation text — same shape/purpose as poetryClosureWeakRangesByAbbr below. */
  poetryRequirednessUnderlineRangesByAbbr?: Map<string, { book: string; chapter: number; loKey: number; hiKey: number }[]>;
  /** Words covered by a "closure — weak" range (purple underline), SOURCE text only. */
  poetryClosureWeakSet?: Set<string>;
  /** Closure-weak ranges anchored on translation text, grouped by translation
   *  abbreviation — each range gives inclusive (verse, wordIndex) bounds,
   *  since translation text isn't tokenized until this component splits it
   *  (so a Set of member ids, as poetryClosureWeakSet uses, can't be
   *  precomputed by the caller). */
  poetryClosureWeakRangesByAbbr?: Map<string, { book: string; chapter: number; loKey: number; hiKey: number }[]>;
  /** Words that are the LAST word of a "closure — complete" line (purple end bar), SOURCE text only. */
  poetryClosureCompleteSet?: Set<string>;
  /** Raw startWordId of every "closure — complete" mark (source or
   *  translation). Translation rendering can't precompute its own segment's
   *  LAST word here (see poetryClosureWeakRangesByAbbr) — instead it checks
   *  whether ITS OWN segment's first word id is in this set. */
  poetryClosureCompleteStartIds?: Set<string>;
  /** Saved Similarity marks touching a word (read mode), with the local grapheme range for that word. */
  similarityMarkByWord?: Map<string, { mark: PoetryNotation; startIdx: number; endIdx: number }>;
  /** Toggle: shows a small note-indicator badge on any word anchoring a
   *  Poetry Notation mark that has a note — works in read mode too. */
  showPoetryNotes?: boolean;
  /** Every mark with a note, keyed by its startWordId. */
  poetryNoteMap?: Map<string, string>;
  /** True only while editing AND the "similarity" sub-tool is active. */
  editingPoetrySimilarity?: boolean;
  pendingSimilarityAnchor?: { wordId: string; graphemeIndex: number } | null;
  onGraphemeClick?: (wordId: string, graphemeIndex: number, shiftHeld: boolean, segFirstWordId: string) => void;
  onClickSimilarityMark?: (markId: number) => void;
  /** The id of the poetry-notation mark currently open for note-editing (word/letter-anchored marks only). */
  openPoetryNoteMarkByWord?: Map<string, PoetryNotation>;
  onSavePoetryNote?: (id: number, note: string | null) => void;
  onDeletePoetryMark?: (id: number) => void;
  onClosePoetryNote?: () => void;
  /** Requiredness ("arrow") only — starts/cancels picking the mark's
   *  resolved word/phrase, from the note popover's button. */
  onSelectRequirednessResolving?: (mark: PoetryNotation) => void;
  /** Similarity only — the open mark's full current group (or just itself,
   *  ungrouped), keyed the same way as openPoetryNoteMarkByWord. Drives
   *  SimilarityNotePopover instead of the shared PoetryNotePopover. */
  openPoetryNoteGroupMembersByWord?: Map<string, PoetryNotation[]>;
  /** Similarity only — true when the open mark's group is missing a
   *  connecting arrow somewhere along its chain (e.g. manually deleted via
   *  the Word Arrow tool). Drives SimilarityNotePopover's "Restore arrow". */
  openPoetryNoteHasMissingArrowByWord?: Map<string, boolean>;
  /** "Add word" — starts (or resumes) a Similarity group from its popover. */
  onAddWordToSimilarityGroup?: (mark: PoetryNotation) => void;
  /** Saves a Similarity group's shared note and auto-draws any missing
   *  connecting arrows between its members. */
  onSaveSimilarityGroup?: (mark: PoetryNotation, note: string | null) => void;
  /** Deletes just one word/range from a Similarity group (not the whole group). */
  onDeleteSimilarityWord?: (mark: PoetryNotation) => void;
  /** Redraws any missing connecting arrow(s) in the open mark's group. */
  onRestoreSimilarityArrows?: (mark: PoetryNotation) => void;
  showAtnachBreaks?: boolean;
  /** Shows a stresses/syllables count column, aligned past the end of the
   *  Hebrew text, for each poetic line (paragraph-break-defined segment). */
  showSyllableStress?: boolean;
  /** Reader-supplied overrides for the heuristic stress/syllable counts,
   *  keyed by the line's (paragraph segment's) first wordId. A line absent
   *  from the map falls back to the computed heuristic count. */
  syllableStressOverrideMap?: Map<string, { stresses: number; syllables: number }>;
  /** When true, the stress/syllable column becomes editable — each number
   *  can be typed directly; changes save on blur. */
  editingSyllableStress?: boolean;
  onSetSyllableStressOverride?: (segWordId: string, stresses: number, syllables: number) => void;
  onResetSyllableStressOverride?: (segWordId: string) => void;
  showVowels?: boolean;
  showCantillation?: boolean;
  /** Called when the user clicks a verse-number label; used to scroll the notes pane */
  onVerseClick?: (verseNum: number) => void;
  /** True when this verse has at least one intertextual connection — shows a
   *  small web icon under the verse-number label. */
  hasIntertextualLink?: boolean;
  /** Called when the user clicks the intertextual web icon under the verse
   *  number; scopes the Intertextual Links pane to this verse. */
  onOpenIntertextual?: (verseNum: number) => void;
  /** Extra gap (px) inserted between the verse-label column and the source-text column
   *  so that RST tree arrows don't overlap the verse number. */
  rstSourcePad?: number;
  /** Per-line vertical-spacing override (px), keyed by a paragraph segment's
   *  first wordId — set by computeLineSpacing() when that line's gap from the
   *  previous line is tightened by a shared line-group bracket. Lines absent
   *  from the map keep the normal mt-1 / mt-5 spacing. */
  lineSpacingMap?: Map<string, number>;
  /** When true, doubles font sizes for section headings and annotation labels */
  presentationMode?: boolean;
  /** Footnotes/cross-references attached to this verse (from USFM import or manual entry). */
  translationFootnotes?: TranslationFootnote[];
  /** Called when the user deletes a footnote from the verse. */
  onDeleteFootnote?: (translationId: number, footnoteId: number) => void;
  /** Called when the user clicks the edit button on a footnote. */
  onEditFootnote?: (fn: TranslationFootnote) => void;
  /** When true, the × delete button is shown on footnote chips. */
  editingFootnotes?: boolean;
  /**
   * When set, this verse is in anchor-placement mode for the given footnote.
   * Translation text words become clickable targets; clicking places the anchor.
   */
  anchorMoveFootnote?: { id: number; translationId: number; verse: number; abbr: string };
  /** Called when the user clicks a word to place the footnote anchor. */
  onMoveFootnoteAnchor?: (footnoteId: number, wordIndex: number) => void;
  /** True when at least one translation is active, even if this verse has no text yet.
   *  Used to keep the two-column layout visible and show a "start translating" hint. */
  hasActiveTranslations?: boolean;
  /**
   * When > 0 the active translation(s) use KJV-style verse numbering that is
   * offset from the MT by this many verses (Psalm superscriptions).
   * E.g. offset=1 means MT verse 2 = translation verse 1.
   * Used to display the translation verse number in brackets below the MT
   * verse number, and to suppress the "Enable editing to translate" placeholder
   * on superscription-only verses (where no translation text is expected).
   */
  translationVerseOffset?: number;
  /**
   * When set, returns a KJV cross-chapter reference label for a given MT verse
   * number, e.g. "1:17" for MT Jonah 2:1.  Takes precedence over
   * `translationVerseOffset` for the bracketed-label display.
   * Used for Jonah ch2, Joel ch3-4, Malachi ch3 tail.
   */
  translationVerseLabelFn?: (verseNum: number) => string | null;
}

// ── Annotation sub-components ────────────────────────────────────────────────
// Defined at module level so React can track identity between renders.

/**
 * 20-swatch colour picker for Theme and Desc annotations.
 * Uses onMouseDown + preventDefault so clicking a swatch never blurs an active
 * text input (preventing premature commitEdit calls in AnnotBadge editing mode).
 * When `locked` is true, shows only the current colour with a t("verse.matchesLabel") hint.
 */
function ColorPalette({
  value,
  onChange,
  locked,
}: {
  value: string;
  onChange: (color: string) => void;
  locked?: boolean;
}) {
  const { t } = useTranslation();
  if (locked) {
    return (
      <div className="flex items-center gap-1.5">
        <div
          className="w-4 h-4 rounded shrink-0"
          style={{ backgroundColor: value }}
          title={`Color locked to label: ${value}`}
        />
        <span className="text-[9px] text-stone-400 dark:text-stone-500">{t("verse.matchesLabel")}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-[3px]">
      {ANNOTATION_PALETTE.map((c) => (
        <button
          key={c}
          type="button"
          onMouseDown={(e) => { e.preventDefault(); onChange(c); }}
          style={{
            backgroundColor: c,
            width: 16,
            height: 16,
            borderRadius: 3,
            outline: value === c ? "2px solid white" : "none",
            outlineOffset: 1,
            boxShadow: value === c ? `0 0 0 2px ${c}` : "none",
            flexShrink: 0,
          }}
          title={c}
        />
      ))}
    </div>
  );
}

/** Per-letter formatting overrides for one word — color plus the boolean bold/italic/underline maps. */
interface LetterFormatting {
  letterColors: Record<number, string> | null;
  letterBold: number[] | null;
  letterItalic: number[] | null;
  letterUnderline: number[] | null;
}

/** Builds the inline style for one grapheme from its letter-level overrides, or null if none apply. */
function letterFormattingStyle(idx: number, fmt: LetterFormatting): React.CSSProperties | null {
  const style: React.CSSProperties = {};
  const color = fmt.letterColors?.[idx];
  if (color) style.color = color;
  if (fmt.letterBold?.includes(idx)) style.fontWeight = "bold";
  if (fmt.letterItalic?.includes(idx)) style.fontStyle = "italic";
  if (fmt.letterUnderline?.includes(idx)) style.textDecoration = "underline";
  return Object.keys(style).length > 0 ? style : null;
}

/**
 * Read-mode rendering of a translation word carrying per-letter formatting
 * overrides (color/bold/italic/underline) — wraps each overridden grapheme in
 * its own inline-style span, leaving other graphemes as plain text
 * (inheriting the word's own style, if any).
 */
function renderGraphemesWithLetterFormatting(
  text: string,
  language: string,
  fmt: LetterFormatting
): React.ReactNode {
  const segmenter = new Intl.Segmenter(language === "hebrew" ? "he" : "en", { granularity: "grapheme" });
  const clusters = [...segmenter.segment(text)].map((s) => s.segment);
  return clusters.map((cluster, i) => {
    if (TEXT_COLOR_EXCLUDED_PUNCTUATION.test(cluster)) return cluster;
    const style = letterFormattingStyle(i, fmt);
    return style ? <span key={i} style={style}>{cluster}</span> : cluster;
  });
}

/**
 * Letter-selection edit mode (shared by bold/italic/underline/color, whichever
 * are currently active): same clickable-grapheme spans as
 * renderClickableGraphemes, but also reflects any already-applied per-letter
 * formatting inline — so a format picked mid-selection (while Shift is still
 * held for a further range) shows immediately instead of only appearing
 * after Shift is released.
 */
function renderClickableGraphemesWithFormatting(
  text: string,
  wordId: string,
  language: string,
  pendingIdx: number | null,
  fmt: LetterFormatting,
  onClick: (wordId: string, graphemeIndex: number, shiftHeld: boolean) => void
): React.ReactNode {
  const segmenter = new Intl.Segmenter(language === "hebrew" ? "he" : "en", { granularity: "grapheme" });
  const clusters = [...segmenter.segment(text)].map((s) => s.segment);
  return clusters.map((cluster, i) => {
    // Punctuation is never a valid selection target — render it as plain,
    // non-interactive text so it can't become an anchor/endpoint and never
    // gets formatted, even when it falls between two selected letters. (A
    // click here still bubbles up to the word's own click handler, so it
    // behaves like clicking anywhere else in the word.)
    if (TEXT_COLOR_EXCLUDED_PUNCTUATION.test(cluster)) {
      return <span key={i}>{cluster}</span>;
    }
    const letterStyle = letterFormattingStyle(i, fmt);
    return (
      <span
        key={i}
        data-grapheme-idx={i}
        className={[
          "cursor-pointer rounded-sm",
          pendingIdx === i
            ? "outline outline-2"
            : "hover:bg-yellow-200/60 dark:hover:bg-yellow-800/40",
        ].join(" ")}
        style={{
          ...(letterStyle ?? {}),
          ...(pendingIdx === i ? { outlineColor: POETRY_COLORS.similarity, backgroundColor: `${POETRY_COLORS.similarity}55` } : {}),
        }}
        onClick={(e) => { e.stopPropagation(); onClick(wordId, i, e.shiftKey); }}
      >
        {cluster}
      </span>
    );
  });
}

/** Interface scale for presentation mode — matches the label column's
 *  w-48 → w-72 widening so the clause-label editor and creation form grow by
 *  the same proportion as the column they sit in. */
const PRESENTATION_UI_SCALE = 1.5;

/** Displays one annotation at a segment — full badge at start, continuation bar at middle/end. */
function toSubscript(n: number): string {
  return String(n).split("").map((c) => "₀₁₂₃₄₅₆₇₈₉"[parseInt(c)]).join("");
}

function AnnotBadge({
  annotation,
  isStart,
  isEnd,
  editingAnnotations,
  isEditing,
  onSetEditing,
  presentationMode,
  thematicSubscript,
  themeColorsByLabel,
  onDelete,
  onUpdate,
  onAdjustRange,
}: {
  annotation: LineAnnotation;
  isStart: boolean;
  isEnd: boolean;
  editingAnnotations: boolean;
  isEditing: boolean;
  onSetEditing: (v: boolean) => void;
  presentationMode?: boolean;
  thematicSubscript?: number;
  themeColorsByLabel?: Map<string, string>;
  onDelete?: (id: number) => void;
  onUpdate?: (id: number, updates: { annotType?: string; label?: string; commFunction?: string | null; description?: string | null; color?: string; outOfSequence?: boolean; transitional?: boolean }) => void;
  onAdjustRange?: (id: number, direction: "expand-start" | "shrink-start" | "expand-end" | "shrink-end") => void;
}) {
  const { t } = useTranslation();
  const { entries: customCommFunctions } = useCommFunctionCustoms();
  const { plotColor } = usePlotLabelColors();
  const [draftDesc, setDraftDesc] = useState(annotation.description ?? "");
  const [draftColor, setDraftColor] = useState(annotation.color);
  const [draftOos, setDraftOos] = useState(annotation.outOfSequence ?? false);
  const [draftTransitional, setDraftTransitional] = useState(annotation.transitional ?? false);
  // Annotation type is editable in-place; changing it swaps which per-type
  // label control (plot element / theme letter / comm-function-as-label) is shown.
  const [draftAnnotType, setDraftAnnotType] = useState<"plot" | "theme" | "desc">(
    (annotation.annotType as "plot" | "theme" | "desc") ?? "plot"
  );
  const [draftPlotLabel, setDraftPlotLabel] = useState(
    annotation.annotType === "plot" ? annotation.label : PLOT_ELEMENTS[0].label
  );
  const [draftThemeLabel, setDraftThemeLabel] = useState(
    annotation.annotType === "theme" ? annotation.label : "A"
  );
  // Communicative function: for "desc" annotations it's stored in `label`; for
  // "theme" annotations `label` already holds the theme letter, so it's stored
  // in the separate `commFunction` column instead.
  const [draftCommFunction, setDraftCommFunction] = useState(
    annotation.annotType === "desc" ? (annotation.label ?? "")
    : annotation.annotType === "theme" ? (annotation.commFunction ?? "")
    : ""
  );

  // Keep drafts in sync if annotation is updated externally
  useEffect(() => { setDraftDesc(annotation.description ?? ""); }, [annotation.description]);
  useEffect(() => { setDraftColor(annotation.color); }, [annotation.color]);
  useEffect(() => { setDraftOos(annotation.outOfSequence ?? false); }, [annotation.outOfSequence]);
  useEffect(() => { setDraftTransitional(annotation.transitional ?? false); }, [annotation.transitional]);
  useEffect(() => {
    setDraftAnnotType((annotation.annotType as "plot" | "theme" | "desc") ?? "plot");
    if (annotation.annotType === "plot") setDraftPlotLabel(annotation.label);
    if (annotation.annotType === "theme") setDraftThemeLabel(annotation.label);
  }, [annotation.annotType, annotation.label]);
  useEffect(() => {
    if (annotation.annotType === "desc") setDraftCommFunction(annotation.label ?? "");
    else if (annotation.annotType === "theme") setDraftCommFunction(annotation.commFunction ?? "");
  }, [annotation.label, annotation.commFunction, annotation.annotType]);

  /** Type tabs switch which label control is active; snap the colour to a
   *  sensible default for the newly selected type (mirrors AnnotCreationForm). */
  function handleTypeChange(next: "plot" | "theme" | "desc") {
    setDraftAnnotType(next);
    if (next === "plot") setDraftColor(plotColor(draftPlotLabel) ?? draftColor);
    else if (next === "theme") setDraftColor(themeColorsByLabel?.get(draftThemeLabel) ?? draftColor);
  }

  /** Discard all pending edits, reverting every draft field to the saved annotation. */
  function resetDrafts() {
    setDraftDesc(annotation.description ?? "");
    setDraftColor(annotation.color);
    setDraftOos(annotation.outOfSequence ?? false);
    setDraftTransitional(annotation.transitional ?? false);
    setDraftAnnotType((annotation.annotType as "plot" | "theme" | "desc") ?? "plot");
    setDraftPlotLabel(annotation.annotType === "plot" ? annotation.label : PLOT_ELEMENTS[0].label);
    setDraftThemeLabel(annotation.annotType === "theme" ? annotation.label : "A");
    setDraftCommFunction(
      annotation.annotType === "desc" ? (annotation.label ?? "")
      : annotation.annotType === "theme" ? (annotation.commFunction ?? "")
      : ""
    );
  }

  // Safety net: if the editor is closed by something other than the explicit
  // commit paths below (e.g. the annotation-editing toolbar toggle being
  // switched off while this badge is mid-edit), still persist any pending
  // change instead of silently discarding it. A no-op cancel via the t("verse.cancel")
  // button first resets every draft to match `annotation`, so this finds no
  // diff and stays a true cancel in that case.
  //
  // isStart-only: a multi-segment annotation renders one AnnotBadge per
  // segment, and `isEditing` is the same annotation-id-keyed boolean for all
  // of them — but only the isStart instance has editable draft state (the
  // continuation instances return early below, before ever rendering an
  // editor, so their drafts stay frozen at mount-time values). Without this
  // guard, saving the isStart instance flips `isEditing` false on every
  // sibling instance too, and each one's effect fires computeUpdates()
  // against its own stale, never-edited drafts — reverting the save that
  // just happened.
  const wasEditingRef = useRef(isEditing);
  useEffect(() => {
    if (isStart && wasEditingRef.current && !isEditing) {
      const updates = computeUpdates();
      if (Object.keys(updates).length > 0) onUpdate?.(annotation.id, updates);
    }
    wasEditingRef.current = isEditing;
  }, [isEditing, isStart]);

  // Commit on outside click. This is a real DOM-containment check rather
  // than a blur/relatedTarget one: WebKit (the engine behind the Tauri
  // desktop app) doesn't reliably populate `relatedTarget` on blur, which
  // used to make clicking inside a nested widget — e.g. opening the
  // communicative-function dropdown — read as "focus left the editor" and
  // save+close the whole dialog before the dropdown could open. Containment
  // checking sidesteps that: the dropdown (and its "manage categories"
  // modal) are still true DOM descendants of the container despite being
  // visually position:fixed, so clicks inside them never count as "outside".
  // isStart-only, same reason as the safety net above: a continuation
  // instance shares `isEditing` with the isStart instance but never renders
  // the editor JSX below, so `editorContainerRef` never attaches to
  // anything and stays null. Without this guard, `null?.contains(...)` is
  // always undefined/falsy, so every mousedown anywhere in the document —
  // including clicks inside the isStart instance's own editor — reads as
  // "outside" to the continuation instance and fires a premature, stale
  // commitEdit() on the very first click after opening the editor.
  const editorContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isStart || !isEditing) return;
    const onDown = (e: MouseEvent) => {
      if (!editorContainerRef.current?.contains(e.target as Node)) commitEdit();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [isEditing, isStart]);

  // ── Overflow spacer for multi-segment descriptions ───────────────────────
  // A multi-segment annotation's description is positioned absolutely (see
  // the render below) so it can flow down over its own continuation bands
  // without inflating the first row. When the text is longer than the whole
  // band, it would spill onto the next annotation's label. To prevent that,
  // the start instance measures how far the description extends past the
  // band's last segment and raises that continuation block's min-height
  // (data-annot-end) so its row grows just enough. The min-height is cleared
  // before measuring so the result is stable (no feedback loop); React never
  // manages minHeight on that element, so the inline value survives renders.
  const badgeOuterRef = useRef<HTMLDivElement>(null);
  const floatingDescRef = useRef<HTMLDivElement>(null);
  const hasFloatingDesc = isStart && !isEnd && !isEditing && !!annotation.description;
  useLayoutEffect(() => {
    if (!isStart || isEnd) return;
    const findEndBlock = (): HTMLElement | null => {
      const badge = badgeOuterRef.current;
      if (!badge) return null;
      const b = badge.getBoundingClientRect();
      let best: HTMLElement | null = null;
      let bestTop = Infinity;
      document.querySelectorAll<HTMLElement>(`[data-annot-end="${annotation.id}"]`).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (Math.abs(r.left - b.left) > 2 || r.top < b.top) return;
        if (r.top < bestTop) { bestTop = r.top; best = el; }
      });
      return best;
    };
    const update = () => {
      const desc = floatingDescRef.current;
      const endEl = findEndBlock();
      if (!endEl) return;
      endEl.style.minHeight = "";
      if (!desc) return;
      const descBottom = desc.getBoundingClientRect().bottom;
      const band = endEl.getBoundingClientRect();
      const overflow = Math.ceil(descBottom - band.bottom + 4);
      if (overflow > 0) endEl.style.minHeight = `${Math.ceil(band.height) + overflow}px`;
    };
    update();
    if (!hasFloatingDesc) return;
    const ro = new ResizeObserver(update);
    if (floatingDescRef.current) ro.observe(floatingDescRef.current);
    if (badgeOuterRef.current) ro.observe(badgeOuterRef.current);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      const endEl = findEndBlock();
      if (endEl) endEl.style.minHeight = "";
    };
  });

  // Plot labels take their type's color (user override or built-in default);
  // the row's stored color is only a fallback for unrecognized labels.
  const color = annotation.annotType === "plot"
    ? (plotColor(annotation.label) ?? annotation.color)
    : annotation.color;
  // Plot labels outside the main storyline (background, flashback, …) draw a
  // dashed strip so they read apart from the arc without relying on color.
  const stripStyle = annotation.annotType === "plot" && isOffArcPlotLabel(annotation.label) ? "dashed" : "solid";

  // Continuation block — fills the full column cell height so multi-segment
  // annotations appear as one unbroken vertical strip of color.
  if (!isStart) {
    return (
      <div
        className={[
          "flex-1 min-h-6 flex flex-col overflow-hidden",
          isEnd ? "rounded-b" : "",
        ].filter(Boolean).join(" ")}
        // The start instance sets an inline min-height here when its
        // description overflows the band (see the overflow effect above).
        data-annot-end={isEnd ? annotation.id : undefined}
        style={{ borderLeft: `3px ${stripStyle} ${color}`, backgroundColor: `${color}18` }}
      >
        {editingAnnotations && isEnd && (
          <div className="flex items-center justify-end gap-0.5 mt-auto pb-0.5 pr-0.5" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              title={t("verse.shrinkLast")}
              onClick={() => onAdjustRange?.(annotation.id, "shrink-end")}
              className="text-[9px] px-1 py-0 rounded bg-white/70 dark:bg-stone-900/70 text-stone-500 dark:text-stone-400 hover:bg-white dark:hover:bg-stone-900 leading-4"
            >−</button>
            <button
              type="button"
              title={t("verse.expandNext")}
              onClick={() => onAdjustRange?.(annotation.id, "expand-end")}
              className="text-[9px] px-1 py-0 rounded bg-white/70 dark:bg-stone-900/70 text-stone-500 dark:text-stone-400 hover:bg-white dark:hover:bg-stone-900 leading-4"
            >+</button>
          </div>
        )}
      </div>
    );
  }

  /** Diff the current drafts against the saved annotation. Returns only the changed fields. */
  function computeUpdates() {
    const newDesc = draftDesc.trim() || null;
    const updates: { annotType?: string; label?: string; commFunction?: string | null; description?: string | null; color?: string; outOfSequence?: boolean; transitional?: boolean } = {};

    // Resolve the label/commFunction/color triple for the (possibly changed) type.
    let newLabel: string;
    let newCommFunction: string | null;
    let newColor: string;
    if (draftAnnotType === "plot") {
      newLabel = draftPlotLabel;
      newCommFunction = null;
      // Display ignores the stored color for plot rows, so keep it untouched
      // unless the label (or type) changes — otherwise merely opening and
      // closing the editor after a color-setting change would write a diff.
      newColor = draftPlotLabel === annotation.label && annotation.annotType === "plot"
        ? annotation.color
        : (plotColor(draftPlotLabel) ?? draftColor);
    } else if (draftAnnotType === "theme") {
      newLabel = draftThemeLabel.trim() || "A";
      newCommFunction = draftCommFunction || null;
      newColor = draftColor;
    } else {
      newLabel = draftCommFunction;
      newCommFunction = null;
      newColor = draftColor;
    }
    const oldCommFunction = annotation.annotType === "theme" ? (annotation.commFunction ?? null) : null;
    // When the type itself changes, force-write label/commFunction/color to
    // their freshly computed values even if they happen to equal whatever is
    // already in the DB — a row can carry a stale value in a column its old
    // type never displayed (e.g. a leftover commFunction on a "desc" row),
    // and a same-value diff would otherwise leave that stale data in place.
    const typeChanged = draftAnnotType !== annotation.annotType;

    if (typeChanged) updates.annotType = draftAnnotType;
    if (typeChanged || newLabel !== annotation.label) updates.label = newLabel;
    if (typeChanged || newCommFunction !== oldCommFunction) updates.commFunction = newCommFunction;
    if (typeChanged || newColor !== annotation.color) updates.color = newColor;
    if (newDesc !== annotation.description) updates.description = newDesc;
    if (draftOos !== (annotation.outOfSequence ?? false)) updates.outOfSequence = draftOos;
    if (draftTransitional !== (annotation.transitional ?? false)) updates.transitional = draftTransitional;
    return updates;
  }

  function commitEdit() {
    const updates = computeUpdates();
    if (Object.keys(updates).length > 0) onUpdate?.(annotation.id, updates);
    onSetEditing(false);
  }

  const hasLabel = annotation.label !== "";

  // ── Editing state: type/label + description + range controls ────────────
  if (isEditing) {
    const editColor = draftAnnotType === "plot" ? (plotColor(draftPlotLabel) ?? draftColor) : draftColor;
    const typeTabs: { key: "plot" | "theme" | "desc"; display: string }[] = [
      { key: "plot",  display: t("verse.plot")  },
      { key: "theme", display: t("verse.theme") },
      { key: "desc",  display: t("verse.desc")  },
    ];
    return (
      <div
        ref={editorContainerRef}
        className={[isEnd ? "rounded" : "rounded-t", "flex-1 overflow-hidden"].join(" ")}
        style={{
          borderLeft: `3px ${draftAnnotType === "plot" && isOffArcPlotLabel(draftPlotLabel) ? "dashed" : "solid"} ${editColor}`,
          backgroundColor: `${editColor}18`,
          zoom: presentationMode ? PRESENTATION_UI_SCALE : undefined,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header row */}
        <div className="flex items-center gap-1 px-1.5 pt-1 pb-0.5">
          {draftAnnotType === "plot" && (
            <span
              className="shrink-0 text-[10px] font-bold px-1 py-0.5 rounded leading-none"
              style={{ backgroundColor: editColor, color: badgeTextColor(editColor) }}
              title={plotName(t, getPlotElement(draftPlotLabel)?.fullName ?? draftPlotLabel)}
            >
              {plotName(t, draftPlotLabel)}
            </span>
          )}
          {draftAnnotType === "theme" && (
            <span
              className="shrink-0 text-[10px] font-bold px-1 py-0.5 rounded leading-none"
              style={{ backgroundColor: editColor, color: badgeTextColor(editColor) }}
            >
              {(draftThemeLabel || "A")}{thematicSubscript != null ? toSubscript(thematicSubscript) : ""}
            </span>
          )}
          {draftAnnotType === "theme" && draftCommFunction && (
            <span
              className="shrink-0 text-[10px] font-bold px-1 py-0.5 rounded leading-none"
              style={{ backgroundColor: editColor, color: badgeTextColor(editColor) }}
            >
              {getCommFunctionLeafLabel(draftCommFunction, customCommFunctions, t)}
            </span>
          )}
          {draftAnnotType === "desc" && draftCommFunction && (
            <span
              className="shrink-0 text-[10px] font-bold px-1 py-0.5 rounded leading-none"
              style={{ backgroundColor: editColor, color: badgeTextColor(editColor) }}
            >
              {getCommFunctionLeafLabel(draftCommFunction, customCommFunctions, t)}
            </span>
          )}
          <div className="shrink-0 ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={commitEdit}
              className="text-indigo-500 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300 text-xs leading-none"
              title={t("verse.save")}
            >
              ✓
            </button>
            <button
              type="button"
              onClick={() => { resetDrafts(); onSetEditing(false); }}
              className="text-stone-400 hover:text-stone-600 text-xs leading-none"
              title={t("verse.cancel")}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Type tabs — switch between Plot, Theme, Desc */}
        <div className="flex gap-1 px-1.5 pb-1">
          {typeTabs.map(({ key, display }) => (
            <button
              key={key}
              type="button"
              onMouseDown={(e) => e.preventDefault()} // don't blur description input
              onClick={() => handleTypeChange(key)}
              className={[
                "flex-1 px-1 py-0.5 rounded text-[9px] font-semibold transition-colors",
                draftAnnotType === key
                  ? "bg-indigo-600 text-white"
                  : "bg-white/70 dark:bg-stone-900/70 text-stone-500 dark:text-stone-400 hover:bg-white dark:hover:bg-stone-900",
              ].join(" ")}
            >
              {display}
            </button>
          ))}
        </div>

        {/* Plot element picker — plot annotations only */}
        {draftAnnotType === "plot" && (
          <div className="flex flex-wrap gap-1 px-1.5 pb-1">
            {PLOT_ELEMENTS.map((el) => (
              <button
                key={el.label}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setDraftPlotLabel(el.label); setDraftColor(plotColor(el.label) ?? el.color); }}
                className="px-1.5 py-0.5 rounded text-[10px] font-bold transition-opacity leading-none"
                style={{ backgroundColor: plotColor(el.label) ?? el.color, color: badgeTextColor(plotColor(el.label) ?? el.color), opacity: draftPlotLabel === el.label ? 1 : 0.35 }}
                title={plotName(t, el.fullName)}
              >
                {plotName(t, el.label)}
              </button>
            ))}
          </div>
        )}

        {/* Theme letter — theme annotations only */}
        {draftAnnotType === "theme" && (
          <div className="px-1.5 pb-1">
            <input
              type="text"
              value={draftThemeLabel}
              onChange={(e) => setDraftThemeLabel(e.target.value.toUpperCase().slice(0, 3))}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="A"
              maxLength={3}
              className="w-10 px-1 py-0.5 border border-stone-300 dark:border-stone-600 rounded bg-white dark:bg-stone-900 text-[10px] uppercase font-bold text-center"
            />
          </div>
        )}

        {/* Description input */}
        <div className="px-1.5 pb-1">
          <input
            autoFocus
            type="text"
            value={draftDesc}
            onChange={(e) => setDraftDesc(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commitEdit(); }
              if (e.key === "Escape") { resetDrafts(); onSetEditing(false); }
              e.stopPropagation();
            }}
            placeholder={t("verse.descOptional")}
            className="w-full px-1 py-0.5 border border-stone-300 dark:border-stone-600 rounded bg-white dark:bg-stone-900 text-[10px] placeholder:text-stone-400 dark:placeholder:text-stone-600"
          />
        </div>

        {/* Colour palette — theme and desc annotations only. Theme colour is
            never locked here: picking a new one recolors every instance of
            this theme (see PATCH /api/line-annotations), so editing in place
            is the one legitimate way to change an established theme's colour. */}
        {draftAnnotType !== "plot" && (
          <div className="px-1.5 pb-1 flex flex-col gap-0.5">
            <ColorPalette value={draftColor} onChange={setDraftColor} />
            {draftAnnotType === "theme" && themeColorsByLabel?.has(draftThemeLabel) && draftColor !== themeColorsByLabel.get(draftThemeLabel) && (
              <span className="text-[9px] text-amber-600 dark:text-amber-400">
                Recolors every &ldquo;{draftThemeLabel}&rdquo; instance on save
              </span>
            )}
          </div>
        )}

        {/* Communicative function — theme and desc annotations only */}
        {(draftAnnotType === "theme" || draftAnnotType === "desc") && (
          <div className="px-1.5 pb-1">
            <CommunicativeFunctionPicker value={draftCommFunction} onChange={setDraftCommFunction} uiScale={presentationMode ? PRESENTATION_UI_SCALE : 1} />
          </div>
        )}

        {/* Out-of-sequence toggle */}
        <label
          className="flex items-center gap-1.5 px-1.5 pb-1 cursor-pointer select-none"
          onMouseDown={(e) => e.preventDefault()} // prevent blurring description input
        >
          <input
            type="checkbox"
            checked={draftOos}
            onChange={(e) => setDraftOos(e.target.checked)}
            className="w-3 h-3 accent-amber-500 cursor-pointer shrink-0"
          />
          <span className="text-[9px] text-stone-400 dark:text-stone-500">{t("verse.outOfChrono")}</span>
        </label>

        {/* Transitional (janus) toggle */}
        <label
          className="flex items-center gap-1.5 px-1.5 pb-1 cursor-pointer select-none"
          onMouseDown={(e) => e.preventDefault()}
        >
          <input
            type="checkbox"
            checked={draftTransitional}
            onChange={(e) => setDraftTransitional(e.target.checked)}
            className="w-3 h-3 accent-sky-500 cursor-pointer shrink-0"
          />
          <span className="text-[9px] text-stone-400 dark:text-stone-500">⇔ {t("outlinePane.transitionalJanus")}</span>
        </label>

        {/* Range controls */}
        {onAdjustRange && (
          <div className="px-1.5 pb-1.5 flex items-center gap-1">
            <span className="text-[9px] text-stone-400 dark:text-stone-500 shrink-0">{t("verse.range")}</span>
            <div className="flex gap-0.5">
              <button type="button" title={t("verse.expandAbove")}
                onClick={() => onAdjustRange(annotation.id, "expand-start")}
                className="text-[9px] w-5 h-4 rounded bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-stone-300 dark:hover:bg-stone-600 flex items-center justify-center">▲</button>
              <button type="button" title={t("verse.shrinkFirst")}
                onClick={() => onAdjustRange(annotation.id, "shrink-start")}
                className="text-[9px] w-5 h-4 rounded bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-stone-300 dark:hover:bg-stone-600 flex items-center justify-center">▼</button>
            </div>
            <span className="text-[9px] text-stone-300 dark:text-stone-600 select-none">·</span>
            <div className="flex gap-0.5">
              <button type="button" title={t("verse.shrinkLastSeg")}
                onClick={() => onAdjustRange(annotation.id, "shrink-end")}
                className="text-[9px] w-5 h-4 rounded bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-stone-300 dark:hover:bg-stone-600 flex items-center justify-center">▲</button>
              <button type="button" title={t("verse.expandBelow")}
                onClick={() => onAdjustRange(annotation.id, "expand-end")}
                className="text-[9px] w-5 h-4 rounded bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-stone-300 dark:hover:bg-stone-600 flex items-center justify-center">▼</button>
            </div>
            {onDelete && (
              <>
                <span className="text-[9px] text-stone-300 dark:text-stone-600 select-none ml-auto">·</span>
                <button type="button" title={t("verse.deleteThis")}
                  onClick={() => onDelete(annotation.id)}
                  className="text-[9px] px-1 h-4 rounded bg-red-100 dark:bg-red-900/30 text-red-500 hover:bg-red-200 dark:hover:bg-red-900/60 transition-colors">{t("verse.del")}</button>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // ── Normal (read / edit-hover) state ─────────────────────────────────────
  const badgeTextCls = presentationMode ? "text-[15px]" : "text-[10px]"; // 10px × PRESENTATION_UI_SCALE
  return (
    <div
      ref={badgeOuterRef}
      className={[
        isEnd ? "rounded" : "rounded-t",
        "flex-1 flex flex-col",
        editingAnnotations ? "cursor-pointer hover:brightness-95 dark:hover:brightness-110" : "",
      ].join(" ")}
      style={{ borderLeft: `3px ${stripStyle} ${color}`, backgroundColor: `${color}18` }}
      onClick={editingAnnotations ? (e) => { e.stopPropagation(); onSetEditing(true); } : undefined}
      title={editingAnnotations ? t("verse.clickToEdit") : undefined}
    >
      {/* position:relative here so the multi-segment description's top:"100%"
          is relative to just this label-row area, not the full flex-1 badge height. */}
      <div className="flex flex-col px-1.5 py-1 gap-0.5" style={{ position: "relative" }}>
        {/* Label row: oos icon + label badge + delete button */}
        {(annotation.outOfSequence || annotation.transitional || hasLabel || (editingAnnotations && !!onDelete)) && (
          <div className="flex items-center gap-1">
            {annotation.outOfSequence && (
              <span className={`shrink-0 ${badgeTextCls} font-bold text-amber-500 dark:text-amber-400 leading-none`} title={t("verse.outOfChronoTitle")}>↩</span>
            )}
            {annotation.transitional && (
              <span className={`shrink-0 ${badgeTextCls} font-bold text-sky-500 dark:text-sky-400 leading-none`} title={t("outlinePane.transitionalJanus")}>⇔</span>
            )}
            {hasLabel && (
              <span
                className={`shrink-0 ${badgeTextCls} font-bold px-1 py-0.5 rounded leading-none`}
                style={{ backgroundColor: color, color: badgeTextColor(color) }}
                title={annotation.annotType === "plot" ? plotName(t, getPlotElement(annotation.label)?.fullName ?? annotation.label) : undefined}
              >
                {annotation.annotType === "plot" ? plotName(t, annotation.label) : getCommFunctionLeafLabel(annotation.label, customCommFunctions, t)}{thematicSubscript != null ? toSubscript(thematicSubscript) : ""}
              </span>
            )}
            {annotation.annotType === "theme" && annotation.commFunction && (
              <span
                className={`shrink-0 ${badgeTextCls} font-bold px-1 py-0.5 rounded leading-none`}
                style={{ backgroundColor: color, color: badgeTextColor(color) }}
              >
                {getCommFunctionLeafLabel(annotation.commFunction, customCommFunctions, t)}
              </span>
            )}
            {editingAnnotations && onDelete && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onDelete(annotation.id); }}
                className="shrink-0 ml-auto text-stone-300 dark:text-stone-600 hover:text-red-500 dark:hover:text-red-400 text-sm leading-none transition-colors"
                title={t("verse.deleteAnnotation")}
              >
                ×
              </button>
            )}
          </div>
        )}
        {/* Description: rendered in normal flow for single-segment annotations
            (isStart && isEnd) — overflowing onto the next, unrelated row would
            visually clash with a different annotation's colour. */}
        {annotation.description && isEnd && (
          <span
            className="text-stone-600 dark:text-stone-400 leading-tight min-w-0 break-words"
            style={{ fontSize: "var(--translation-font-size, 0.875rem)" }}
          >
            {annotation.description}
          </span>
        )}
        {/* For multi-segment annotations (start but not end) the description is
            rendered absolutely so its multi-line height does not contribute to
            the badge's content height — keeps the parent flex row (and thus the
            Greek/Hebrew text row) at its natural size while the text overflows
            visually onto the same-coloured continuation bands of the following
            segments.  pointer-events:none so clicks fall through to the segment
            beneath. top:"100%" is relative to this inner div so the description
            always starts just below the label row (or at the top when there is
            none), never at the bottom of the tall flex-1 outer badge. */}
        {annotation.description && !isEnd && (
          <div
            ref={floatingDescRef}
            className="px-1.5 pt-0.5"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "100%",
              overflow: "visible",
              pointerEvents: "none",
              zIndex: 1,
            }}
          >
            <span
              className="text-stone-600 dark:text-stone-400 leading-tight min-w-0 break-words"
              style={{ fontSize: "var(--translation-font-size, 0.875rem)" }}
            >
              {annotation.description}
            </span>
          </div>
        )}
      </div>
      {/* In edit mode show the single-segment +/- at the bottom. stopPropagation lives on the
          button itself (not this row) — the row previously carried it, which silently swallowed
          any click landing on the row's own label/padding instead of the button, blocking the
          badge's own "click to edit" (its onClick sits on this same outer container) from ever
          firing for a click that missed the tiny "+" target. */}
      {editingAnnotations && isEnd && onAdjustRange && (
        <div
          className="flex items-center gap-0.5 px-1.5 pb-1"
          style={presentationMode ? { zoom: PRESENTATION_UI_SCALE } : undefined}
        >
          <span className="text-[9px] text-stone-400 dark:text-stone-500 mr-0.5">{t("verse.end")}</span>
          <button type="button" title={t("verse.expandNext")}
            onClick={(e) => { e.stopPropagation(); onAdjustRange(annotation.id, "expand-end"); }}
            className="text-[9px] px-1 py-0 rounded bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-stone-300 dark:hover:bg-stone-600 leading-4">+</button>
        </div>
      )}
    </div>
  );
}

/** Inline creation form that appears after range selection. Three tabs: Plot, Theme, Desc. */
function AnnotCreationForm({
  themeColorsByLabel,
  onSave,
  onCancel,
  uiScale = 1,
}: {
  themeColorsByLabel?: Map<string, string>;
  uiScale?: number;
  onSave: (data: { annotType: string; label: string; commFunction?: string | null; color: string; description: string | null; outOfSequence: boolean; transitional: boolean }) => Promise<string | null>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { plotColor } = usePlotLabelColors();
  const [annotType, setAnnotType] = useState<"plot" | "theme" | "desc">("plot");
  const [plotLabel, setPlotLabel] = useState<string>(PLOT_ELEMENTS[0].label);
  const [themeLabel, setThemeLabel] = useState("A");
  const [color, setColor] = useState<string>(PLOT_ELEMENTS[0].color);
  const [description, setDescription] = useState("");
  const [outOfSequence, setOutOfSequence] = useState(false);
  const [transitional, setTransitional] = useState(false);
  const [commFunction, setCommFunction] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Keep color in sync when type or plot-label changes
  useEffect(() => {
    if (annotType === "plot") {
      setColor(plotColor(plotLabel) ?? "#6B7280");
    } else if (annotType === "theme") {
      // Use existing label colour if known; otherwise default to first palette entry
      setColor(themeColorsByLabel?.get(themeLabel) ?? ANNOTATION_PALETTE[0]);
    }
    // "desc" keeps whatever palette colour the user last picked
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotType, plotLabel, themeLabel, themeColorsByLabel]);

  async function handleSave() {
    if (saving) return;
    let label: string;
    let finalColor: string;
    if (annotType === "plot") {
      label = plotLabel;
      finalColor = plotColor(plotLabel) ?? "#6B7280";
    } else if (annotType === "theme") {
      label = themeLabel.trim() || "A";
      finalColor = color;
    } else {
      label = commFunction;   // Communicative function (may be empty if none selected)
      finalColor = color;
    }
    setSaving(true);
    setSaveError(null);
    const errorMessage = await onSave({
      annotType,
      label,
      commFunction: annotType === "theme" ? (commFunction.trim() || null) : undefined,
      color: finalColor,
      description: description.trim() || null,
      outOfSequence,
      transitional,
    });
    setSaving(false);
    if (errorMessage) setSaveError(errorMessage);
  }

  const tabs: { key: "plot" | "theme" | "desc"; display: string }[] = [
    { key: "plot",  display: t("verse.plot")  },
    { key: "theme", display: t("verse.theme") },
    { key: "desc",  display: t("verse.desc")  },
  ];

  return (
    <div
      className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 rounded p-2 shadow-sm"
      style={uiScale !== 1 ? { zoom: uiScale } : undefined}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Type tabs */}
      <div className="flex gap-1 mb-2">
        {tabs.map(({ key, display }) => (
          <button
            key={key}
            type="button"
            onClick={() => setAnnotType(key)}
            className={[
              "flex-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors",
              annotType === key
                ? "bg-indigo-600 text-white"
                : "bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-700",
            ].join(" ")}
          >
            {display}
          </button>
        ))}
      </div>

      {/* Per-type controls */}
      {annotType === "plot" && (
        <div className="flex flex-wrap gap-1 mb-2">
          {PLOT_ELEMENTS.map((el) => (
            <button
              key={el.label}
              type="button"
              onClick={() => setPlotLabel(el.label)}
              className="px-1.5 py-0.5 rounded text-[10px] font-bold transition-opacity leading-none"
              style={{ backgroundColor: plotColor(el.label) ?? el.color, color: badgeTextColor(plotColor(el.label) ?? el.color), opacity: plotLabel === el.label ? 1 : 0.35 }}
              title={plotName(t, el.fullName)}
            >
              {plotName(t, el.label)}
            </button>
          ))}
        </div>
      )}

      {annotType === "theme" && (
        <div className="mb-2 flex flex-col gap-1.5">
          <div className="flex items-start gap-1.5">
            <input
              type="text"
              value={themeLabel}
              onChange={(e) => setThemeLabel(e.target.value.toUpperCase().slice(0, 3))}
              placeholder="A"
              maxLength={3}
              className="w-10 px-1 py-0.5 border border-stone-300 dark:border-stone-600 rounded bg-transparent text-[10px] uppercase font-bold text-center shrink-0"
            />
            {/* Lock colour to the existing label; let user pick freely for new labels */}
            <ColorPalette
              value={color}
              onChange={setColor}
              locked={themeColorsByLabel?.has(themeLabel)}
            />
          </div>
          <CommunicativeFunctionPicker value={commFunction} onChange={setCommFunction} uiScale={uiScale} />
        </div>
      )}

      {annotType === "desc" && (
        <div className="mb-2 flex flex-col gap-1.5">
          <ColorPalette value={color} onChange={setColor} />
          <CommunicativeFunctionPicker value={commFunction} onChange={setCommFunction} uiScale={uiScale} />
        </div>
      )}

      {/* Description — required for Desc type, optional for Plot/Theme */}
      <input
        type="text"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={annotType === "desc" ? t("verse.description") : t("verse.descOptional")}
        className="w-full px-1.5 py-0.5 border border-stone-300 dark:border-stone-600 rounded bg-transparent text-[10px] mb-2 placeholder:text-stone-400 dark:placeholder:text-stone-600"
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSave();
          if (e.key === "Escape") onCancel();
          e.stopPropagation();
        }}
      />

      {/* Out-of-sequence checkbox */}
      <label className="flex items-center gap-1.5 mb-1.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={outOfSequence}
          onChange={(e) => setOutOfSequence(e.target.checked)}
          className="w-3 h-3 rounded accent-amber-500 cursor-pointer"
        />
        <span className="text-[10px] text-stone-500 dark:text-stone-400">{t("verse.outOfChrono")}</span>
      </label>

      {/* Transitional (janus) checkbox */}
      <label className="flex items-center gap-1.5 mb-2 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={transitional}
          onChange={(e) => setTransitional(e.target.checked)}
          className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
        />
        <span className="text-[10px] text-stone-500 dark:text-stone-400">⇔ {t("outlinePane.transitionalJanus")}</span>
      </label>

      {/* Buttons */}
      <div className="flex gap-1">
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="flex-1 px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-medium hover:bg-indigo-700 transition-colors disabled:opacity-60"
        >
          {saving ? t("verse.saving") : t("verse.save")}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-1.5 py-0.5 rounded bg-stone-200 dark:bg-stone-700 text-stone-600 dark:text-stone-300 text-[10px] hover:bg-stone-300 dark:hover:bg-stone-600 transition-colors"
        >
          ✕
        </button>
      </div>
      {saveError && <p className="text-[9px] text-red-500 mt-1">{saveError}</p>}
    </div>
  );
}

// Split a word array into paragraph segments at break boundaries.
function computeSegments(ws: Word[], breakIds: Set<string>): Word[][] {
  const segs: Word[][] = [];
  let cur: Word[] = [];
  ws.forEach((w, i) => {
    if (i > 0 && breakIds.has(w.wordId)) { segs.push(cur); cur = []; }
    cur.push(w);
  });
  if (cur.length > 0) segs.push(cur);
  return segs;
}

// ── TranslationTextarea ──────────────────────────────────────────────────────
// Controlled sub-component for editing a single translation verse.
// useEffect syncs `initialText` into local state so that calling onCancel
// (which restores initialText from the snapshot) also resets the textarea.
interface TranslationTextareaProps {
  initialText: string;
  abbr: string;
  book: string;
  chapter: number;
  verseNum: number;
  onSave: (abbr: string, verse: number, text: string) => void;
  onCancel: (abbr: string, verse: number) => void;
  sourceMode?: boolean;
}
function TranslationTextarea({ initialText, abbr, book, chapter, verseNum, onSave, onCancel, sourceMode }: TranslationTextareaProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialText);
  const savedRef = useRef(false);
  const valueRef = useRef(value);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keep a stable ref to onSave so the unmount cleanup always calls the latest version
  const onSaveRef = useRef(onSave);
  useEffect(() => { onSaveRef.current = onSave; });

  // If the parent resets initialText (e.g. after Cancel), mirror it here and allow saving again
  useEffect(() => {
    setValue(initialText);
    valueRef.current = initialText;
    savedRef.current = false;
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, [initialText]);

  // On unmount (editing disabled / verse changed), save with trailing spaces trimmed
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      onSaveRef.current(abbr, verseNum, valueRef.current.trim());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function triggerSave(text: string) {
    // Auto-save during typing pauses — do NOT trim so the user can keep typing
    if (!savedRef.current) {
      savedRef.current = true;
      onSave(abbr, verseNum, text);
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const next = e.target.value;
    setValue(next);
    valueRef.current = next;
    savedRef.current = false;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => triggerSave(valueRef.current), 2000);
  }

  return (
    <div>
      <textarea
        value={value}
        onChange={handleChange}
        data-translation-textarea="true"
        data-verse={verseNum}
        data-abbr={abbr}
        data-book={book}
        data-chapter={chapter}
        onBlur={() => {
          // User navigated away — cancel debounce and save with trailing spaces trimmed
          if (debounceRef.current) clearTimeout(debounceRef.current);
          debounceRef.current = null;
          savedRef.current = true;
          onSave(abbr, verseNum, valueRef.current.trim());
        }}
        rows={sourceMode ? 4 : 3}
        className={[
          "w-full resize-y rounded border px-2 py-1 focus:outline-none focus:ring-1",
          sourceMode
            ? "font-mono text-xs border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 focus:ring-amber-400 text-amber-900 dark:text-amber-200"
            : "border-stone-300 dark:border-stone-600 bg-stone-50 dark:bg-stone-900 focus:ring-sky-500",
        ].join(" ")}
        style={sourceMode ? { lineHeight: 1.7 } : {
          color: "var(--foreground)",
          fontSize: "var(--translation-font-size, 0.875rem)",
          lineHeight: 1.6,
        }}
        spellCheck={false}
      />
      <button
        type="button"
        // Prevent blur from firing before the click is processed
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          savedRef.current = true;
          onCancel(abbr, verseNum);
        }}
        className="mt-0.5 text-xs text-stone-400 hover:text-stone-600 dark:hover:text-stone-300 underline"
      >
        {t("verse.cancel")}
      </button>
    </div>
  );
}

export default function VerseDisplay({
  verseNum,
  words,
  displayMode,
  grammarFilter,
  colorRules,
  onSelectWord,
  selectedWordId,
  isHebrew,
  showTooltips,
  translationTexts,
  isFirstVerseOfPassage = false,
  useLinguisticTerms,
  paragraphBreakIds,
  editingParagraphs,
  horizontalLineIds,
  editingHorizontalLines,
  characterRefMap,
  characterMap,
  wordSpeechMap,
  synopticWordMarkColorMap,
  editingWordCompare = false,
  wordCompareRangeStartWordId = null,
  compactVerseLabels = false,
  compactVerseSpacing = false,
  prevVerseLastWordId,
  nextVerseFirstWordId,
  editingRefs,
  editingSpeech,
  activeCharId: _activeCharId,
  speechRangeStartWordId,
  tagRangeStartWordId = null,
  book,
  chapter,
  onSelectTranslationWord,
  onToggleTranslationParagraphBreak,
  onToggleTranslationHorizontalLine,
  highlightCharIds,
  onDeleteSpeechSection,
  onReassignSpeechSection,
  wordTagRefMap,
  wordTagMap,
  passageBoundsById,
  editingWordTags,
  clusterPickingActive = false,
  highlightWordTagIds,
  searchHits,
  findHits,
  findFocusId,
  lineIndentMap,
  translationIndentMap,
  indentsLinked = true,
  wordToParaStart,
  editingIndents,
  onSetSegmentIndent,
  onSetSegmentTvIndent,
  wordFormattingMap = new Map() as Map<string, {
    isBold: boolean; isItalic: boolean; isUnderline: boolean; textColor: string | null;
    letterColors: Record<number, string> | null; letterBold: number[] | null; letterItalic: number[] | null; letterUnderline: number[] | null;
  }>,
  editingFormatting = false,
  editingBold = false,
  editingItalic = false,
  editingUnderline = false,
  editingTextColor = false,
  letterFormatAnchor = null,
  onFormattingGraphemeClick,
  tcMarkMap,
  editingTc = false,
  onTcMarkWord,
  interlinearSubMode = "lemma" as InterlinearSubMode,
  constituentLabelMap = new Map<string, string>(),
  constituentGroupMap = new Map<string, string>(),
  datasetEntryMap = new Map<string, string>(),
  datasetDirection = "ltr",
  transliterationFormatMap = new Map<string, string>(),
  onSaveConstituentLabel,
  onSaveDatasetEntry,
  onSaveTransliterationFormat,
  onLemmaClick,
  datasetGroupMap = new Map<string, string>(),
  datasetLabelColors = new Map<string, string>(),
  datasetGroupingActive = false,
  pendingGroupWordIds = new Set<string>(),
  onToggleDatasetGroupMember,
  hideSourceText = false,
  segmentTranslationAbbr = null,
  editingTranslation = false,
  editingTranslationSource = false,
  onUpdateTranslationVerse,
  onCancelTranslationVerse,
  editingArrows = false,
  onSelectArrowWordById,
  sceneBreakMap = new Map() as Map<string, Array<{ heading: string | null; level: number; verse: number; outOfSequence: boolean; extendedThrough: number | null; thematic: boolean; thematicLetter: string | null; transitional: boolean }>>,
  editingScenes = false,
  onToggleSceneBreak,
  onChangeSceneHeading,
  onUpdateSceneHeading,
  onUpdateSceneOutOfSequence,
  onUpdateSceneExtendedThrough,
  onUpdateSceneThematic,
  onUpdateSceneTransitional,
  onChangeSceneBreakLevel,
  sectionRanges,
  annotationsBySegment,
  themeColorsByLabel,
  editingAnnotations = false,
  annotRangeStartWordId = null,
  annotRangeEndWordId = null,
  editingAnnotationId = null,
  onSetEditingAnnotationId,
  onSelectAnnotationSegment,
  onSaveAnnotation,
  onCancelAnnotation,
  onDeleteAnnotation,
  onUpdateAnnotation,
  onExpandAnnotationRange,
  showAnnotationCol = false,
  showPoetryCol = false,
  editingPoetryNotation = false,
  closureRangeStart = null,
  requirednessRangeStart = null,
  requirednessResolvingStart = null,
  onSelectPoetryWord,
  poetryWordMarkMap,
  poetryRequirednessUnderlineSet,
  poetryRequirednessUnderlineRangesByAbbr,
  poetryClosureWeakSet,
  poetryClosureWeakRangesByAbbr,
  poetryClosureCompleteSet,
  poetryClosureCompleteStartIds,
  similarityMarkByWord,
  showPoetryNotes = false,
  poetryNoteMap,
  editingPoetrySimilarity = false,
  pendingSimilarityAnchor = null,
  onGraphemeClick,
  onClickSimilarityMark,
  openPoetryNoteMarkByWord,
  openPoetryNoteGroupMembersByWord,
  openPoetryNoteHasMissingArrowByWord,
  onSavePoetryNote,
  onDeletePoetryMark,
  onClosePoetryNote,
  onSelectRequirednessResolving,
  onAddWordToSimilarityGroup,
  onSaveSimilarityGroup,
  onDeleteSimilarityWord,
  onRestoreSimilarityArrows,
  onVerseClick,
  hasIntertextualLink,
  onOpenIntertextual,
  rstSourcePad = 0,
  lineSpacingMap,
  presentationMode = false,
  showAtnachBreaks = false,
  showSyllableStress = false,
  syllableStressOverrideMap,
  editingSyllableStress = false,
  onSetSyllableStressOverride,
  onResetSyllableStressOverride,
  showVowels = true,
  showCantillation = true,
  translationFootnotes = [] as TranslationFootnote[],
  onDeleteFootnote,
  onEditFootnote,
  editingFootnotes = false,
  anchorMoveFootnote,
  onMoveFootnoteAnchor,
  hasActiveTranslations = false,
  translationVerseOffset = 0,
  translationVerseLabelFn,
}: VerseDisplayProps) {
  const { t } = useTranslation();
  const firstWordId = words[0]?.wordId;
  const verseStartsNewParagraph = firstWordId ? paragraphBreakIds.has(firstWordId) : false;
  // A verse start is always a line boundary, so a horizontal line can sit
  // above any verse — with or without a paragraph break there.
  const showVerseSeparator = !!firstWordId && (
    verseStartsNewParagraph || horizontalLineIds.has(firstWordId) || editingHorizontalLines
  );


  const pilcrowClass = editingParagraphs
    ? "text-amber-500"
    : "text-stone-300 dark:text-stone-600";

  // ── Sub-verse letters for section break range labels ────────────────────
  // Maps each break wordId → sub-verse letter ("", "b", "c", …).
  // Derived from the verse's words array (already sorted by positionInVerse):
  // position 1 = verse start (no letter); subsequent mid-verse break positions get b, c, …
  const breakLetterMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!sceneBreakMap) return map;
    const wordsWithBreaks = words.filter((w) => sceneBreakMap.has(w.wordId));
    let midIdx = 0;
    for (const word of wordsWithBreaks) {
      if (word.positionInVerse === 1) {
        map.set(word.wordId, "");
      } else {
        map.set(word.wordId, String.fromCharCode(97 + 1 + midIdx));
        midIdx++;
      }
    }
    return map;
  }, [sceneBreakMap, words]);

  // ── Thematic annotation subscripts ──────────────────────────────────────
  // For "theme" annotations: when the same label letter appears more than once
  // in the chapter, each occurrence gets a subscript number (A₁, A₂, …).
  // Computed from annotationsBySegment in segment order (= document order).
  const thematicSubscripts = useMemo(() => {
    if (!annotationsBySegment) return new Map<number, number>();
    // Collect all theme annotation starts in segment order
    const starts: { id: number; label: string }[] = [];
    for (const entries of annotationsBySegment.values()) {
      for (const { annotation, isStart } of entries) {
        if (isStart && annotation.annotType === "theme") {
          starts.push({ id: annotation.id, label: annotation.label ?? "" });
        }
      }
    }
    // Pass 1: totals per label
    const totals = new Map<string, number>();
    for (const { label } of starts) totals.set(label, (totals.get(label) ?? 0) + 1);
    // Pass 2: assign subscripts where total > 1
    const running = new Map<string, number>();
    const result = new Map<number, number>();
    for (const { id, label } of starts) {
      if ((totals.get(label) ?? 0) > 1) {
        const n = (running.get(label) ?? 0) + 1;
        running.set(label, n);
        result.set(id, n);
      }
    }
    return result;
  }, [annotationsBySegment]);

  // ── Paragraph segments ──────────────────────────────────────────────────
  // In translation-only mode the driving translation's own breaks define the
  // rows. Every row then carries the whole (hidden) verse's source words so
  // speech-box lookups see one continuous span across the rows.
  const segDriver = segmentTranslationAbbr && words.length > 0
    ? translationTexts.find((t) => t.abbr === segmentTranslationAbbr)
    : undefined;
  const tvRowStarts: number[] | null = !segmentTranslationAbbr || words.length === 0
    ? null
    : (!segDriver || editingTranslation || editingTranslationSource)
      ? [0]
      : translationSegmentStarts(
          segDriver.words && segDriver.words.length > 0 ? segDriver.words.length : tokenizeTranslationText(segDriver.text).length,
          segDriver.abbr, book, chapter, verseNum, paragraphBreakIds,
        );
  const sourceSegments = tvRowStarts
    ? tvRowStarts.map(() => words)
    : computeSegments(words, paragraphBreakIds);
  // Segment key per row — the id every paragraph-level feature (indent, RST,
  // line groups, annotations, separators) attaches to.
  const segKeys = tvRowStarts
    ? tvRowStarts.map((start, i) => i === 0
        ? words[0].wordId
        : `tv:${segDriver!.abbr}:${book}.${chapter}.${verseNum}.${start}`)
    : sourceSegments.map((seg) => seg[0].wordId);
  const multiSeg = sourceSegments.length > 1;
  const paraLabels = sourceSegments.map((_, si) =>
    multiSeg ? `${verseNum}${String.fromCharCode(97 + si)}` : `${verseNum}`
  );

  // ── Cross-verse speech continuation ──────────────────────────────────────
  // When any speech section (including nested ones) bridges into/from a
  // neighbouring verse we collapse the gap so coloured boxes appear unbroken.
  const crossFirstWord = sourceSegments[0]?.[0] ?? null;
  const crossLastSeg   = sourceSegments[sourceSegments.length - 1];
  const crossLastWord  = crossLastSeg[crossLastSeg.length - 1] ?? null;

  const crossPrevSecs  = prevVerseLastWordId
    ? (wordSpeechMap.get(prevVerseLastWordId) ?? []) : [];
  const crossFirstSecs = crossFirstWord
    ? (wordSpeechMap.get(crossFirstWord.wordId) ?? []) : [];
  const crossPrevIds   = new Set(crossPrevSecs.map((s) => s.id));
  const speechContinuesFromPrev = crossFirstSecs.some((s) => crossPrevIds.has(s.id));

  const crossNextSecs  = nextVerseFirstWordId
    ? (wordSpeechMap.get(nextVerseFirstWordId) ?? []) : [];
  const crossLastSecs  = crossLastWord
    ? (wordSpeechMap.get(crossLastWord.wordId) ?? []) : [];
  const crossNextIds   = new Set(crossNextSecs.map((s) => s.id));
  const speechContinuesIntoNext = crossLastSecs.some((s) => crossNextIds.has(s.id));

  // Annotation box: suppress inter-verse spacing when an annotation spans the verse boundary.
  const firstSegWordId = sourceSegments[0]?.[0]?.wordId ?? null;
  const lastSegWordId  = sourceSegments[sourceSegments.length - 1]?.[0]?.wordId ?? null;
  const annotContinuesFromPrev = !!(firstSegWordId &&
    (annotationsBySegment?.get(firstSegWordId) ?? []).some(e => !e.isStart));
  const annotContinuesIntoNext = !!(lastSegWordId &&
    (annotationsBySegment?.get(lastSegWordId) ?? []).some(e => !e.isEnd));


  // ── Speech box helpers ──────────────────────────────────────────────────
  // A LayerData describes one speech section that spans an entire paragraph segment.
  // Layers are ordered outermost (largest range) → innermost (smallest range).
  type LayerData = {
    segSpeech: SpeechSection;
    segSpeaker: Character;
    isSegStart: boolean; // this layer's box begins at this segment
    isSegEnd:   boolean; // this layer's box ends at this segment
  };

  type SegSpeechData = {
    // Back-compat aliases for callers that only care about the primary (outermost) layer
    segSpeech:  SpeechSection | null;
    segSpeaker: Character | null;
    isSegStart: boolean;
    isSegEnd:   boolean;
    // All layers (may be empty when the segment has no speech)
    layers: LayerData[];
  };

  function getSegSpeech(seg: Word[], si: number): SegSpeechData {
    const firstSecs = wordSpeechMap.get(seg[0].wordId) ?? [];
    const lastSecs  = wordSpeechMap.get(seg[seg.length - 1].wordId) ?? [];
    const lastIds   = new Set(lastSecs.map((s) => s.id));

    // A section "belongs to this segment" only if it covers the entire segment
    // (i.e. both the first and last word are inside the section).
    const segSections = firstSecs.filter((s) => lastIds.has(s.id));

    const prevWordId = si === 0
      ? prevVerseLastWordId
      : (sourceSegments[si - 1][sourceSegments[si - 1].length - 1]?.wordId ?? null);
    const nextWordId = si === sourceSegments.length - 1
      ? nextVerseFirstWordId
      : (sourceSegments[si + 1][0]?.wordId ?? null);
    const prevIds = new Set((prevWordId ? (wordSpeechMap.get(prevWordId) ?? []) : []).map((s) => s.id));
    const nextIds = new Set((nextWordId ? (wordSpeechMap.get(nextWordId) ?? []) : []).map((s) => s.id));

    const layers: LayerData[] = [];
    for (const section of segSections) {
      const speaker = characterMap.get(section.characterId) ?? null;
      if (!speaker) continue;
      layers.push({
        segSpeech:  section,
        segSpeaker: speaker,
        isSegStart: !prevIds.has(section.id),
        isSegEnd:   !nextIds.has(section.id),
      });
    }

    const outer = layers[0] ?? null;
    return {
      segSpeech:  outer?.segSpeech  ?? null,
      segSpeaker: outer?.segSpeaker ?? null,
      isSegStart: outer?.isSegStart ?? false,
      isSegEnd:   outer?.isSegEnd   ?? false,
      layers,
    };
  }

  // Build the CSS style for one nesting layer of a speech box.
  // depth=0 → outermost (extends slightly to the left with a negative margin).
  // depth=1 → next inner layer (slightly less extension, so bars stack visually).
  // depth≥2 → innermost; no extension beyond the text area.
  function segBoxStyle(
    segSpeaker: Character | null,
    isSegStart: boolean,
    isSegEnd: boolean,
    depth: number = 0
  ): React.CSSProperties {
    if (!segSpeaker) return {};
    const side = `3px solid ${segSpeaker.color}`;
    const edge = `1.5px solid ${segSpeaker.color}`;
    // Each depth level is 0.375 rem less extended than the previous.
    // depth 0 → 0.75 rem extension (the original), depth 1 → 0.375 rem, depth 2+ → 0 rem
    const extRem = Math.max(0, 0.75 - depth * 0.375);
    const radius = depth === 0 ? "4px" : "2px";
    return {
      backgroundColor: `${segSpeaker.color}0C`,
      borderLeft:   isHebrew ? "none" : side,
      borderRight:  isHebrew ? side   : "none",
      borderTop:    isSegStart ? edge : "none",
      borderBottom: isSegEnd   ? edge : "none",
      paddingLeft:  isHebrew ? "0.5rem"        : `${extRem}rem`,
      paddingRight: isHebrew ? `${extRem}rem`  : "0.5rem",
      marginLeft:   isHebrew ? 0               : `-${extRem}rem`,
      marginRight:  isHebrew ? `-${extRem}rem` : 0,
      borderRadius: [
        isSegStart ? radius : "0",
        isSegStart ? radius : "0",
        isSegEnd   ? radius : "0",
        isSegEnd   ? radius : "0",
      ].join(" "),
      position: "relative",
    };
  }

  // Render all speech-section control badges for a segment row.
  // All badges are placed in a single absolutely-positioned container so they
  // never overlap regardless of how many nesting layers are present.
  function renderDeleteBtns(layers: LayerData[]): React.ReactNode {
    if (!editingSpeech) return null;
    // Only show badges for layers whose box starts at this segment.
    const startLayers = layers.filter((l) => l.isSegStart);
    if (startLayers.length === 0) return null;
    return (
      <div
        className="absolute flex items-center gap-1 z-20"
        style={{ top: "4px", ...(isHebrew ? { left: "4px" } : { right: "4px" }) }}
      >
        {startLayers.map(({ segSpeaker, segSpeech }) => {
          const canReassign =
            onReassignSpeechSection &&
            _activeCharId !== null &&
            _activeCharId !== segSpeech.characterId;
          return (
            <React.Fragment key={segSpeech.id}>
              {/* Character badge — click to reassign */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (canReassign) onReassignSpeechSection!(segSpeech.id, _activeCharId!);
                }}
                className="flex items-center justify-center w-5 h-5 rounded-full text-white text-[10px] font-bold leading-none transition-opacity"
                style={{
                  backgroundColor: segSpeaker.color,
                  opacity: canReassign ? 1 : 0.55,
                  cursor: canReassign ? "pointer" : "default",
                }}
                title={
                  canReassign
                    ? `Reassign to active character`
                    : `${segSpeaker.name} — select a different character above to reassign`
                }
              >
                {segSpeaker.name[0]?.toUpperCase() ?? "?"}
              </button>
              {/* Delete button */}
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onDeleteSpeechSection(segSpeech.id); }}
                className="flex items-center justify-center w-4 h-4 rounded-full text-white text-xs leading-none bg-stone-500 dark:bg-stone-400 hover:bg-red-500 dark:hover:bg-red-500 transition-colors"
                title={`Delete "${segSpeaker.name}" speech section`}
              >
                ×
              </button>
            </React.Fragment>
          );
        })}
      </div>
    );
  }

  // Wrap content in nested speech-box divs (outermost → innermost).
  // The innermost div carries the grid/layout styles; outer divs are purely decorative borders.
  // innerProps is spread onto the innermost div — use for attributes like dir="rtl".
  function wrapInSpeechLayers(
    layers:       LayerData[],
    innerContent: React.ReactNode,
    innerStyle:   React.CSSProperties,
    innerClass:   string,
    innerProps?:  React.HTMLAttributes<HTMLDivElement>
  ): React.ReactNode {
    if (layers.length === 0) {
      return (
        <div className={innerClass} style={innerStyle} {...(innerProps ?? {})}>
          {innerContent}
        </div>
      );
    }

    // Single layer: one div carries both the grid styles and the speech box style.
    if (layers.length === 1) {
      const layer = layers[0];
      return (
        <div
          className={innerClass}
          style={{ ...innerStyle, ...segBoxStyle(layer.segSpeaker, layer.isSegStart, layer.isSegEnd, 0) }}
          {...(innerProps ?? {})}
        >
          {renderDeleteBtns(layers)}
          {innerContent}
        </div>
      );
    }

    // Multiple layers: build from innermost outward. The innermost div carries the
    // grid styles; outer divs are purely decorative borders.
    const innermostLayer = layers[layers.length - 1];
    let node: React.ReactNode = (
      <div
        className={innerClass}
        style={{ ...innerStyle, ...segBoxStyle(innermostLayer.segSpeaker, innermostLayer.isSegStart, innermostLayer.isSegEnd, layers.length - 1) }}
        {...(innerProps ?? {})}
      >
        {innerContent}
      </div>
    );

    // Wrap each intermediate layer (if any) — no grid styles, just box border/background.
    for (let i = layers.length - 2; i >= 1; i--) {
      const layer = layers[i];
      node = (
        <div style={segBoxStyle(layer.segSpeaker, layer.isSegStart, layer.isSegEnd, i)}>
          {node}
        </div>
      );
    }

    // Outermost layer: also carries all delete/reassign badge buttons.
    const outermostLayer = layers[0];
    node = (
      <div style={segBoxStyle(outermostLayer.segSpeaker, outermostLayer.isSegStart, outermostLayer.isSegEnd, 0)}>
        {renderDeleteBtns(layers)}
        {node}
      </div>
    );

    return node;
  }

  // ── Section break separator ──────────────────────────────────────────────
  // Renders stacked section break separators for all levels at a wordId position.
  // Levels 1–6: decreasing size and weight; level 1 is topmost (rendered first).
  function renderSceneSeparator(wordId: string): React.ReactNode {
    const breaks = sceneBreakMap?.get(wordId) ?? [];
    // Sort by level ascending (level 1 = highest priority, displayed first)
    const sorted = [...breaks].sort((a, b) => a.level - b.level);
    const existingLevels = new Set(sorted.map((b) => b.level));
    const missingLevels = ([1, 2, 3, 4, 5, 6] as const).filter((l) => !existingLevels.has(l));
    // Verse comes from the first break (all share the same wordId/verse)
    const verse = sorted[0]?.verse ?? 0;

    function lineClass(level: number): string {
      switch (level) {
        case 1: return "border-t-4";
        case 2: return "border-t-2";
        case 3: return "border-t";
        case 4: return "border-t border-dashed";
        case 5: return "border-t border-dotted";
        case 6: return "border-t border-dotted opacity-60";
        default: return "border-t";
      }
    }

    function headingClass(level: number): string {
      if (presentationMode) {
        switch (level) {
          case 1: return "text-[31px] font-bold uppercase tracking-widest text-stone-800 dark:text-stone-100";
          case 2: return "text-[26px] font-semibold uppercase tracking-wider text-stone-700 dark:text-stone-200";
          case 3: return "text-[22px] font-medium uppercase tracking-wide text-stone-600 dark:text-stone-300";
          case 4: return "text-[20px] font-normal uppercase tracking-wide text-stone-500 dark:text-stone-400";
          case 5: return "text-[18px] font-normal uppercase tracking-normal text-stone-500 dark:text-stone-400";
          case 6: return "text-[18px] font-normal text-stone-500 dark:text-stone-400";
          default: return "text-[20px] text-stone-500 dark:text-stone-400";
        }
      }
      switch (level) {
        case 1: return "text-[15px] font-bold uppercase tracking-widest text-stone-800 dark:text-stone-100";
        case 2: return "text-[13px] font-semibold uppercase tracking-wider text-stone-700 dark:text-stone-200";
        case 3: return "text-[12px] font-medium uppercase tracking-wide text-stone-600 dark:text-stone-300";
        case 4: return "text-[12px] font-normal uppercase tracking-wide text-stone-500 dark:text-stone-400";
        case 5: return "text-[11px] font-normal uppercase tracking-normal text-stone-500 dark:text-stone-400";
        case 6: return "text-[11px] font-normal text-stone-500 dark:text-stone-400";
        default: return "text-[13px] text-stone-500 dark:text-stone-400";
      }
    }

    function lineColorClass(level: number): string {
      if (editingScenes) return "border-amber-400";
      switch (level) {
        case 1: return "border-stone-700 dark:border-stone-200";
        case 2: return "border-stone-600 dark:border-stone-300";
        case 3: return "border-stone-500 dark:border-stone-400";
        default: return "border-stone-400 dark:border-stone-500";
      }
    }

    function rangeLabel(br: { level: number; verse: number }): string {
      const key = `${wordId}:${br.level}`;
      const range = sectionRanges?.get(key);
      const letter = breakLetterMap.get(wordId) ?? "";
      const startVerseStr = `${br.verse}${letter}`;
      if (!range) return `(${startVerseStr})`;
      // Single-chapter books have no useful chapter prefix; all others include it
      // so that whole-chapter ranges like "(4:1–24)" are unambiguous.
      const showCh = !SINGLE_CHAPTER_BOOKS.has(book);
      if (chapter === range.endChapter) {
        if (br.verse === range.endVerse && !letter) {
          return showCh ? `(${chapter}:${startVerseStr})` : `(${startVerseStr})`;
        }
        return showCh
          ? `(${chapter}:${startVerseStr}–${range.endVerse})`
          : `(${startVerseStr}–${range.endVerse})`;
      }
      return `(${chapter}:${startVerseStr} – ${range.endChapter}:${range.endVerse})`;
    }

    return (
      <div className="mt-5 mb-2" onClick={editingScenes ? (e) => e.stopPropagation() : undefined}>
        {/* Render each existing break stacked */}
        {sorted.map((br, i) => (
          <div key={`${wordId}-${br.level}-${i}`} className="mb-1">
            {editingScenes ? (
              <div className="flex flex-col gap-1 pb-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] text-stone-400 dark:text-stone-500 shrink-0 w-10">L{br.level}:</span>
                  <input
                    id={`scene-heading-${wordId}-${br.level}`}
                    key={`${wordId}-${br.level}`}
                    className="flex-1 min-w-0 text-xs font-semibold tracking-widest text-stone-500 dark:text-stone-400 bg-transparent border-none outline-none focus:ring-0 px-0 placeholder:text-stone-300 dark:placeholder:text-stone-600"
                    defaultValue={br.heading ?? ""}
                    placeholder={t("verse.sectionLabel")}
                    onChange={(e) => onChangeSceneHeading?.(wordId, br.level, e.target.value)}
                    onBlur={(e) => onUpdateSceneHeading?.(wordId, br.level, e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); e.stopPropagation(); }}
                  />
                  <button
                    type="button"
                    title={`Remove level ${br.level} break`}
                    onClick={() => onToggleSceneBreak?.(wordId, br.level, br.verse)}
                    className="shrink-0 text-stone-400 hover:text-red-500 dark:hover:text-red-400 text-base leading-none transition-colors select-none"
                  >×</button>
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer select-none ml-10">
                  <input
                    type="checkbox"
                    checked={br.outOfSequence}
                    onChange={(e) => onUpdateSceneOutOfSequence?.(wordId, br.level, e.target.checked)}
                    className="w-3 h-3 rounded accent-amber-500 cursor-pointer"
                  />
                  <span className="text-[10px] text-stone-400 dark:text-stone-500">{t("verse.outOfSequence")}</span>
                </label>
                <div className="flex items-center gap-1.5 ml-10">
                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={br.thematic}
                      onChange={(e) => onUpdateSceneThematic?.(wordId, br.level, e.target.checked, br.thematicLetter ?? "A")}
                      className="w-3 h-3 rounded accent-amber-500 cursor-pointer"
                    />
                    <span className="text-[10px] text-stone-400 dark:text-stone-500">{t("verse.thematic")}</span>
                  </label>
                  {br.thematic && (
                    <select
                      value={br.thematicLetter ?? "A"}
                      onChange={(e) => onUpdateSceneThematic?.(wordId, br.level, true, e.target.value)}
                      className="text-[10px] text-stone-500 dark:text-stone-400 bg-transparent border-b border-stone-300 dark:border-stone-600 outline-none cursor-pointer"
                    >
                      {"ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => (
                        <option key={l} value={l}>{l}</option>
                      ))}
                    </select>
                  )}
                </div>
                <label className="flex items-center gap-1.5 cursor-pointer select-none ml-10">
                  <input
                    type="checkbox"
                    checked={br.transitional}
                    onChange={(e) => onUpdateSceneTransitional?.(wordId, br.level, e.target.checked)}
                    className="w-3 h-3 rounded accent-sky-500 cursor-pointer"
                  />
                  <span className="text-[10px] text-stone-400 dark:text-stone-500">{t("outlinePane.transitionalJanus")}</span>
                </label>
                {book === "Ps" && (
                  <div className="flex items-center gap-1.5 ml-10">
                    <span className="text-[10px] text-stone-400 dark:text-stone-500 shrink-0">{t("verse.groupThroughPs")}</span>
                    <input
                      type="number"
                      min={chapter}
                      max={150}
                      value={br.extendedThrough ?? chapter}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        const next = isNaN(val) || val <= chapter ? null : val;
                        onUpdateSceneExtendedThrough?.(wordId, br.level, next);
                      }}
                      className="w-12 text-[10px] text-stone-500 dark:text-stone-400 bg-transparent border-b border-stone-300 dark:border-stone-600 outline-none text-center"
                      title={t("verse.psRangeTitle")}
                    />
                  </div>
                )}
                {/* Change level buttons — move this break to a different level */}
                {([1, 2, 3, 4, 5, 6] as const).filter(l => l !== br.level && !existingLevels.has(l)).length > 0 && (
                  <div className="flex items-center gap-1 ml-10">
                    <span className="text-[10px] text-stone-400 dark:text-stone-500">{t("verse.changeLevel")}</span>
                    {([1, 2, 3, 4, 5, 6] as const)
                      .filter(l => l !== br.level && !existingLevels.has(l))
                      .map(l => (
                        <button
                          key={l}
                          type="button"
                          onClick={() => onChangeSceneBreakLevel?.(wordId, br.level, l, br.verse)}
                          className="text-[10px] px-1.5 h-5 rounded font-semibold bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-amber-200 dark:hover:bg-amber-800/50 transition-colors"
                          title={`Change this break from level ${br.level} to level ${l}`}
                        >
                          {l}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ) : (br.heading || br.outOfSequence || br.transitional) ? (
              <div className="flex items-center gap-1.5 pb-0.5 select-none">
                {br.outOfSequence && (
                  <span className="text-[10px] font-bold text-amber-500 dark:text-amber-400 shrink-0" title={t("verse.outOfChronoTitle")}>↩</span>
                )}
                {br.transitional && (
                  <span className="text-[10px] font-bold text-sky-500 dark:text-sky-400 shrink-0" title={t("outlinePane.transitionalJanus")}>⇔</span>
                )}
                {br.heading && (
                  <span className={headingClass(br.level)}>{br.heading}</span>
                )}
                <span className="text-[10px] text-stone-400 dark:text-stone-500 opacity-60 select-none shrink-0">
                  {rangeLabel(br)}
                </span>
              </div>
            ) : (
              <div className="pb-0.5 select-none">
                <span className="text-[10px] text-stone-400 dark:text-stone-500 opacity-60">
                  {rangeLabel(br)}
                </span>
              </div>
            )}
            <div className={`w-full ${lineClass(br.level)} ${lineColorClass(br.level)}`} />
          </div>
        ))}

        {/* Add level row — shown in editing mode when fewer than 6 levels present */}
        {editingScenes && missingLevels.length > 0 && (
          <div className="flex items-center gap-1 mt-1.5">
            <span className="text-[10px] text-stone-400 dark:text-stone-500">{t("verse.addLevel")}</span>
            {missingLevels.map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => onToggleSceneBreak?.(wordId, l, verse)}
                className="text-[10px] px-1.5 h-5 rounded font-semibold bg-stone-200 dark:bg-stone-700 text-stone-500 dark:text-stone-400 hover:bg-amber-200 dark:hover:bg-amber-800/50 transition-colors"
                title={`Add level ${l} section break here`}
              >
                {l}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ── Annotation column renderer ───────────────────────────────────────────
  // Renders the right-hand annotation column for one paragraph segment.
  // Returns null when showAnnotationCol is false.
  function renderAnnotationColForSeg(segFirstWordId: string): React.ReactNode {
    if (!showAnnotationCol) return null;

    const entries = annotationsBySegment?.get(segFirstWordId) ?? [];
    const isRangeStart  = annotRangeStartWordId === segFirstWordId;
    const isRangeEnd    = annotRangeEndWordId   === segFirstWordId;
    const showHint      = editingAnnotations && isRangeStart && !annotRangeEndWordId;
    const showForm      = editingAnnotations && isRangeStart && !!annotRangeEndWordId;
    const isHighlighted = isRangeStart || isRangeEnd;

    return (
      <div
        className={[
          presentationMode ? "w-72" : "w-48",
          "flex-none pl-3 self-stretch flex flex-col",
          editingAnnotations
            ? "cursor-pointer hover:bg-indigo-50 dark:hover:bg-indigo-950/20 rounded transition-colors"
            : "",
          isHighlighted ? "ring-1 ring-inset ring-indigo-400/60 rounded" : "",
        ].filter(Boolean).join(" ")}
        onClick={
          editingAnnotations
            ? (e) => { e.stopPropagation(); onSelectAnnotationSegment?.(segFirstWordId, e.shiftKey); }
            : undefined
        }
      >
        {/* Existing annotations for this segment */}
        {entries.map(({ annotation, isStart, isEnd }) => (
          <AnnotBadge
            key={annotation.id}
            annotation={annotation}
            isStart={isStart}
            isEnd={isEnd}
            editingAnnotations={editingAnnotations}
            isEditing={editingAnnotationId === annotation.id}
            onSetEditing={(v) => onSetEditingAnnotationId?.(v ? annotation.id : null)}
            presentationMode={presentationMode}
            thematicSubscript={isStart ? thematicSubscripts.get(annotation.id) : undefined}
            themeColorsByLabel={themeColorsByLabel}
            onDelete={onDeleteAnnotation}
            onUpdate={onUpdateAnnotation}
            onAdjustRange={onExpandAnnotationRange}
          />
        ))}

        {/* Hint while waiting for the range end */}
        {showHint && (
          <div
            className="text-[10px] text-indigo-500 dark:text-indigo-400 italic leading-tight py-0.5"
            style={presentationMode ? { zoom: PRESENTATION_UI_SCALE } : undefined}
          >
            {t("verse.clickEndSegment")}
          </div>
        )}

        {/* Inline creation form */}
        {showForm && (
          <AnnotCreationForm
            key={segFirstWordId}
            themeColorsByLabel={themeColorsByLabel}
            onSave={(data) => onSaveAnnotation?.(data) ?? Promise.resolve("Saving is unavailable.")}
            onCancel={() => onCancelAnnotation?.()}
            uiScale={presentationMode ? PRESENTATION_UI_SCALE : 1}
          />
        )}
      </div>
    );
  }

  // ── Poetry notation column spacer ─────────────────────────────────────────
  // Shares the same margin space as the clause-label column above — only one
  // of the two is ever shown at once (showAnnotationCol / showPoetryCol are
  // mutually exclusive, driven by ChapterDisplay's panelDisplayMode). Purely a
  // spacer now — Balance/Imbalance and Symmetry both render entirely via
  // PoetryMarginOverlay (a sibling of this component), which needs this div's
  // on-screen position (via data-poetry-col) as its X reference but owns all
  // the actual bracket/dot/glyph drawing and click handling itself, since an
  // anchor point (and therefore a mark) can now land in the gap BETWEEN two
  // lines, not just on one — something a per-segment column can't represent.
  function renderPoetryColForSeg(segFirstWordId: string): React.ReactNode {
    if (!showPoetryCol) return null;
    return (
      <div
        data-poetry-col={segFirstWordId}
        className={[presentationMode ? "w-72" : "w-48", "flex-none self-stretch"].join(" ")}
      />
    );
  }

  // ── Syllable/stress column renderer ──────────────────────────────────────
  // Renders a fixed-width column past the end of one poetic line's (paragraph
  // segment's) Hebrew text, showing "stresses/syllables" for that line. Fixed
  // width keeps the numbers aligned vertically across every line. A reader
  // who disputes the heuristic count can override it — see editingSyllableStress
  // below — which is stored keyed by this line's first wordId and takes
  // precedence over the computed count everywhere it's displayed.
  function renderSyllableStressColForSeg(seg: Word[]): React.ReactNode {
    if (!showSyllableStress || !isHebrew) return null;
    const segWordId = seg[0].wordId;
    const override = syllableStressOverrideMap?.get(segWordId);
    const computed = analyzeHebrewLine(seg);
    const stresses = override?.stresses ?? computed.stresses;
    const syllables = override?.syllables ?? computed.syllables;
    const labelPaddingTop = "var(--source-half-leading, calc(0.75 * var(--hebrew-font-size, 1.375rem)))";

    if (editingSyllableStress) {
      // Uncontrolled inputs (defaultValue only) — no need to echo keystrokes
      // back through state while typing; the value is read straight off the
      // DOM and committed to the parent (which persists it) on blur/Enter.
      const commit = (e: React.FocusEvent<HTMLInputElement>) => {
        const row = e.currentTarget.closest("[data-ss-row]");
        const sInput = row?.querySelector<HTMLInputElement>("[data-ss-stresses]");
        const yInput = row?.querySelector<HTMLInputElement>("[data-ss-syllables]");
        const sVal = Math.max(0, parseInt(sInput?.value ?? "", 10) || 0);
        const yVal = Math.max(0, parseInt(yInput?.value ?? "", 10) || 0);
        onSetSyllableStressOverride?.(segWordId, sVal, yVal);
      };
      const inputClass = "w-7 text-sm font-mono tabular-nums text-right bg-transparent border-b border-violet-400 dark:border-violet-500 outline-none focus:border-violet-600 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none";
      return (
        <div
          data-ss-row={segWordId}
          className="flex-none pr-2 self-stretch flex flex-col items-end"
          style={{ minWidth: "5.5rem" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-0.5" style={{ paddingTop: labelPaddingTop }}>
            <input
              type="number"
              min={0}
              data-ss-stresses
              defaultValue={stresses}
              onBlur={commit}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); e.stopPropagation(); }}
              className={inputClass}
              title={t("verse.stresses")}
            />
            <span className="opacity-50 text-sm">/</span>
            <input
              type="number"
              min={0}
              data-ss-syllables
              defaultValue={syllables}
              onBlur={commit}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); e.stopPropagation(); }}
              className={inputClass}
              title={t("verse.syllables")}
            />
            {override && (
              <button
                type="button"
                onClick={() => onResetSyllableStressOverride?.(segWordId)}
                title={t("verse.resetCount")}
                className="text-stone-400 hover:text-red-500 dark:hover:text-red-400 text-xs leading-none ml-0.5 shrink-0"
              >↺</button>
            )}
          </div>
        </div>
      );
    }

    return (
      <div
        className="flex-none pr-2 self-stretch flex flex-col items-end"
        style={{ minWidth: "3.5rem" }}
      >
        <span
          className={[
            "text-sm font-mono tabular-nums whitespace-nowrap",
            override ? "text-violet-500 dark:text-violet-400" : "text-stone-400 dark:text-stone-600",
          ].join(" ")}
          style={{ paddingTop: labelPaddingTop }}
          title={`${stresses} stress${stresses === 1 ? "" : "es"} · ${syllables} syllable${syllables === 1 ? "" : "s"}${override ? " (edited)" : ""}`}
        >
          {stresses}<span className="opacity-50 mx-0.5">/</span>{syllables}
        </span>
      </div>
    );
  }

  // Returns the appropriate separator for a paragraph-starting word:
  // scene break → solid HR + heading; regular paragraph break → dashed line.
  function renderSegSeparator(wordId: string): React.ReactNode {
    if ((sceneBreakMap.get(wordId)?.length ?? 0) > 0) return renderSceneSeparator(wordId);
    const hasHorizontalLine = horizontalLineIds.has(wordId);
    // Rows driven by translation paragraphs are keyed by a `tv:ABBR:…` token id;
    // their break/line toggles go through the translation handlers.
    const tvAbbr = wordId.startsWith("tv:") ? wordId.split(":")[1] : null;
    if (editingHorizontalLines) {
      const breakWord = words.find((w) => w.wordId === wordId);
      return (
        <div className="relative flex items-center mb-2">
          <div className="flex-1 border-t-2 border-sky-400" />
          {(breakWord || tvAbbr) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (tvAbbr) onToggleTranslationHorizontalLine(wordId, tvAbbr);
                else if (breakWord) onSelectWord(breakWord);
              }}
              title={hasHorizontalLine ? t("verse.removeHLine") : t("verse.addHLine")}
              className={[
                "mx-1 flex items-center justify-center w-4 h-4 rounded-full text-white text-[11px] leading-none shrink-0",
                hasHorizontalLine ? "bg-sky-500 hover:bg-sky-600" : "bg-stone-300 dark:bg-stone-600 hover:bg-sky-400",
              ].join(" ")}
            >
              {hasHorizontalLine ? "×" : "+"}
            </button>
          )}
          <div className="flex-1 border-t-2 border-sky-400" />
        </div>
      );
    }
    if (hasHorizontalLine) {
      return (
        <div
          className="w-full border-t-2 mb-2 border-stone-400 dark:border-stone-500"
          aria-hidden="true"
        />
      );
    }
    if (editingParagraphs) {
      const breakWord = words.find((w) => w.wordId === wordId);
      return (
        <div className="relative flex items-center mb-2">
          <div className="flex-1 border-t border-dashed border-amber-400" />
          {(breakWord || tvAbbr) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (tvAbbr) onToggleTranslationParagraphBreak(wordId, tvAbbr);
                else if (breakWord) onSelectWord(breakWord);
              }}
              title={t("verse.removeParaBreak")}
              className="mx-1 flex items-center justify-center w-4 h-4 rounded-full bg-amber-400 text-white text-[11px] leading-none hover:bg-amber-500 shrink-0"
            >
              ×
            </button>
          )}
          <div className="flex-1 border-t border-dashed border-amber-400" />
        </div>
      );
    }
    return (
      <div
        className="w-full border-t border-dashed mb-2 border-stone-300 dark:border-stone-600"
        aria-hidden="true"
      />
    );
  }

  // ── Word runs ───────────────────────────────────────────────────────────
  type SegRun = { inlineSec: SpeechSection | null; words: Word[] };

  // For words that only partially fall inside a speech section (the section starts
  // or ends mid-segment), we render them with an inline background tint + a small
  // delete badge.  With nested sections the "inline" section is the innermost one
  // that is NOT already shown as a full-segment box layer.
  function computeRuns(seg: Word[], layers: LayerData[]): SegRun[] {
    const segSecIds = new Set(layers.map((l) => l.segSpeech.id));
    const runs: SegRun[] = [];
    seg.forEach((w) => {
      const secs = wordSpeechMap.get(w.wordId) ?? [];
      // Pick the innermost (last) section that isn't a segment-level layer
      const inlineSec = [...secs].reverse().find((s) => !segSecIds.has(s.id)) ?? null;
      const last = runs[runs.length - 1];
      if (last && last.inlineSec?.id === inlineSec?.id) last.words.push(w);
      else runs.push({ inlineSec, words: [w] });
    });
    return runs;
  }

  // ── Tag-group helpers ────────────────────────────────────────────────────
  // Group adjacent words that share the same character-ref AND word-tag so they
  // can be wrapped in a single styled span — producing a continuous highlight /
  // outline box instead of separate per-word rings.

  type WordGroup = {
    charRef: CharacterRef | null;
    wordTagRef: WordTagRef | null;
    wordTag: WordTag | null;
    words: Word[];
  };

  // Hebrew maqqef (־) glues two words together with no space; the following
  // word's <w> is adjacent in the source text, so suppress the inter-word gap.
  const MAQQEF = "־";
  function endsWithMaqqef(word: Word): boolean {
    return (word.surfaceText ?? "").replace(/\//g, "").endsWith(MAQQEF);
  }

  // Resolves a word-tag-ref's tag, but treats a "passage"-scoped tag as absent
  // once this verse (book/chapter/verseNum are constant for this whole
  // VerseDisplay render) falls outside the passage's actual start/end verse —
  // chapterFallsInPassage alone only clips at chapter granularity, so e.g. a
  // tag scoped to "Gen 1:1–2:3" would otherwise stay visible through all of
  // chapter 2 rather than just verse 3.
  function resolveTag(tagId: number): WordTag | null {
    const wt = wordTagMap.get(tagId) ?? null;
    if (!wt) return null;
    if (wt.corpusType === "passage" && wt.corpusPassageId != null) {
      const bounds = passageBoundsById?.get(wt.corpusPassageId);
      if (bounds && !wordFallsInPassageRange(bounds, book, chapter, verseNum)) return null;
    }
    return wt;
  }

  // Same clipping as resolveTag(), for "passage"-scoped characters.
  function resolveCharacter(characterId: number): Character | null {
    const c = characterMap.get(characterId) ?? null;
    if (!c) return null;
    if (c.corpusType === "passage" && c.corpusPassageId != null) {
      const bounds = passageBoundsById?.get(c.corpusPassageId);
      if (bounds && !wordFallsInPassageRange(bounds, book, chapter, verseNum)) return null;
    }
    return c;
  }

  function computeWordGroups(words: Word[]): WordGroup[] {
    const groups: WordGroup[] = [];
    for (const word of words) {
      const cr  = characterRefMap.get(word.wordId) ?? null;
      const wtr = wordTagRefMap.get(word.wordId)   ?? null;
      const wt  = wtr ? resolveTag(wtr.tagId) : null;
      const crKey  = cr  ? `${cr.character1Id}:${cr.character2Id ?? ""}` : "";
      const last   = groups[groups.length - 1];
      const lastCrKey = last?.charRef
        ? `${last.charRef.character1Id}:${last.charRef.character2Id ?? ""}`
        : "";
      const sameGroup =
        last &&
        crKey === lastCrKey &&
        (last.wordTagRef?.tagId ?? null) === (wtr?.tagId ?? null);
      if (sameGroup) {
        last.words.push(word);
      } else {
        groups.push({ charRef: cr, wordTagRef: wtr, wordTag: wt, words: [word] });
      }
    }
    return groups;
  }

  // Word ids whose TRAILING space should carry the closure-weak underline —
  // i.e. this word and the very next word in the run are both covered by the
  // same "closure — weak" range, so the gap between them needs the line too
  // (individual words already get it via WordToken's own poetryClosureWeak
  // prop; this just fills in the gaps so the line reads as one continuous
  // stroke instead of one dash per word). Computed over the run's full word
  // list, independent of the charRef/tag grouping below, since a closure
  // range has nothing to do with those groupings.
  function computeClosureWeakConnectsNext(words: Word[]): Set<string> {
    const set = new Set<string>();
    if (!poetryClosureWeakSet) return set;
    for (let i = 0; i < words.length - 1; i++) {
      if (poetryClosureWeakSet.has(words[i].wordId) && poetryClosureWeakSet.has(words[i + 1].wordId)) {
        set.add(words[i].wordId);
      }
    }
    return set;
  }

  const closureWeakSpaceStyle: React.CSSProperties = {
    textDecorationLine:      "underline",
    textDecorationStyle:     "solid",
    textDecorationColor:     POETRY_COLORS.closure,
    textDecorationThickness: "7.5px",
    textUnderlineOffset:     "0.35em",
  };

  function renderWordGroups(words: Word[]): React.ReactNode {
    const groups = computeWordGroups(words);
    const closureWeakConnectsNext = computeClosureWeakConnectsNext(words);
    const elements: React.ReactNode[] = [];

    groups.forEach((group, gi) => {
      const { charRef, wordTagRef: groupWtr, wordTag, words: gWords } = group;

      const isCharHighlighted =
        charRef != null &&
        ((resolveCharacter(charRef.character1Id) != null && highlightCharIds.has(charRef.character1Id)) ||
          (charRef.character2Id != null &&
            resolveCharacter(charRef.character2Id) != null &&
            highlightCharIds.has(charRef.character2Id)));

      const isTagHighlighted =
        wordTag != null && highlightWordTagIds.has(wordTag.id);

      // Build the wrapper style for this group
      const wrapperStyle: React.CSSProperties = {};
      if (isCharHighlighted) {
        wrapperStyle.backgroundColor = "rgba(253, 224, 71, 0.45)";
        wrapperStyle.borderRadius = "3px";
      }
      if (wordTag && !isCharHighlighted) {
        wrapperStyle.backgroundColor = isTagHighlighted
          ? `${wordTag.color}55`
          : `${wordTag.color}28`;
        wrapperStyle.borderRadius = "3px";
      }

      const hasStyle = isCharHighlighted || wordTag != null;

      // Render words inside the group (spaces between them are INSIDE the
      // wrapper, so the background fills the inter-word gap).

      // Build underline style for inter-word spaces when a character tag is active.
      const char1 = charRef ? resolveCharacter(charRef.character1Id) : null;
      const char2 = charRef?.character2Id != null ? resolveCharacter(charRef.character2Id) : null;
      const spaceUnderlineStyle: React.CSSProperties | undefined = char1 && char2 ? {
        backgroundImage: `repeating-linear-gradient(to right, ${char1.color} 0px, ${char1.color} 4px, ${char2.color} 4px, ${char2.color} 8px)`,
        backgroundSize: "100% 2px",
        backgroundPosition: "center bottom",
        backgroundRepeat: "no-repeat",
        paddingBottom: isHebrew ? "6px" : "2px",
      } : char1 ? {
        backgroundImage: `linear-gradient(to right, ${char1.color}, ${char1.color})`,
        backgroundSize: "100% 2px",
        backgroundPosition: "center bottom",
        backgroundRepeat: "no-repeat",
        paddingBottom: isHebrew ? "6px" : "2px",
      } : undefined;

      const isInterlinear = displayMode === "interlinear";
      // Gated on isInterlinear too: interlinearSubMode stays set to a dataset
      // (or constituent) even after switching back to Clean/Color, so without
      // this the grouped label overlay (and its highlight) kept rendering
      // outside Interlinear mode until the component remounted (e.g.
      // navigating chapters).
      const isDatasetMode = isInterlinear && typeof interlinearSubMode === "object" && interlinearSubMode.type === "dataset";
      const isConstituentGroupMode = isInterlinear && interlinearSubMode === "constituent";
      // Word grouping (New/Edit/Save grouping) is shared by two features —
      // custom datasets and built-in constituent labeling — since only one
      // can be active at a time. Resolve to whichever is active so the rest
      // of the rendering below doesn't need to branch per-feature.
      const activeGroupMap = isDatasetMode ? datasetGroupMap : isConstituentGroupMode ? constituentGroupMap : undefined;
      const activeValueMap = isDatasetMode ? datasetEntryMap : isConstituentGroupMode ? constituentLabelMap : undefined;
      const activeLabelColors = isDatasetMode ? datasetLabelColors : new Map<string, string>();
      const isGroupingCapableMode = isDatasetMode || isConstituentGroupMode;

      // One word token with every per-word markup prop resolved for `word`.
      // Used for each running-text word and, nested beneath it, for each of
      // its OSHB Qere words — so a Qere carries the same markup as any word.
      function renderToken(word: Word, o: {
        charRef: CharacterRef | null;
        wtr: WordTagRef | null;
        highlightBg: string | undefined;
        isQere?: boolean;
        renderQere?: (q: Word) => React.ReactNode;
      }): React.ReactNode {
        return (
          <WordToken
            word={word}
            isQere={o.isQere}
            renderQere={o.renderQere}
            displayMode={displayMode}
            grammarFilter={grammarFilter}
            colorRules={colorRules}
            onSelect={onSelectWord}
            selectedWordId={selectedWordId}
            showTooltip={showTooltips}
            useLinguisticTerms={useLinguisticTerms}
            editingParagraphs={editingParagraphs}
            editingHorizontalLines={editingHorizontalLines}
            characterRef={o.charRef}
            characterMap={characterMap}
            editingRefs={editingRefs}
            editingSpeech={editingSpeech}
            isRangeStart={word.wordId === speechRangeStartWordId || word.wordId === tagRangeStartWordId || word.wordId === wordCompareRangeStartWordId || word.wordId === closureRangeStart || word.wordId === requirednessRangeStart || word.wordId === requirednessResolvingStart}
            highlightCharIds={highlightCharIds}
            synopticMarkColor={synopticWordMarkColorMap?.get(word.wordId) ?? null}
            editingWordCompare={editingWordCompare}
            wordTagRef={o.wtr}
            wordTagMap={wordTagMap}
            editingWordTags={editingWordTags}
            highlightWordTagIds={highlightWordTagIds}
            wordFormatting={wordFormattingMap.get(word.wordId) ?? null}
            editingFormatting={editingFormatting}
            tcMark={tcMarkMap?.get(word.wordId) ?? null}
            interlinearSubMode={interlinearSubMode}
            constituentLabel={constituentLabelMap.get(word.wordId)}
            datasetValue={datasetEntryMap.get(word.wordId)}
            datasetDirection={datasetDirection}
            suppressDatasetValueDisplay={!!activeGroupMap?.get(word.wordId)}
            transliterationFormat={transliterationFormatMap.get(word.wordId)}
            onSaveConstituentLabel={onSaveConstituentLabel}
            onSaveDatasetEntry={onSaveDatasetEntry}
            onSaveTransliterationFormat={onSaveTransliterationFormat}
            onLemmaClick={onLemmaClick}
            showVowels={showVowels}
            showCantillation={showCantillation}
            wordHighlightBg={o.highlightBg}
            datasetGroupingActive={isGroupingCapableMode && datasetGroupingActive}
            isPendingGroupMember={isGroupingCapableMode && pendingGroupWordIds.has(word.wordId)}
            onToggleDatasetGroupMember={onToggleDatasetGroupMember}
            poetryMarkContinuation={poetryWordMarkMap?.get(word.wordId)?.continuation ?? null}
            poetryMarkRequiredness={poetryWordMarkMap?.get(word.wordId)?.requiredness ?? null}
            poetryRequirednessUnderline={poetryRequirednessUnderlineSet?.has(word.wordId) ?? false}
            poetryClosureWeak={poetryClosureWeakSet?.has(word.wordId) ?? false}
            poetryClosureComplete={poetryClosureCompleteSet?.has(word.wordId) ?? false}
            showPoetryNote={showPoetryNotes && !!poetryNoteMap?.has(word.wordId)}
            poetryNoteText={poetryNoteMap?.get(word.wordId) ?? null}
            openPoetryNoteMark={openPoetryNoteMarkByWord?.get(word.wordId) ?? null}
            openPoetryNoteGroupMembers={openPoetryNoteGroupMembersByWord?.get(word.wordId) ?? null}
            openPoetryNoteHasMissingArrow={openPoetryNoteHasMissingArrowByWord?.get(word.wordId) ?? false}
            onSavePoetryNote={onSavePoetryNote}
            onDeletePoetryMark={onDeletePoetryMark}
            onClosePoetryNote={onClosePoetryNote}
            onSelectRequirednessResolving={onSelectRequirednessResolving}
            onAddWordToSimilarityGroup={onAddWordToSimilarityGroup}
            onSaveSimilarityGroup={onSaveSimilarityGroup}
            onDeleteSimilarityWord={onDeleteSimilarityWord}
            onRestoreSimilarityArrows={onRestoreSimilarityArrows}
            editingPoetrySimilarity={editingPoetrySimilarity}
            pendingSimilarityAnchor={pendingSimilarityAnchor}
            onGraphemeClick={onGraphemeClick ? (wordId, idx, shiftHeld) => onGraphemeClick(wordId, idx, shiftHeld, wordToParaStart.get(wordId) ?? wordId) : undefined}
            similarityMark={similarityMarkByWord?.get(word.wordId) ?? null}
            onClickSimilarityMark={onClickSimilarityMark}
          />
        );
      }

      function renderWord(word: Word, wi: number): React.ReactNode {
        // Merge in the closure-weak underline for this word's trailing space
        // when it connects to the next word of the same range — on top of
        // (not instead of) any char-ref underline the space already carries.
        const wordSpaceStyle: React.CSSProperties | undefined = closureWeakConnectsNext.has(word.wordId)
          ? { ...spaceUnderlineStyle, ...closureWeakSpaceStyle }
          : spaceUnderlineStyle;
        const wordHasAtnach =
          showAtnachBreaks &&
          isHebrew &&
          (word.surfaceText ?? "").includes("\u0591");
        const isSearchHit  = searchHits?.has(word.wordId) ?? false;
        const isFindHit    = findHits?.has(word.wordId) ?? false;
        const isFindFocus  = findFocusId != null && findFocusId === word.wordId;
        const wrapperBg = isFindFocus
          ? "rgba(251, 146, 60, 0.65)"   // orange — current focus
          : isFindHit
            ? "rgba(251, 191, 36, 0.45)" // yellow — other hits
            : isSearchHit
              ? "rgba(251, 191, 36, 0.4)"
              : undefined;
        const isLastInGroup = wi === gWords.length - 1;
        // Each Qere gets its own markup, resolved exactly as for a word in
        // its own one-word group (tag tint / character highlight / search).
        const renderQere = word.qere?.length
          ? (q: Word) => {
              const qCr  = characterRefMap.get(q.wordId) ?? null;
              const qWtr = wordTagRefMap.get(q.wordId) ?? null;
              const qWt  = qWtr ? resolveTag(qWtr.tagId) : null;
              const qCharHi = qCr != null &&
                ((resolveCharacter(qCr.character1Id) != null && highlightCharIds.has(qCr.character1Id)) ||
                  (qCr.character2Id != null && resolveCharacter(qCr.character2Id) != null && highlightCharIds.has(qCr.character2Id)));
              const qSearchBg = findFocusId === q.wordId
                ? "rgba(251, 146, 60, 0.65)"
                : findHits?.has(q.wordId)
                  ? "rgba(251, 191, 36, 0.45)"
                  : searchHits?.has(q.wordId) ? "rgba(251, 191, 36, 0.4)" : undefined;
              const qPending = isGroupingCapableMode && pendingGroupWordIds.has(q.wordId);
              const qSaved = activeGroupMap?.get(q.wordId);
              const qDatasetBg = qPending
                ? "rgba(37, 99, 235, 0.35)"
                : qSaved ? resolvedDatasetColor(activeValueMap?.get(q.wordId) ?? qSaved, activeLabelColors) : undefined;
              const qBg = qSearchBg
                ?? (qCharHi ? "rgba(253, 224, 71, 0.45)"
                  : qWt ? (highlightWordTagIds.has(qWt.id) ? `${qWt.color}55` : `${qWt.color}28`)
                  : undefined)
                ?? qDatasetBg;
              return renderToken(q, { charRef: qCr, wtr: qWtr, highlightBg: qBg, isQere: true });
            }
          : undefined;
        const isPendingGroupMember = isGroupingCapableMode && pendingGroupWordIds.has(word.wordId);
        const savedGroupId = activeGroupMap?.get(word.wordId);
        const datasetHighlightBg = isPendingGroupMember
          ? "rgba(37, 99, 235, 0.35)"
          : savedGroupId
            ? resolvedDatasetColor(activeValueMap?.get(word.wordId) ?? savedGroupId, activeLabelColors)
            : undefined;
        // In interlinear mode, highlights must be scoped to the source-text span
        // inside WordToken (not the outer wrapper, which covers both rows).
        const wordHighlightBg = isInterlinear
          ? (wrapperBg ?? (hasStyle ? wrapperStyle.backgroundColor as string | undefined : undefined) ?? datasetHighlightBg)
          : wrapperBg;
        return (
          <span
            key={word.wordId}
            style={(!isInterlinear && wrapperBg) ? { backgroundColor: wrapperBg, borderRadius: "2px" } : undefined}
          >
            {renderToken(word, { charRef, wtr: groupWtr, highlightBg: wordHighlightBg, renderQere })}
            {wordHasAtnach && (
              <span
                aria-hidden="true"
                style={{
                  display: "inline-block",
                  verticalAlign: "middle",
                  width: "1px",
                  height: "1.1em",
                  backgroundColor: "#7c3aed",
                  opacity: 0.55,
                  margin: "0 0.35em",
                }}
              />
            )}
            {!isLastInGroup && !endsWithMaqqef(word) && (
              wordSpaceStyle
                ? <span style={wordSpaceStyle}>{" "}</span>
                : " "
            )}
          </span>
        );
      }

      const inner = gWords.map((word, wi) => {
        const savedGroupId = activeGroupMap?.get(word.wordId);
        if (!savedGroupId) return renderWord(word, wi);

        // Contiguous runs of words sharing a grouping render as one unit, with
        // a single centered label spanning the run instead of a per-word value.
        const prevGid = wi > 0 ? activeGroupMap?.get(gWords[wi - 1].wordId) : undefined;
        if (savedGroupId === prevGid) return null; // consumed by the run's start below

        const runWords = [word];
        let j = wi + 1;
        while (j < gWords.length && activeGroupMap?.get(gWords[j].wordId) === savedGroupId) {
          runWords.push(gWords[j]);
          j++;
        }
        const groupValue = activeValueMap?.get(word.wordId);

        return (
          <span key={`grp-${word.wordId}`} className="word-interlinear-group" style={{ position: "relative", display: "inline-flex" }}>
            {runWords.map((w, k) => renderWord(w, wi + k))}
            {/* Centered label spanning the whole run. Purely a visual/click
                proxy — clicking it forwards to the run's first word's own
                (blank, since its value display is suppressed) interlinear
                label span, which already has the real click behavior:
                toggling group membership in grouping mode, or opening the
                value-edit popover otherwise. */}
            <span
              onClick={(e) => {
                e.stopPropagation();
                const wrapper = (e.currentTarget as HTMLElement).parentElement;
                wrapper?.querySelector<HTMLElement>(".word-parse")?.click();
              }}
              title={datasetGroupingActive ? t("verse.toggleGrouping") : t("verse.clickToEdit")}
              className={[
                "absolute left-0 right-0 bottom-0 text-center cursor-pointer rounded px-0.5",
                datasetGroupingActive
                  ? "hover:bg-blue-100 dark:hover:bg-blue-900/40"
                  : "hover:bg-stone-100 dark:hover:bg-stone-700",
              ].join(" ")}
              style={{
                fontFamily: isHebrew ? '"Ezra SIL", "SBL Hebrew", serif' : '"Gentium Plus", "GFS Didot", serif',
                fontSize: "0.72em",
                lineHeight: 1.2,
                color: "var(--interlinear-color)",
              }}
            >
              {groupValue}
            </span>
          </span>
        );
      });

      // Wrap in a styled span (or plain span when unstyled); space between
      // groups goes OUTSIDE so it isn't coloured by the adjacent group.
      const groupWrapperStyle = hasStyle
        ? (displayMode === "interlinear"
            ? { borderRadius: wrapperStyle.borderRadius }  // keep shape, drop bg (bg goes to text span)
            : wrapperStyle)
        : undefined;
      elements.push(
        <span key={gi} style={groupWrapperStyle}>
          {inner}
        </span>
      );
      if (gi < groups.length - 1 && !endsWithMaqqef(gWords[gWords.length - 1])) {
        const lastWordOfGroup = gWords[gWords.length - 1];
        elements.push(
          closureWeakConnectsNext.has(lastWordOfGroup.wordId)
            ? <span key={`sp-${gi}`} style={closureWeakSpaceStyle}>{" "}</span>
            : " "
        );
      }
    });

    return elements;
  }

  function renderRuns(runs: SegRun[]): React.ReactNode {
    return runs.map((run, ri) => {
      const runChar = run.inlineSec ? characterMap.get(run.inlineSec.characterId) : null;
      const runStyle: React.CSSProperties = runChar
        ? { backgroundColor: `${runChar.color}0C` } : {};
      return (
        <span key={ri} style={runStyle}>
          {renderWordGroups(run.words)}
          {runChar && editingSpeech && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDeleteSpeechSection(run.inlineSec!.id);
              }}
              className="inline-flex items-center justify-center w-4 h-4 rounded-full text-white text-[11px] leading-none ml-0.5 align-middle"
              style={{ backgroundColor: runChar.color, opacity: 0.85 }}
              title={`Delete "${runChar.name}" speech section`}
            >
              ×
            </button>
          )}
        </span>
      );
    });
  }

  // ── Single-column layout (no translation) ──────────────────────────────
  // Skip this early-return when a translation IS active but just has no text
  // for this verse yet — fall through to the two-column layout instead so
  // the placeholder column stays visible.
  if (translationTexts.length === 0 && !hasActiveTranslations) {
    const verseSpacingOverride = verseStartsNewParagraph && firstWordId
      ? lineSpacingMap?.get(firstWordId)
      : undefined;
    return (
      <div
        id={`verse-${verseNum}`}
        className={`${verseStartsNewParagraph && verseSpacingOverride === undefined ? (compactVerseSpacing ? "mt-2" : "mt-5") : ""} ${(speechContinuesIntoNext || annotContinuesIntoNext) ? "" : (compactVerseSpacing ? "mb-1.5" : "mb-4")}`}
        style={verseSpacingOverride !== undefined ? { marginTop: verseSpacingOverride } : undefined}
      >
        {showVerseSeparator && renderSegSeparator(firstWordId!)}
        {sourceSegments.map((seg, si) => {
          const { layers, isSegStart } = getSegSpeech(seg, si);
          const runs = computeRuns(seg, layers);
          const paraStartId = wordToParaStart.get(seg[0].wordId) ?? seg[0].wordId;
          const indentLevel = lineIndentMap.get(paraStartId) ?? 0;
          // ── Hanging-indent label and source elements ──────────────
          // Half-leading of the source text — pushes the verse label down so its
          // text visually aligns with the first character of the source line.
          // Uses --source-half-leading (set by parent, scales with lineHeightMultiplier);
          // falls back to the static value: Hebrew (lh=2.5) → 0.75×fontSize,
          //                                 Greek  (lh=2.25) → 0.625×fontSize.
          const labelPaddingTop = isHebrew
            ? "var(--source-half-leading, calc(0.75 * var(--hebrew-font-size, 1.375rem)))"
            : "var(--source-half-leading, calc(0.625 * var(--greek-font-size, 1.25rem)))";
          // ~3 characters (fits a 2-3 digit verse number) plus a 1-2 character
          // gap before the text — vs. the spacious 5rem default reading-view gutter.
          const verseLabelMinWidth = compactVerseLabels ? "3ch" : "5rem";

          const segLabelEl = editingIndents ? (
            <div className="flex items-start gap-0.5" data-seg-label={seg[0].wordId} style={{ minWidth: verseLabelMinWidth }}>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onSetSegmentIndent(paraStartId, Math.max(0, indentLevel - 1)); }}
                disabled={indentLevel === 0}
                className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                title={t("verse.decreaseIndent")}
              >−</button>
              <span className="text-teal-600 dark:text-teal-400 text-[10px] font-mono w-4 text-center select-none">
                {indentLevel > 0 ? indentLevel : "·"}
              </span>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onSetSegmentIndent(paraStartId, Math.min(6, indentLevel + 1)); }}
                disabled={indentLevel >= 6}
                className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                title={t("verse.increaseIndent")}
              >+</button>
            </div>
          ) : (
            <span
              className={[
                "text-stone-400 dark:text-stone-600 text-sm font-mono",
                si === 0 && onVerseClick
                  ? "cursor-pointer hover:text-stone-600 dark:hover:text-stone-400 transition-colors"
                  : "",
              ].join(" ")}
              data-seg-label={seg[0].wordId}
              data-osis-ref={`${book}.${chapter}.${verseNum}`}
              style={{ minWidth: verseLabelMinWidth, textAlign: isHebrew ? "right" : "left", paddingTop: labelPaddingTop }}
              onClick={si === 0 && onVerseClick ? () => onVerseClick(verseNum) : undefined}
              title={si === 0 && onVerseClick ? t("verse.scrollNotes") : undefined}
            >
              {paraLabels[si]}
              {si === 0 && hasIntertextualLink && onOpenIntertextual && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onOpenIntertextual(verseNum); }}
                  className="block mx-auto mt-0.5 text-stone-400 hover:text-amber-500 dark:text-stone-600 dark:hover:text-amber-400 transition-colors"
                  title={t("verse.viewIntertextual")}
                >
                  <IntertextualWebIcon size={9} />
                </button>
              )}
            </span>
          );
          const segSourceEl = (
            <span
              data-rst-text={seg[0].wordId}
              className={isHebrew ? "text-hebrew" : "text-greek"}
              lang={isHebrew ? "he" : "grc"}
              style={{
                // Grid items are blockified by CSS, so text-indent works here without display:block.
                // Hanging indent: "Xpx hanging" indents continuation lines without negative positioning,
                // so inline-flex interlinear chips on the first line are never displaced.
                paddingLeft:  !isHebrew && indentLevel > 0 ? `${indentLevel * 2}rem` : undefined,
                paddingRight: isHebrew  && indentLevel > 0 ? `${indentLevel * 2}rem` : undefined,
                // Synoptic View's narrow compact gutter has no room to spare
                // for a hanging indent, so wrapped lines start flush left there.
                textIndent:   compactVerseLabels ? undefined : (`${HANG_PX}px hanging` as React.CSSProperties["textIndent"]),
              }}
            >
              {renderRuns(runs)}
            </span>
          );

          // Suppress the dashed separator (and its margin) when this segment is a
          // continuation of the same speech box or annotation — no gap inside the box.
          // Use the outermost layer to decide: if it continues, no gap.
          const suppressSeparator = !editingParagraphs && !editingHorizontalLines && (
            (layers.length > 0 && !isSegStart) ||
            (annotationsBySegment?.get(seg[0].wordId) ?? []).some(e => !e.isStart)
          );

          // Line-group bracket spacing override — tightens the gap above this
          // line when it's closely grouped with the previous one. Only applies
          // where the mt-1 class would otherwise fire (si > 0, no suppression).
          const lineSpacingOverride = si > 0 && !suppressSeparator
            ? lineSpacingMap?.get(seg[0].wordId)
            : undefined;

          // Grid styles for the innermost box div (or the plain div when no layers).
          // Keep at least 1rem between the verse-label column and the text so Hebrew
          // text (where rstSourcePad stays 0) doesn't press flush against the label —
          // except in Synoptic View's compact gutter, which only needs a sliver.
          const gridStyle: React.CSSProperties = {
            gridTemplateColumns: "auto 1fr",
            columnGap: rstSourcePad || (compactVerseLabels ? "0.25rem" : "1rem"),
            ...(lineSpacingOverride !== undefined ? { marginTop: lineSpacingOverride } : {}),
          };
          const gridClass = `grid items-start${editingSpeech ? " cursor-crosshair" : ""}${editingAnnotations ? " cursor-pointer" : ""}${si > 0 && !suppressSeparator && lineSpacingOverride === undefined ? " mt-1" : ""}`;

          return (
            // data-rst-seg is used by RstRelationOverlay to measure segment position
            <div key={si} data-rst-seg={seg[0].wordId}>
              {/* Separator (scene or regular paragraph break) on a within-verse segment */}
              {si > 0 && !suppressSeparator && renderSegSeparator(seg[0].wordId)}
              {/* Flex wrapper: syllable/stress column (past the end of the RTL text) on
                  the left, the annotation column on the right of the text grid */}
              <div className="flex items-stretch">
                {renderSyllableStressColForSeg(seg)}
                <div className="flex-1 min-w-0">
                  {/* 2-column grid: label first, source second. For Hebrew (RTL) dir="rtl"
                      reverses visual column order so label appears on the RIGHT.
                      Nested speech boxes are rendered as concentric wrappers around this grid. */}
                  {wrapInSpeechLayers(
                    layers,
                    <>{segLabelEl}{segSourceEl}</>,
                    gridStyle,
                    gridClass,
                    { dir: isHebrew ? "rtl" : "ltr" }
                  )}
                </div>
                {renderAnnotationColForSeg(seg[0].wordId)}
                {renderPoetryColForSeg(seg[0].wordId)}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  // ── Three-column layout: source | label | translation ─────────────────
  // Pre-split translation tokens into paragraph segments (matching the source
  // paragraph structure) so that each source-paragraph row can carry its own
  // translation content — and the speech-box background spans all three cells.

  type TvSeg = { startIdx: number; tokens: string[] };
  // Render a token string that may contain  (bold-start) /  (bold-end) /
  //  (italic-start) /  (italic-end) private-use chars into an array of
  // React nodes with per-segment bold/italic <span>s and plain strings elsewhere.
  function renderInlineMarked(text: string): React.ReactNode {
    if (!text.includes("") && !text.includes("")) return text;
    type Seg = { text: string; bold: boolean; italic: boolean };
    const segs: Seg[] = [];
    let cur = "", bold = false, italic = false;
    for (const ch of text) {
      if      (ch === "") { if (cur) segs.push({ text: cur, bold, italic }); cur = ""; bold = true; }
      else if (ch === "") { if (cur) segs.push({ text: cur, bold, italic }); cur = ""; bold = false; }
      else if (ch === "") { if (cur) segs.push({ text: cur, bold, italic }); cur = ""; italic = true; }
      else if (ch === "") { if (cur) segs.push({ text: cur, bold, italic }); cur = ""; italic = false; }
      else cur += ch;
    }
    if (cur) segs.push({ text: cur, bold, italic });
    return segs.map(({ text: t, bold: b, italic: i }, idx) =>
      b || i
        ? <span key={idx} style={{ fontWeight: b ? "bold" : undefined, fontStyle: i ? "italic" : undefined }}>{t}</span>
        : t
    );
  }

  const allTvSegs = translationTexts.map(({ abbr, text, translationId, language, words: tvWords }) => {
    const encoded = encodeUsfmTokens(text);
    const embeddedFnCount = (encoded.match(/«fn»/g) ?? []).length;
    const tokens = tokenizeTranslationText(text);
    const segs: TvSeg[] = [];
    let cur: string[] = [];
    let curStart = 0;
    tokens.forEach((token, wi) => {
      if (wi > 0 && paragraphBreakIds.has(`tv:${abbr}:${book}.${chapter}.${verseNum}.${wi}`)) {
        segs.push({ startIdx: curStart, tokens: cur });
        cur = [];
        curStart = wi;
      }
      cur.push(token);
    });
    if (cur.length > 0) segs.push({ startIdx: curStart, tokens: cur });

    // Split LXX words into segments mirroring the tvSegs logic.
    type TvWordSeg = { startIdx: number; words: import("@/lib/db/source-schema").Word[] };
    const tvWordSegs: TvWordSeg[] = [];
    if (tvWords && tvWords.length > 0) {
      let wCur: typeof tvWords = [];
      let wStart = 0;
      tvWords.forEach((word, wi) => {
        if (wi > 0 && paragraphBreakIds.has(`tv:${abbr}:${book}.${chapter}.${verseNum}.${wi}`)) {
          tvWordSegs.push({ startIdx: wStart, words: wCur });
          wCur = [];
          wStart = wi;
        }
        wCur.push(word);
      });
      if (wCur.length > 0) tvWordSegs.push({ startIdx: wStart, words: wCur });
    }

    return { abbr, text, translationId, language, embeddedFnCount, tvSegs: segs, tvWords, tvWordSegs };
  });

  // Per-translation footnote letter counter (a, b, c…). Mutable during render.
  const fnCounters: Record<string, number> = {};

  // Interlinear datasets can attach a label under translation-text words too —
  // same wordId scheme (`tv:ABBR:Book.Ch.V.wi`) and same active dataset as
  // source words, just keyed by the translation's own token position instead
  // of a source Word. Gated on interlinear display mode + a dataset (not
  // constituent/lemma/strongs/morph/translit) being active, since those other
  // sub-modes describe properties only source words have.
  const isTvDatasetMode = displayMode === "interlinear"
    && typeof interlinearSubMode === "object" && interlinearSubMode.type === "dataset";

  const verseSpacingOverrideMulti = verseStartsNewParagraph && !(speechContinuesFromPrev || annotContinuesFromPrev) && firstWordId
    ? lineSpacingMap?.get(firstWordId)
    : undefined;

  return (
    <div
      id={`verse-${verseNum}`}
      className={`${
        (speechContinuesIntoNext || annotContinuesIntoNext) ? "" : "border-b border-[var(--border)]"
      } ${(speechContinuesFromPrev || annotContinuesFromPrev) ? "pt-0" : (compactVerseSpacing ? "pt-1.5" : "pt-4")} ${
        (speechContinuesIntoNext || annotContinuesIntoNext) ? "pb-0" : (compactVerseSpacing ? "pb-1.5" : "pb-4")
      } last:border-0${verseStartsNewParagraph && !(speechContinuesFromPrev || annotContinuesFromPrev) && verseSpacingOverrideMulti === undefined ? (compactVerseSpacing ? " mt-1.5" : " mt-4") : ""}`}
      style={verseSpacingOverrideMulti !== undefined ? { marginTop: verseSpacingOverrideMulti } : undefined}
    >
      {showVerseSeparator && renderSegSeparator(firstWordId!)}

      {/* Each source paragraph is its own 5-cell grid row so the speech-box
          background/border wraps the source, arc columns, label AND translation together. */}
      {sourceSegments.map((seg, si) => {
        const segKey = segKeys[si];
        const { layers, isSegStart } = getSegSpeech(seg, si);
        const runs = computeRuns(seg, layers);

        // Indent level needed both for source hanging-indent and translation padding
        const paraStartId = wordToParaStart.get(segKey) ?? segKey;
        const indentLevel = lineIndentMap.get(paraStartId) ?? 0;
        // When linked: T mirrors S via the fallback. When unlinked: T is independent;
        // fall back to 0 (not S) so T is never implicitly constrained by S.
        const tvIndentLevel = translationIndentMap?.get(paraStartId)
          ?? (indentsLinked ? indentLevel : 0);

        // Translation content for this row:
        //   • All rows except the last get only tvSegs[si] (if it exists).
        //   • The last source row gets tvSegs[si…end] (all remaining tv paragraphs).
        const tvRowContent = allTvSegs.map(({ abbr, text: tvFullText, translationId: tvTranslationId, language: tvLanguage, embeddedFnCount, tvSegs, tvWords, tvWordSegs }) => {
          const isLastRow = si === sourceSegments.length - 1;
          const rowSegs: TvSeg[] = si < sourceSegments.length - 1
            ? (tvSegs[si] ? [tvSegs[si]] : [])
            : tvSegs.slice(si);
          // LXX word segments for this row: row si gets tvWordSegs[si]; last row gets overflow.
          const rowWordSegs = tvWordSegs.length > 0
            ? (isLastRow ? tvWordSegs.slice(si) : (tvWordSegs[si] ? [tvWordSegs[si]] : []))
            : [];
          // Only show footnote anchors when there are visible footnotes for this translation.
          // translationFootnotes is passed as [] by the parent when showFootnotes is false.
          const showFnAnchors = translationFootnotes.some((f) => f.translationId === tvTranslationId);

          // Verse-level translation paragraph separator (first row only)
          const tvStartsNewParagraph = si === 0
            && paragraphBreakIds.has(`tv:${abbr}:${book}.${chapter}.${verseNum}.0`);
          const tvHasHorizontalLine = si === 0
            && horizontalLineIds.has(`tv:${abbr}:${book}.${chapter}.${verseNum}.0`);

          // ── Translation edit mode: show a plain textarea for direct text editing ──
          if (editingTranslation || editingTranslationSource) {
            if (!isLastRow) return null; // only show edit area in the last (or only) row
            return (
              <div key={abbr}>
                {translationTexts.length > 1 && (
                  <span className={[
                    "block text-[10px] font-mono font-semibold uppercase tracking-wider mb-0.5",
                    editingTranslationSource
                      ? "text-amber-500 dark:text-amber-400"
                      : "text-stone-400 dark:text-stone-500",
                  ].join(" ")}>
                    {abbr}{editingTranslationSource ? " · USFM" : ""}
                  </span>
                )}
                {editingTranslationSource && translationTexts.length === 1 && (
                  <span className="block text-[10px] font-mono font-semibold text-amber-500 dark:text-amber-400 uppercase tracking-wider mb-0.5">
                    {t("verse.usfmSource")}
                  </span>
                )}
                <TranslationTextarea
                  key={`${abbr}-${verseNum}-${editingTranslationSource ? "src" : "edit"}`}
                  initialText={tvFullText}
                  abbr={abbr}
                  book={book}
                  chapter={chapter}
                  verseNum={verseNum}
                  onSave={(a, v, t) => onUpdateTranslationVerse?.(a, book, chapter, v, t)}
                  onCancel={(a, v) => onCancelTranslationVerse?.(a, book, chapter, v)}
                  sourceMode={editingTranslationSource}
                />
              </div>
            );
          }

          const hasContent = rowSegs.length > 0;

          return (
            <div key={abbr} className="relative">
              {(tvStartsNewParagraph || tvHasHorizontalLine || (si === 0 && editingHorizontalLines)) && (
                editingHorizontalLines ? (
                  <div className="relative flex items-center mb-1">
                    <div className="flex-1 border-t-2 border-sky-400" />
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onToggleTranslationHorizontalLine(`tv:${abbr}:${book}.${chapter}.${verseNum}.0`, abbr); }}
                      title={tvHasHorizontalLine ? t("verse.removeHLine") : t("verse.addHLine")}
                      className={[
                        "mx-1 flex items-center justify-center w-4 h-4 rounded-full text-white text-[11px] leading-none shrink-0",
                        tvHasHorizontalLine ? "bg-sky-500 hover:bg-sky-600" : "bg-stone-300 dark:bg-stone-600 hover:bg-sky-400",
                      ].join(" ")}
                    >
                      {tvHasHorizontalLine ? "×" : "+"}
                    </button>
                    <div className="flex-1 border-t-2 border-sky-400" />
                  </div>
                ) : tvHasHorizontalLine ? (
                  <div className="w-full border-t-2 mb-1 border-stone-400 dark:border-stone-500" aria-hidden="true" />
                ) : editingParagraphs ? (
                  <div className="relative flex items-center mb-1">
                    <div className="flex-1 border-t border-dashed border-amber-400" />
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onToggleTranslationParagraphBreak(`tv:${abbr}:${book}.${chapter}.${verseNum}.0`, abbr); }}
                      title={t("verse.removeParaBreak")}
                      className="mx-1 flex items-center justify-center w-4 h-4 rounded-full bg-amber-400 text-white text-[11px] leading-none hover:bg-amber-500 shrink-0"
                    >
                      ×
                    </button>
                    <div className="flex-1 border-t border-dashed border-amber-400" />
                  </div>
                ) : (
                  <div className="w-full border-t border-dashed mb-1 border-stone-300 dark:border-stone-600" aria-hidden="true" />
                )
              )}
              {/* LXX word-token rendering (when words are attached to the entry).
                  Uses a <div>, not <p> — ParseTooltip renders a <div> on hover, and
                  a <div> descendant of <p> is invalid HTML (hydration error). */}
              {rowWordSegs.length > 0 && (
                <div
                  className="text-greek"
                  style={{
                    color: "var(--foreground)",
                    lineHeight: "var(--translation-line-height, var(--source-row-height, 1.625))",
                    paddingLeft: tvIndentLevel > 0 ? `${tvIndentLevel * 2}rem` : undefined,
                    cursor: (editingParagraphs || editingHorizontalLines) ? "crosshair" : undefined,
                  }}
                >
                  {rowWordSegs.flatMap((wordSeg, segIdx) =>
                    wordSeg.words.map((lxxWord, localWi) => {
                      const globalWi = wordSeg.startIdx + localWi;
                      const tvWordId = `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi}`;
                      const isInterSegBreak = segIdx > 0 && localWi === 0;
                      const hasHorizontalLine = isInterSegBreak && horizontalLineIds.has(tvWordId);
                      const isLastInSeg = localWi === wordSeg.words.length - 1;
                      const isLastOverall = segIdx === rowWordSegs.length - 1 && isLastInSeg;

                      // ── TC overline (uses raw LXX word ID) ──────────────────
                      const tcMark = tcMarkMap?.get(lxxWord.wordId) ?? null;
                      const TC_COLORS: Record<string, string> = {
                        lxx_unique: "#16a34a", mt_unique: "#dc2626", same_different: "#ca8a04",
                      };

                      // ── Character ref underline (uses tv: word ID) ───────────
                      const ref = characterRefMap.get(tvWordId);
                      const char1 = ref ? resolveCharacter(ref.character1Id) : null;
                      const char2 = ref?.character2Id != null ? resolveCharacter(ref.character2Id) : null;
                      const underlineStyle: React.CSSProperties = char1 && char2 ? {
                        backgroundImage: `repeating-linear-gradient(to right, ${char1.color} 0px, ${char1.color} 4px, ${char2.color} 4px, ${char2.color} 8px)`,
                        backgroundSize: "100% 2px",
                        backgroundPosition: "center bottom",
                        backgroundRepeat: "no-repeat",
                        paddingBottom: "2px",
                      } : char1 ? {
                        backgroundImage: `linear-gradient(to right, ${char1.color}, ${char1.color})`,
                        backgroundSize: "100% 2px",
                        backgroundPosition: "center bottom",
                        backgroundRepeat: "no-repeat",
                        paddingBottom: "2px",
                      } : {};

                      // ── Word/concept tag highlight (uses tv: word ID) ─────────
                      const tvTagRef = wordTagRefMap.get(tvWordId);
                      const tvTag = tvTagRef ? resolveTag(tvTagRef.tagId) : null;
                      const isTvTagHighlighted = !!tvTag && highlightWordTagIds.has(tvTag.id);
                      const isTokenHighlighted = findHits?.has(tvWordId) ?? false;

                      // ── Look-ahead for annotation continuity ──────────────────
                      // Used to style the inter-word space so underlines/highlights
                      // are unbroken across consecutive same-annotation words.
                      const nextTvWordId = isLastOverall ? null
                        : `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi + 1}`;
                      const prevTvWordId = globalWi === 0 ? null
                        : `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi - 1}`;

                      const nextRef  = nextTvWordId ? characterRefMap.get(nextTvWordId) : null;
                      const sameCharAsNext = ref != null && nextRef != null &&
                        ref.character1Id === nextRef.character1Id &&
                        (ref.character2Id ?? null) === (nextRef.character2Id ?? null);

                      const prevRef  = prevTvWordId ? characterRefMap.get(prevTvWordId) : null;
                      const sameCharAsPrev = ref != null && prevRef != null &&
                        ref.character1Id === prevRef.character1Id &&
                        (ref.character2Id ?? null) === (prevRef.character2Id ?? null);

                      const nextTagRef  = nextTvWordId ? wordTagRefMap.get(nextTvWordId) : null;
                      const nextTag = nextTagRef ? resolveTag(nextTagRef.tagId) : null;
                      const sameTagAsNext = tvTag != null && nextTag != null && tvTag.id === nextTag.id;

                      const prevTagRef  = prevTvWordId ? wordTagRefMap.get(prevTvWordId) : null;
                      const prevTag = prevTagRef ? resolveTag(prevTagRef.tagId) : null;
                      const sameTagAsPrev = tvTag != null && prevTag != null && tvTag.id === prevTag.id;

                      // ── Formatting (bold / italic / underline) (uses tv: word ID) ─
                      const tvFormatting = wordFormattingMap.get(tvWordId);
                      const formattingStyle: React.CSSProperties = {
                        fontWeight: tvFormatting?.isBold ? "bold" : undefined,
                        fontStyle: tvFormatting?.isItalic ? "italic" : undefined,
                        textDecoration: tvFormatting?.isUnderline ? "underline" : undefined,
                        color: tvFormatting?.textColor ?? undefined,
                      };

                      // ── Combined background colour (with shaped border-radius) ─
                      const tagBgColor = tvTag
                        ? (isTvTagHighlighted ? `${tvTag.color}55` : `${tvTag.color}28`)
                        : null;
                      // Shape the border-radius so consecutive same-tag spans join seamlessly.
                      const tagBorderRadius = tagBgColor
                        ? (sameTagAsPrev && sameTagAsNext ? "0"
                          : sameTagAsPrev ? "0 3px 3px 0"
                          : sameTagAsNext ? "3px 0 0 3px"
                          : "3px")
                        : undefined;
                      const tvBgStyle: React.CSSProperties = isTokenHighlighted
                        ? { backgroundColor: "rgba(251, 191, 36, 0.45)", borderRadius: "3px" }
                        : tagBgColor && !isTokenHighlighted
                          ? { backgroundColor: tagBgColor, borderRadius: tagBorderRadius }
                          : {};

                      // ── Styled space for annotation continuity ────────────────
                      const spaceStyle: React.CSSProperties | undefined =
                        sameCharAsNext && char1
                          ? { ...underlineStyle, whiteSpace: "pre" }
                          : sameTagAsNext && tagBgColor
                          ? { backgroundColor: tagBgColor, whiteSpace: "pre" }
                          : undefined;

                      // ── Combined span style ───────────────────────────────────
                      const isLxxEditingMode = editingTc || editingParagraphs || editingHorizontalLines || editingFormatting ||
                        editingRefs || editingWordTags || editingArrows || editingScenes;
                      const isLxxSelected = !isLxxEditingMode && selectedWordId === lxxWord.wordId;

                      const spanStyle: React.CSSProperties = {
                        ...(tcMark ? {
                          textDecorationLine: "overline",
                          textDecorationStyle: "solid" as const,
                          textDecorationColor: TC_COLORS[tcMark] ?? "#888",
                          textDecorationThickness: "2.5px",
                        } : {}),
                        ...underlineStyle,
                        ...tvBgStyle,
                        ...formattingStyle,
                        cursor: editingTc || editingParagraphs || editingHorizontalLines || editingFormatting || editingRefs || editingWordTags || editingArrows
                          ? "crosshair" : "pointer",
                      };

                      const isTvRangeStart = tvWordId === tagRangeStartWordId;

                      // ── Click handler ─────────────────────────────────────────
                      const handleClick = editingTc
                        ? () => onTcMarkWord?.(lxxWord.wordId, lxxWord.textSource)
                        : editingParagraphs && globalWi > 0
                        ? () => onToggleTranslationParagraphBreak(tvWordId, abbr)
                        : editingHorizontalLines && globalWi > 0
                        ? () => onToggleTranslationHorizontalLine(tvWordId, abbr)
                        : editingArrows
                        ? () => onSelectArrowWordById?.(tvWordId)
                        : editingFormatting
                        ? () => onSelectTranslationWord(tvWordId, abbr)
                        : editingRefs
                        ? clusterPickingActive
                          ? (e: React.MouseEvent) => onSelectWord(lxxWord, e.shiftKey)
                          : (e: React.MouseEvent) => onSelectTranslationWord(tvWordId, abbr, e.shiftKey)
                        : editingWordTags
                        ? clusterPickingActive
                          ? (e: React.MouseEvent) => onSelectWord(lxxWord, e.shiftKey)
                          : (e: React.MouseEvent) => onSelectTranslationWord(tvWordId, abbr, e.shiftKey)
                        : editingScenes && firstWordId
                        ? (e: React.MouseEvent) => { e.stopPropagation(); if (!(sceneBreakMap.get(firstWordId)?.length)) onToggleSceneBreak?.(firstWordId, 1, verseNum); }
                        // Default (non-editing) mode: select the word so its morphology
                        // shows in the side panel, same as clicking a source-text word.
                        : (e: React.MouseEvent) => onSelectWord(lxxWord, e.shiftKey);

                      const lxxTokenClassName = [
                        "relative rounded px-0.5 -mx-0.5 transition-colors",
                        isLxxEditingMode
                          ? ""
                          : isLxxSelected
                            ? "bg-blue-100 dark:bg-blue-900 outline outline-2 outline-blue-400"
                            : "hover:bg-stone-100 dark:hover:bg-stone-800",
                      ].filter(Boolean).join(" ");

                      return (
                        <span key={lxxWord.wordId}>
                          {isInterSegBreak && (
                            <>
                              <br />
                              {editingHorizontalLines ? (
                                <div className="relative flex items-center w-full">
                                  <div className="flex-1 border-t-2 border-sky-400" />
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); onToggleTranslationHorizontalLine(tvWordId, abbr); }}
                                    title={hasHorizontalLine ? t("verse.removeHLine") : t("verse.addHLine")}
                                    className={[
                                      "mx-1 flex items-center justify-center w-4 h-4 rounded-full text-white text-[11px] leading-none shrink-0",
                                      hasHorizontalLine ? "bg-sky-500 hover:bg-sky-600" : "bg-stone-300 dark:bg-stone-600 hover:bg-sky-400",
                                    ].join(" ")}
                                  >{hasHorizontalLine ? "×" : "+"}</button>
                                  <div className="flex-1 border-t-2 border-sky-400" />
                                </div>
                              ) : hasHorizontalLine ? (
                                <div className="w-full border-t-2 border-stone-400 dark:border-stone-500" aria-hidden="true" />
                              ) : editingParagraphs && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); onToggleTranslationParagraphBreak(tvWordId, abbr); }}
                                  title={t("verse.removeParaBreak")}
                                  className="mx-1 flex items-center justify-center w-4 h-4 rounded-full bg-amber-400 text-white text-[11px] leading-none hover:bg-amber-500 shrink-0 inline-flex"
                                >×</button>
                              )}
                            </>
                          )}
                          <LxxWordSpan
                            word={lxxWord}
                            wordId={tvWordId}
                            style={spanStyle}
                            className={lxxTokenClassName}
                            isRangeStart={isTvRangeStart}
                            onClick={handleClick as React.MouseEventHandler<HTMLSpanElement> | undefined}
                            showTooltip={showTooltips && !isLxxEditingMode}
                            useLinguisticTerms={useLinguisticTerms}
                          />
                          {!isLastOverall && (
                            spaceStyle
                              ? <span style={spaceStyle}>{" "}</span>
                              : " "
                          )}
                        </span>
                      );
                    })
                  )}
                </div>
              )}
              {!tvWords && hasContent && (
                <p
                  className={tvLanguage === "trl" ? "text-transliteration" : undefined}
                  style={{
                    color: "var(--foreground)",
                    fontSize: "var(--translation-font-size, 0.875rem)",
                    lineHeight: "var(--translation-line-height, var(--source-row-height, 1.625))",
                    paddingLeft: tvIndentLevel > 0 ? `${tvIndentLevel * 2}rem` : undefined,
                    textIndent: compactVerseLabels ? undefined : (`${HANG_PX}px hanging` as React.CSSProperties["textIndent"]),
                  }}
                  onClick={editingScenes && firstWordId ? (e) => { e.stopPropagation(); if (!(sceneBreakMap.get(firstWordId)?.length)) onToggleSceneBreak?.(firstWordId, 1, verseNum); } : undefined}
                  title={editingScenes ? t("verse.addHeadingAbove") : undefined}
                >
                  {rowSegs.flatMap((tvSeg, segIdx) => {
                    // Renders one token's full <span key={globalWi}>...</span> —
                    // extracted (rather than inlined in a .map()) so a contiguous
                    // dataset-group run can call it per member below while still
                    // producing one centered overlay label for the whole run,
                    // instead of each member showing its own copy.
                    function renderTvToken(localWi: number, suppressLabel: boolean): { node: React.ReactNode; wordId: string } {
                      const token = tvSeg.tokens[localWi];
                      const globalWi = tvSeg.startIdx + localWi;
                      const wordId = `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi}`;

                      // ── Poetry notation (Gestalt) — same marks a source word can carry,
                      // anchored here by the translation token's own tv: id. Balance/Symmetry
                      // instead key off segKey (the paragraph row this translation text
                      // renders inside) — see onSelectPoetryWord below and renderPoetryColForSeg
                      // above. Closure (weak and complete) is anchored to whichever text was
                      // actually clicked, so it needs its own translation-side lookups: weak
                      // checks this token's (verse, wordIndex) against saved ranges (translation
                      // text isn't tokenized until here, so a member-id Set can't be
                      // precomputed by the caller the way it is for source); complete checks
                      // whether THIS tvSeg's own first word id was saved as a mark's start.
                      const tvPoetryContinuation = poetryWordMarkMap?.get(wordId)?.continuation ?? null;
                      const tvPoetryRequiredness = poetryWordMarkMap?.get(wordId)?.requiredness ?? null;
                      const tvPoetryNoteText = showPoetryNotes ? poetryNoteMap?.get(wordId) ?? null : null;
                      const tvClosureWeakRanges = poetryClosureWeakRangesByAbbr?.get(abbr);
                      const tvWeakKey = verseNum * 100000 + globalWi;
                      const tvPoetryClosureWeak = tvClosureWeakRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvWeakKey >= r.loKey && tvWeakKey <= r.hiKey
                      ) ?? false;
                      // Does this token's TRAILING space also need the underline —
                      // i.e. is the very next token (by verse/wordIndex, regardless of
                      // tvSeg boundaries) covered too, so the line reads as one
                      // continuous stroke instead of one dash per token.
                      const tvNextWeakKey = tvWeakKey + 1;
                      const tvPoetryClosureWeakConnectsNext = tvPoetryClosureWeak && (tvClosureWeakRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvNextWeakKey >= r.loKey && tvNextWeakKey <= r.hiKey
                      ) ?? false);
                      // Requiredness — underline: same (verse, wordIndex) range-membership
                      // check as closure-weak above, just against its own range map.
                      const tvRequirednessRanges = poetryRequirednessUnderlineRangesByAbbr?.get(abbr);
                      const tvPoetryRequirednessUnderline = tvRequirednessRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvWeakKey >= r.loKey && tvWeakKey <= r.hiKey
                      ) ?? false;
                      const tvPoetryRequirednessUnderlineConnectsNext = tvPoetryRequirednessUnderline && (tvRequirednessRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvNextWeakKey >= r.loKey && tvNextWeakKey <= r.hiKey
                      ) ?? false);
                      // Mirror image of ConnectsNext, checked against the PRECEDING token —
                      // in dataset mode each token gets its own margined .word-interlinear
                      // box (see tvWordInterlinearMarginStyle below), so a continuous
                      // underline needs BOTH sides of a connected boundary to drop their
                      // touching margin, not just the earlier token's trailing side.
                      const tvPrevWeakKey = tvWeakKey - 1;
                      const tvPoetryClosureWeakConnectsPrev = tvPoetryClosureWeak && (tvClosureWeakRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvPrevWeakKey >= r.loKey && tvPrevWeakKey <= r.hiKey
                      ) ?? false);
                      const tvPoetryRequirednessUnderlineConnectsPrev = tvPoetryRequirednessUnderline && (tvRequirednessRanges?.some(
                        (r) => r.book === book && r.chapter === chapter && tvPrevWeakKey >= r.loKey && tvPrevWeakKey <= r.hiKey
                      ) ?? false);
                      const tvSegFirstWordId = `tv:${abbr}:${book}.${chapter}.${verseNum}.${tvSeg.startIdx}`;
                      const tvPoetryClosureComplete =
                        localWi === tvSeg.tokens.length - 1 &&
                        (poetryClosureCompleteStartIds?.has(tvSegFirstWordId) ?? false);
                      const tvSimilarityMark = similarityMarkByWord?.get(wordId) ?? null;
                      // A closure-complete mark's map entry is keyed by its startWordId — this
                      // tvSeg's FIRST word — but the visible end-bar (and thus where a click
                      // should reopen the note) is the LAST word (tvPoetryClosureComplete,
                      // above). Look it up by the segment's first id but only surface it at
                      // that last-word position, mirroring the source-side remap in
                      // ChapterDisplay's openPoetryNoteMarkByWord.
                      const tvWordNoteRaw = openPoetryNoteMarkByWord?.get(wordId) ?? null;
                      const tvOpenPoetryNote =
                        tvWordNoteRaw && tvWordNoteRaw.principle === "closure" && tvWordNoteRaw.subtype === "complete"
                          ? null
                          : tvWordNoteRaw ?? (tvPoetryClosureComplete ? openPoetryNoteMarkByWord?.get(tvSegFirstWordId) ?? null : null);
                      // Similarity never hits the closure-complete remap above, so a direct
                      // wordId lookup always matches whichever branch produced tvOpenPoetryNote.
                      const tvOpenPoetryNoteGroupMembers = openPoetryNoteGroupMembersByWord?.get(wordId) ?? null;
                      const tvOpenPoetryNoteHasMissingArrow = openPoetryNoteHasMissingArrowByWord?.get(wordId) ?? false;
                      // Thickness is 200% thicker than the baseline (2.5px -> 7.5px), matching WordToken's poetryClosureStyle.
                      // text-decoration can only draw one line per token, so when both marks land
                      // on the same token, that combination switches to two stacked background
                      // stripes instead (Requiredness above, Closure at the original spot) — see
                      // tvPoetryDualUnderlineStyle below, mirrors WordToken.tsx's same fix.
                      const tvBothPoetryUnderlinesActive = tvPoetryClosureWeak && tvPoetryRequirednessUnderline;
                      const tvPoetryClosureStyle: React.CSSProperties = (tvPoetryClosureWeak && !tvBothPoetryUnderlinesActive) ? {
                        textDecorationLine:      "underline",
                        textDecorationStyle:     "solid",
                        textDecorationColor:     POETRY_COLORS.closure,
                        textDecorationThickness: "7.5px",
                        textUnderlineOffset:     "0.35em",
                      } : {};
                      // Same mechanism, gray, for Requiredness — underline.
                      const tvPoetryRequirednessStyle: React.CSSProperties = (tvPoetryRequirednessUnderline && !tvBothPoetryUnderlinesActive) ? {
                        textDecorationLine:      "underline",
                        textDecorationStyle:     "solid",
                        textDecorationColor:     POETRY_COLORS.requiredness,
                        textDecorationThickness: "7.5px",
                        textUnderlineOffset:     "0.35em",
                      } : {};
                      // Reserves its own room via paddingBottom (translation tokens are short —
                      // a compact word's natural line-height isn't tall enough to fit two lines
                      // below the text without one colliding with the glyphs), stacked flush
                      // (no gap) at a reduced thickness so the pair stays compact.
                      const tvPoetryDualUnderlineStyle: React.CSSProperties = tvBothPoetryUnderlinesActive ? {
                        backgroundImage: `linear-gradient(to right, ${POETRY_COLORS.requiredness}, ${POETRY_COLORS.requiredness}), linear-gradient(to right, ${POETRY_COLORS.closure}, ${POETRY_COLORS.closure})`,
                        backgroundSize: "100% 4px, 100% 4px",
                        backgroundPosition: "center bottom 4px, center bottom 0px",
                        backgroundRepeat: "no-repeat, no-repeat",
                        paddingBottom: "10px",
                      } : {};
                      const tvBothPoetryUnderlinesConnectNext = tvPoetryClosureWeakConnectsNext && tvPoetryRequirednessUnderlineConnectsNext;

                      // In dataset mode, every token (word/punctuation/space) gets wrapped
                      // in its own .word-interlinear box, which carries a 0.15em left/right
                      // margin (app/globals.css). text-decoration/background-image can't
                      // paint into a margin, so a closure/requiredness line that's supposed
                      // to run continuously across a word boundary gets a visible gap at
                      // every boundary. Drop the touching margin on whichever side(s) of
                      // this word's box actually continue the line — the space token
                      // between two connected words is unconditionally zero-margined below
                      // (VerseDisplay.tsx tvSpaceStyle rendering), so zeroing just the two
                      // word-side margins here closes the gap on both ends of that space.
                      const tvPoetryConnectsPrev = tvPoetryClosureWeakConnectsPrev || tvPoetryRequirednessUnderlineConnectsPrev;
                      const tvPoetryConnectsNext = tvPoetryClosureWeakConnectsNext || tvPoetryRequirednessUnderlineConnectsNext;
                      const tvWordInterlinearMarginStyle: React.CSSProperties | undefined =
                        isTvDatasetMode && (tvPoetryConnectsPrev || tvPoetryConnectsNext)
                          ? {
                              marginLeft:  tvPoetryConnectsPrev ? 0 : undefined,
                              marginRight: tvPoetryConnectsNext ? 0 : undefined,
                            }
                          : undefined;

                      const ref = characterRefMap.get(wordId);
                      const char1 = ref ? resolveCharacter(ref.character1Id) : null;
                      const char2 = ref?.character2Id != null
                        ? resolveCharacter(ref.character2Id)
                        : null;

                      const underlineStyle: React.CSSProperties = char1 && char2 ? {
                        backgroundImage: `repeating-linear-gradient(to right, ${char1.color} 0px, ${char1.color} 4px, ${char2.color} 4px, ${char2.color} 8px)`,
                        backgroundSize: "100% 2px",
                        backgroundPosition: "center bottom",
                        backgroundRepeat: "no-repeat",
                        paddingBottom: "2px",
                      } : char1 ? {
                        backgroundImage: `linear-gradient(to right, ${char1.color}, ${char1.color})`,
                        backgroundSize: "100% 2px",
                        backgroundPosition: "center bottom",
                        backgroundRepeat: "no-repeat",
                        paddingBottom: "2px",
                      } : {};

                      // Look ahead/behind for annotation continuity across spaces.
                      const nextWordId = `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi + 1}`;
                      const prevWordId = `tv:${abbr}:${book}.${chapter}.${verseNum}.${globalWi - 1}`;

                      // Character ref continuity
                      const nextRef = characterRefMap.get(nextWordId) ?? null;
                      const sameCharAsNext =
                        ref != null && nextRef != null &&
                        ref.character1Id === nextRef.character1Id &&
                        (ref.character2Id ?? null) === (nextRef.character2Id ?? null);

                      const isTokenHighlighted = highlightCharIds.size > 0 && ref != null && (
                        (resolveCharacter(ref.character1Id) != null && highlightCharIds.has(ref.character1Id)) ||
                        (ref.character2Id != null && resolveCharacter(ref.character2Id) != null && highlightCharIds.has(ref.character2Id))
                      );

                      const tvTagRef = wordTagRefMap.get(wordId);
                      const tvTag = tvTagRef ? resolveTag(tvTagRef.tagId) : null;
                      const isTvTagHighlighted = !!tvTag && highlightWordTagIds.has(tvTag.id);

                      // Word tag continuity
                      const nextTagRef = wordTagRefMap.get(nextWordId);
                      const nextTag = nextTagRef ? resolveTag(nextTagRef.tagId) : null;
                      const sameTagAsNext = tvTag != null && nextTag != null && tvTag.id === nextTag.id;

                      const prevTagRef = wordTagRefMap.get(prevWordId);
                      const prevTag = prevTagRef ? resolveTag(prevTagRef.tagId) : null;
                      const sameTagAsPrev = tvTag != null && prevTag != null && tvTag.id === prevTag.id;

                      // Find-in-page highlight takes top priority
                      const isTvFindFocus = findFocusId != null && findFocusId === wordId;
                      const isTvFindHit   = !isTvFindFocus && (findHits?.has(wordId) ?? false);

                      // Tag background color and shaped border-radius for continuity
                      const tagBgColor = tvTag
                        ? (isTvTagHighlighted ? `${tvTag.color}55` : `${tvTag.color}28`)
                        : null;
                      const tagBorderRadius = tagBgColor
                        ? (sameTagAsPrev && sameTagAsNext ? "0"
                          : sameTagAsPrev ? "0 3px 3px 0"
                          : sameTagAsNext ? "3px 0 0 3px"
                          : "3px")
                        : undefined;

                      // ── Interlinear dataset grouping — same per-word highlight as
                      // source-word groups (WordToken/renderWordGroups): each grouped
                      // word gets its own flat-rounded highlight, with no highlight on
                      // the space between words — source doesn't highlight that gap
                      // either, relying on the shared centered label + proximity to
                      // read as one group (the caller renders that shared label; see
                      // the run-detection loop below, which passes suppressLabel).
                      const tvSavedGroupId = isTvDatasetMode ? datasetGroupMap.get(wordId) : undefined;
                      const tvGroupValue = tvSavedGroupId != null
                        ? (datasetEntryMap.get(wordId) ?? tvSavedGroupId)
                        : undefined;
                      const isTvPendingGroupMember = isTvDatasetMode && (pendingGroupWordIds?.has(wordId) ?? false);
                      const tvDatasetHighlightBg = isTvPendingGroupMember
                        ? "rgba(37, 99, 235, 0.35)"
                        : tvSavedGroupId
                          ? resolvedDatasetColor(tvGroupValue!, datasetLabelColors)
                          : undefined;

                      // Background-colour highlight (find > char ref > word tag > dataset group)
                      const tvBgStyle: React.CSSProperties = isTvFindFocus
                        ? { backgroundColor: "rgba(251, 146, 60, 0.65)", borderRadius: "3px" }
                        : isTvFindHit
                          ? { backgroundColor: "rgba(251, 191, 36, 0.45)", borderRadius: "3px" }
                          : isTokenHighlighted
                            ? { backgroundColor: "rgba(253, 224, 71, 0.45)", borderRadius: "3px" }
                            : tagBgColor && !isTokenHighlighted
                              ? { backgroundColor: tagBgColor, borderRadius: tagBorderRadius }
                              : tvDatasetHighlightBg
                                ? { backgroundColor: tvDatasetHighlightBg, borderRadius: "3px" }
                                : {};

                      // Styled space: char-ref underline takes priority, then word-tag bg,
                      // then closure-weak (merged on top of either, not replacing it).
                      // Dataset grouping does NOT highlight the space between words.
                      const tvSpaceStyleBase: React.CSSProperties | undefined =
                        sameCharAsNext && char1
                          ? { ...underlineStyle, whiteSpace: "pre" }
                          : sameTagAsNext && tagBgColor
                          ? { backgroundColor: tagBgColor, whiteSpace: "pre" }
                          : undefined;
                      const tvSpaceStyle: React.CSSProperties | undefined = tvBothPoetryUnderlinesConnectNext
                        ? { ...tvSpaceStyleBase, ...tvPoetryDualUnderlineStyle, whiteSpace: "pre" }
                        : tvPoetryClosureWeakConnectsNext
                        ? { ...tvSpaceStyleBase, ...tvPoetryClosureStyle, whiteSpace: "pre" }
                        : tvPoetryRequirednessUnderlineConnectsNext
                        ? { ...tvSpaceStyleBase, ...tvPoetryRequirednessStyle, whiteSpace: "pre" }
                        : tvSpaceStyleBase;

                      // Within a tvSeg, localWi > 0 could still have a break (defensive)
                      const isMidVerseBreak = localWi > 0 && paragraphBreakIds.has(wordId);
                      // Between adjacent tvSegs in the same row: add a visual ¶ separator
                      const isInterSegBreak = segIdx > 0 && localWi === 0;
                      const hasHorizontalLine = (isMidVerseBreak || isInterSegBreak) && horizontalLineIds.has(wordId);

                      // ── Bold / italic / underline formatting for translation tokens ──
                      const tvFormatting = wordFormattingMap.get(wordId);
                      const tvFormattingStyle: React.CSSProperties = {
                        fontWeight: tvFormatting?.isBold ? "bold" : undefined,
                        fontStyle:  tvFormatting?.isItalic ? "italic" : undefined,
                        textDecoration: tvFormatting?.isUnderline ? "underline" : undefined,
                        color:      tvFormatting?.textColor ?? undefined,
                      };

                      const tokenClassName = editingPoetryNotation && !editingPoetrySimilarity
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-orange-50 dark:hover:bg-orange-950/40 transition-colors"
                        : editingArrows
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-slate-100 dark:hover:bg-slate-900/40 transition-colors"
                        : editingScenes
                        ? "cursor-pointer rounded px-0.5 -mx-0.5 hover:bg-violet-100 dark:hover:bg-violet-900/40 transition-colors"
                        : editingFormatting
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors"
                        : editingRefs
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-violet-100 dark:hover:bg-violet-900/40 transition-colors"
                        : editingParagraphs
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
                        : editingHorizontalLines
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-sky-100 dark:hover:bg-sky-900/40 transition-colors"
                        : editingSpeech
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-violet-100 dark:hover:bg-violet-900/40 transition-colors"
                        : editingWordTags
                        ? "cursor-crosshair rounded px-0.5 -mx-0.5 hover:bg-yellow-100 dark:hover:bg-yellow-900/40 transition-colors"
                        : undefined;

                      const isTvRangeStart = wordId === tagRangeStartWordId || wordId === closureRangeStart || wordId === requirednessRangeStart || wordId === requirednessResolvingStart;

                      const handleClick = editingPoetryNotation && !editingPoetrySimilarity
                        ? (e: React.MouseEvent) => { e.stopPropagation(); onSelectPoetryWord?.(wordId, segKey, tvSegFirstWordId, e.shiftKey); }
                        : editingArrows
                        ? () => onSelectArrowWordById?.(wordId)
                        : editingScenes
                        ? (e: React.MouseEvent) => { e.stopPropagation(); if (firstWordId && !(sceneBreakMap.get(firstWordId)?.length)) onToggleSceneBreak?.(firstWordId, 1, verseNum); }
                        : editingFormatting
                        ? (e: React.MouseEvent) => onSelectTranslationWord(wordId, abbr, e.shiftKey)
                        : editingRefs
                        ? (e: React.MouseEvent) => onSelectTranslationWord(wordId, abbr, e.shiftKey)
                        : editingParagraphs
                        ? () => onToggleTranslationParagraphBreak(wordId, abbr)
                        : editingHorizontalLines
                        ? () => onToggleTranslationHorizontalLine(wordId, abbr)
                        : editingSpeech
                        ? () => {
                            // Map clicked translation token to the correct source paragraph
                            let tvParaIdx = 0;
                            for (let j = 1; j <= globalWi; j++) {
                              if (paragraphBreakIds.has(
                                `tv:${abbr}:${book}.${chapter}.${verseNum}.${j}`
                              )) tvParaIdx++;
                            }
                            const srcSeg = sourceSegments[
                              Math.min(tvParaIdx, sourceSegments.length - 1)
                            ];
                            if (srcSeg?.[0]) onSelectWord(srcSeg[0]);
                          }
                        : editingWordTags
                        ? (e: React.MouseEvent) => onSelectTranslationWord(wordId, abbr, e.shiftKey)
                        : undefined;

                      const isLastToken =
                        segIdx === rowSegs.length - 1 &&
                        localWi === tvSeg.tokens.length - 1;

                      // Strip outer punctuation BEFORE decoding the USFM marker prefix
                      // so that tokens like  'ND:LORD  (quote glued directly to the
                      // marker by the USFM source) are handled correctly.  Without this
                      // order, decodeUsfmToken("'ND:LORD") fails to recognise the ND:
                      // prefix and the small-caps Divine Name styling is lost.
                      const { leading: tokLeadOuter, core: rawCore, trailing: tokTrailOuter } = splitTokenPunctuation(token);
                      const { lead: decodedLead, display: decodedDisplay, marker: usfmMarker } = decodeUsfmToken(rawCore);
                      // A second pass handles punctuation embedded in the decoded display
                      // (e.g. ND:"Lord" → leading ", core Lord, trailing ").
                      const { leading: tokLeadInner, core: tokCore, trailing: tokTrailInner } = splitTokenPunctuation(decodedDisplay);
                      // decodedLead: a word glued in front of the marker ("theND:Lord") —
                      // rendered unstyled ahead of the marked word.
                      const tokLead  = tokLeadOuter  + decodedLead + tokLeadInner;
                      const tokTrail = tokTrailInner + tokTrailOuter;

                      // USFM inline marker styling
                      const usfmStyle: React.CSSProperties =
                        usfmMarker === "nd"  ? { fontVariant: "small-caps" } :
                        usfmMarker === "add" ? { fontStyle: "italic" } : {};
                      const usfmClassName =
                        usfmMarker === "wj" ? "text-red-600 dark:text-red-400" : "";

                      // Footnote superscript letter
                      let fnLetter: string | null = null;
                      if (usfmMarker === "fn") {
                        if (fnCounters[abbr] === undefined) fnCounters[abbr] = 0;
                        fnLetter = String.fromCharCode(97 + (fnCounters[abbr]++ % 26));
                      }

                      // Anchor-placement mode: this translation word is a clickable target
                      const isAnchorMoveTarget =
                        !!anchorMoveFootnote && anchorMoveFootnote.translationId === tvTranslationId;

                      // Poetry Similarity: swap to per-letter clickable spans while editing,
                      // or a read-mode highlight if a saved mark touches this token —
                      // otherwise fall through to the normal inline-markup rendering.
                      // Formatting (bold/italic/underline/color): while any of those modes
                      // is active, this word's letters are always individually clickable
                      // (see onFormattingGraphemeClick) — a plain click formats the whole
                      // word, a shift-click anchors/commits a letter range; otherwise, a
                      // word already carrying per-letter overrides renders those inline.
                      const tvLetterFormatting: LetterFormatting = {
                        letterColors: tvFormatting?.letterColors ?? null,
                        letterBold: tvFormatting?.letterBold ?? null,
                        letterItalic: tvFormatting?.letterItalic ?? null,
                        letterUnderline: tvFormatting?.letterUnderline ?? null,
                      };
                      const hasLetterFormatting = !!(tvLetterFormatting.letterColors || tvLetterFormatting.letterBold || tvLetterFormatting.letterItalic || tvLetterFormatting.letterUnderline);
                      const tvCoreContent = tvSimilarityMark
                        ? renderGraphemesWithSimilarityHighlight(
                            tokCore,
                            tvLanguage ?? "",
                            tvSimilarityMark.startIdx,
                            tvSimilarityMark.endIdx,
                            () => onClickSimilarityMark?.(tvSimilarityMark.mark.id),
                            editingPoetrySimilarity
                          )
                        : editingPoetrySimilarity
                          ? renderClickableGraphemes(
                              tokCore,
                              wordId,
                              tvLanguage ?? "",
                              pendingSimilarityAnchor?.wordId === wordId ? pendingSimilarityAnchor.graphemeIndex : null,
                              (wid, idx, shiftHeld) => onGraphemeClick?.(wid, idx, shiftHeld, segKey)
                            )
                          : (editingBold || editingItalic || editingUnderline || editingTextColor)
                          ? renderClickableGraphemesWithFormatting(
                              tokCore,
                              wordId,
                              tvLanguage ?? "",
                              letterFormatAnchor?.wordId === wordId ? letterFormatAnchor.graphemeIndex : null,
                              tvLetterFormatting,
                              (wid, idx, shiftHeld) => onFormattingGraphemeClick?.(wid, idx, abbr, tokCore, shiftHeld)
                            )
                          : hasLetterFormatting
                            ? renderGraphemesWithLetterFormatting(tokCore, tvLanguage ?? "", tvLetterFormatting)
                            : renderInlineMarked(tokCore);

                      const node = (
                        <span key={globalWi}>
                          {(isMidVerseBreak || isInterSegBreak) && (
                            <>
                              <br />
                              {editingHorizontalLines ? (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); onToggleTranslationHorizontalLine(wordId, abbr); }}
                                  title={hasHorizontalLine ? t("verse.removeHLine") : t("verse.addHLine")}
                                  className={`text-xs font-mono mr-1 cursor-pointer ${hasHorizontalLine ? "text-sky-500 hover:text-sky-600" : "text-stone-400 hover:text-sky-400"}`}
                                >
                                  ―{hasHorizontalLine ? "×" : "+"}
                                </button>
                              ) : hasHorizontalLine ? (
                                // <span style="display:block">, not <div> — this whole
                                // node tree renders inside a <p>, and a <div> descendant
                                // of <p> is invalid HTML (hydration error).
                                <span
                                  style={{ display: "block", width: "100%" }}
                                  className="border-t-2 border-stone-400 dark:border-stone-500 mb-1"
                                  aria-hidden="true"
                                />
                              ) : editingParagraphs ? (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); onToggleTranslationParagraphBreak(wordId, abbr); }}
                                  title={t("verse.removeParaBreak")}
                                  className="text-xs font-mono mr-1 text-amber-500 hover:text-amber-600 cursor-pointer"
                                >
                                  ¶×
                                </button>
                              ) : (
                                <span className={`text-xs select-none font-mono mr-1 ${pilcrowClass}`} aria-hidden="true">
                                  ¶
                                </span>
                              )}
                            </>
                          )}
                          {tokLead && (
                            isTvDatasetMode ? (
                              // Same alignment issue as tvSpaceStyle below: a bare
                              // punctuation string sibling to a .word-interlinear block
                              // inherits its vertical-align:bottom baseline and renders
                              // on the label row instead of the text row. Wrap it in the
                              // same word/label column structure with a hidden label-row
                              // placeholder so it lines up with the translation text.
                              <span className="word-interlinear">
                                <span>{tokLead}</span>
                                {/* width:0/overflow:hidden keeps this row's real (padded,
                                    non-zero) content width from setting the flex column's
                                    own width — .word-interlinear centers its rows, so
                                    without this a narrower row above (a single punctuation
                                    glyph, closure bar, etc.) gets centered inside the wider
                                    column this placeholder would otherwise dictate, leaving
                                    unpainted slivers on both sides even when neighboring
                                    .word-interlinear boxes' margins are zeroed to touch —
                                    breaking a continuous poetry underline into a dashed one
                                    at every such token. */}
                                <span className="relative" style={{ width: 0, overflow: "hidden" }}>
                                  <span className="word-parse rounded px-0.5" aria-hidden="true" style={{ fontSize: "0.72em", visibility: "hidden" }}>·</span>
                                </span>
                              </span>
                            ) : (
                              tokLead
                            )
                          )}
                          <span className={isTvDatasetMode ? "word-interlinear" : undefined} style={tvWordInterlinearMarginStyle}>
                            {/* Nested wrapper (mirrors TranslationDatasetLabel's own
                                `.relative` wrapper for row 2): in dataset mode this
                                bare span — not the styled data-word-id span — is the
                                direct flex child of .word-interlinear, so it's the one
                                that gets flex-blockified. The styled span stays a plain
                                nested inline element, so tvPoetryDualUnderlineStyle's
                                paddingBottom paints its stripes (as it always could)
                                without inflating the flex item's box height and pushing
                                the row upward against vertical-align:bottom. */}
                            <span>
                              <span
                                data-word-id={wordId}
                                style={{ position: "relative", ...underlineStyle, ...tvBgStyle, ...tvFormattingStyle, ...usfmStyle, ...tvPoetryRequirednessStyle, ...tvPoetryClosureStyle, ...tvPoetryDualUnderlineStyle }}
                                className={[
                                  tokenClassName,
                                  usfmClassName,
                                  isTvRangeStart ? "outline outline-2 outline-violet-400 bg-violet-100 dark:bg-violet-900/40" : "",
                                  isAnchorMoveTarget ? "cursor-crosshair hover:ring-1 hover:ring-sky-400 hover:rounded-sm" : "",
                                ].filter(Boolean).join(" ")}
                                onClick={isAnchorMoveTarget
                                  ? (e) => { e.stopPropagation(); onMoveFootnoteAnchor?.(anchorMoveFootnote!.id, globalWi); }
                                  : handleClick}
                                title={isAnchorMoveTarget ? t("verse.placeFootnote") : undefined}
                              >
                                {tvCoreContent}
                                {tvPoetryContinuation && tvPoetryRequiredness ? (
                                  <span
                                    className="absolute left-1/2 -translate-x-1/2 top-full flex items-start gap-0.5 pointer-events-none select-none"
                                    aria-hidden
                                  >
                                    {tvLanguage === "hebrew" ? (
                                      <>
                                        <span data-requiredness-arrow>
                                          <PoetryArrowIcon direction="left" color={POETRY_COLORS.requiredness} />
                                        </span>
                                        <PoetryArrowIcon direction="down" color={POETRY_COLORS.continuation} />
                                      </>
                                    ) : (
                                      <>
                                        <PoetryArrowIcon direction="down" color={POETRY_COLORS.continuation} />
                                        <span data-requiredness-arrow>
                                          <PoetryArrowIcon direction="right" color={POETRY_COLORS.requiredness} />
                                        </span>
                                      </>
                                    )}
                                  </span>
                                ) : (
                                  <>
                                    {tvPoetryContinuation && (
                                      <span
                                        className="absolute left-1/2 -translate-x-1/2 top-full pointer-events-none select-none"
                                        aria-hidden
                                      >
                                        <PoetryArrowIcon direction="down" color={POETRY_COLORS.continuation} />
                                      </span>
                                    )}
                                    {tvPoetryRequiredness && (
                                      <span
                                        className="absolute left-1/2 -translate-x-1/2 top-full pointer-events-none select-none"
                                        aria-hidden
                                        data-requiredness-arrow
                                      >
                                        <PoetryArrowIcon direction={tvLanguage === "hebrew" ? "left" : "right"} color={POETRY_COLORS.requiredness} />
                                      </span>
                                    )}
                                  </>
                                )}
                                {tvOpenPoetryNote && tvOpenPoetryNote.principle === "similarity" && onClosePoetryNote
                                  && onAddWordToSimilarityGroup && onSaveSimilarityGroup && onDeleteSimilarityWord ? (
                                  <SimilarityNotePopover
                                    mark={tvOpenPoetryNote}
                                    groupMembers={tvOpenPoetryNoteGroupMembers ?? [tvOpenPoetryNote]}
                                    hasMissingArrow={tvOpenPoetryNoteHasMissingArrow}
                                    onAddWord={() => onAddWordToSimilarityGroup(tvOpenPoetryNote)}
                                    onSave={(note) => onSaveSimilarityGroup(tvOpenPoetryNote, note)}
                                    onDeleteWord={() => onDeleteSimilarityWord(tvOpenPoetryNote)}
                                    onRestoreArrows={() => onRestoreSimilarityArrows?.(tvOpenPoetryNote)}
                                    onClose={onClosePoetryNote}
                                  />
                                ) : tvOpenPoetryNote && onSavePoetryNote && onDeletePoetryMark && onClosePoetryNote && (
                                  <PoetryNotePopover
                                    mark={tvOpenPoetryNote}
                                    color={POETRY_COLORS[(tvOpenPoetryNote.principle as keyof typeof POETRY_COLORS)] ?? "#888"}
                                    onSave={onSavePoetryNote}
                                    onDelete={onDeletePoetryMark}
                                    onClose={onClosePoetryNote}
                                    onSelectResolvingPhrase={onSelectRequirednessResolving ? () => onSelectRequirednessResolving(tvOpenPoetryNote) : undefined}
                                  />
                                )}
                              </span>
                            </span>
                            {isTvDatasetMode && (
                              <TranslationDatasetLabel
                                wordId={wordId}
                                value={tvGroupValue ?? datasetEntryMap.get(wordId) ?? null}
                                suppressValueDisplay={suppressLabel}
                                direction={datasetDirection}
                                onSave={onSaveDatasetEntry}
                                groupingActive={datasetGroupingActive}
                                isPendingGroupMember={isTvPendingGroupMember}
                                onToggleGroupMember={onToggleDatasetGroupMember}
                              />
                            )}
                          </span>
                          {fnLetter && showFnAnchors && (
                            <sup className="text-[0.65em] font-normal leading-none text-stone-400 dark:text-stone-500 select-none">
                              {fnLetter}
                            </sup>
                          )}
                          {tokTrail && (
                            isTvDatasetMode ? (
                              <span className="word-interlinear">
                                <span>{tokTrail}</span>
                                {/* width:0/overflow:hidden keeps this row's real (padded,
                                    non-zero) content width from setting the flex column's
                                    own width — .word-interlinear centers its rows, so
                                    without this a narrower row above (a single punctuation
                                    glyph, closure bar, etc.) gets centered inside the wider
                                    column this placeholder would otherwise dictate, leaving
                                    unpainted slivers on both sides even when neighboring
                                    .word-interlinear boxes' margins are zeroed to touch —
                                    breaking a continuous poetry underline into a dashed one
                                    at every such token. */}
                                <span className="relative" style={{ width: 0, overflow: "hidden" }}>
                                  <span className="word-parse rounded px-0.5" aria-hidden="true" style={{ fontSize: "0.72em", visibility: "hidden" }}>·</span>
                                </span>
                              </span>
                            ) : (
                              tokTrail
                            )
                          )}
                          {tvPoetryNoteText && (
                            // Rendered in normal inline flow right after the token, same
                            // placement rationale as tvPoetryClosureComplete's bar below.
                            // In dataset mode it's a bare sibling next to a
                            // vertical-align:bottom .word-interlinear column, so (like
                            // tokLead/tokTrail) it's wrapped in the same word/label
                            // column structure to keep it on the text row.
                            isTvDatasetMode ? (
                              <span className="word-interlinear">
                                <span className="inline align-middle select-none whitespace-normal text-[10px] italic leading-tight px-1 py-0.5 rounded mx-0.5 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">
                                  {tvPoetryNoteText}
                                </span>
                                {/* width:0/overflow:hidden keeps this row's real (padded,
                                    non-zero) content width from setting the flex column's
                                    own width — .word-interlinear centers its rows, so
                                    without this a narrower row above (a single punctuation
                                    glyph, closure bar, etc.) gets centered inside the wider
                                    column this placeholder would otherwise dictate, leaving
                                    unpainted slivers on both sides even when neighboring
                                    .word-interlinear boxes' margins are zeroed to touch —
                                    breaking a continuous poetry underline into a dashed one
                                    at every such token. */}
                                <span className="relative" style={{ width: 0, overflow: "hidden" }}>
                                  <span className="word-parse rounded px-0.5" aria-hidden="true" style={{ fontSize: "0.72em", visibility: "hidden" }}>·</span>
                                </span>
                              </span>
                            ) : (
                              <span className="inline align-middle select-none whitespace-normal text-[10px] italic leading-tight px-1 py-0.5 rounded mx-0.5 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">
                                {tvPoetryNoteText}
                              </span>
                            )
                          )}
                          {tvPoetryClosureComplete && (
                            // Same "end bar" WordToken renders for a source line's closure —
                            // complete mark, placed after this tvSeg's own last token instead.
                            // Same dataset-mode wrapping as tvPoetryNoteText above.
                            isTvDatasetMode ? (
                              <span className="word-interlinear">
                                <span
                                  aria-hidden
                                  className="inline-block align-middle pointer-events-none select-none"
                                  style={{ width: "6px", height: "1.265em", backgroundColor: POETRY_COLORS.closure, marginInlineStart: "3px" }}
                                />
                                {/* width:0/overflow:hidden keeps this row's real (padded,
                                    non-zero) content width from setting the flex column's
                                    own width — .word-interlinear centers its rows, so
                                    without this a narrower row above (a single punctuation
                                    glyph, closure bar, etc.) gets centered inside the wider
                                    column this placeholder would otherwise dictate, leaving
                                    unpainted slivers on both sides even when neighboring
                                    .word-interlinear boxes' margins are zeroed to touch —
                                    breaking a continuous poetry underline into a dashed one
                                    at every such token. */}
                                <span className="relative" style={{ width: 0, overflow: "hidden" }}>
                                  <span className="word-parse rounded px-0.5" aria-hidden="true" style={{ fontSize: "0.72em", visibility: "hidden" }}>·</span>
                                </span>
                              </span>
                            ) : (
                              <span
                                aria-hidden
                                className="inline-block align-middle pointer-events-none select-none"
                                style={{ width: "6px", height: "1.265em", backgroundColor: POETRY_COLORS.closure, marginInlineStart: "3px" }}
                              />
                            )
                          )}
                          {!isLastToken && (
                            tvSpaceStyle
                              ? (isTvDatasetMode ? (
                                  // In interlinear+dataset mode, sibling .word-interlinear
                                  // blocks are vertical-align:bottom (their baseline sits at
                                  // the bottom of the label row) — a bare highlighted space
                                  // would inherit that baseline and render its highlight down
                                  // on the label line instead of the text line. Wrap it in the
                                  // same word/label column structure (with a hidden label-row
                                  // placeholder) so it aligns like every other token and its
                                  // highlight stays confined to the text row. When the space
                                  // is carrying a connecting closure/requiredness underline,
                                  // also zero out .word-interlinear's own left/right margin
                                  // (same reasoning as tvWordInterlinearMarginStyle above) so
                                  // its stroke touches both neighboring words with no gap, and
                                  // nest the styled span one level deeper so the dual-underline
                                  // paddingBottom doesn't inflate this box's flex-item height
                                  // (same reasoning as the word span's own nesting above).
                                  <span
                                    className="word-interlinear"
                                    style={tvPoetryConnectsNext ? { marginLeft: 0, marginRight: 0 } : undefined}
                                  >
                                    <span>
                                      <span style={tvSpaceStyle}>{" "}</span>
                                    </span>
                                    {/* Same width:0/overflow:hidden fix as the other hidden
                                        label-row placeholders — a single space glyph is
                                        narrower than this padded "·" placeholder, so without
                                        it align-items:center on .word-interlinear centers the
                                        space's painted underline/gradient inside a wider
                                        column, leaving a visible sliver of unpainted gap on
                                        each side even with the wrapper's own margins zeroed. */}
                                    <span className="relative" style={{ width: 0, overflow: "hidden" }}>
                                      <span className="word-parse rounded px-0.5" aria-hidden="true" style={{ fontSize: "0.72em", visibility: "hidden" }}>·</span>
                                    </span>
                                  </span>
                                ) : (
                                  <span style={tvSpaceStyle}>{" "}</span>
                                ))
                              : " "
                          )}
                        </span>
                      );
                      return { node, wordId };
                    }

                    // ── Run detection: render each token individually, except a
                    // contiguous run of words sharing a saved dataset grouping,
                    // which renders as one unit — member words wrapped together
                    // (each with its own value display suppressed) plus a single
                    // centered overlay label spanning the run, mirroring how
                    // source-word groups render (see renderWordGroups above).
                    const elements: React.ReactNode[] = [];
                    let li = 0;
                    while (li < tvSeg.tokens.length) {
                      const groupId = isTvDatasetMode
                        ? datasetGroupMap.get(`tv:${abbr}:${book}.${chapter}.${verseNum}.${tvSeg.startIdx + li}`)
                        : undefined;

                      if (groupId != null) {
                        let runEnd = li;
                        while (
                          runEnd + 1 < tvSeg.tokens.length &&
                          datasetGroupMap.get(`tv:${abbr}:${book}.${chapter}.${verseNum}.${tvSeg.startIdx + runEnd + 1}`) === groupId
                        ) runEnd++;

                        if (runEnd > li) {
                          const firstWordIdInRun = `tv:${abbr}:${book}.${chapter}.${verseNum}.${tvSeg.startIdx + li}`;
                          const runValue = datasetEntryMap.get(firstWordIdInRun) ?? groupId;
                          const members: React.ReactNode[] = [];
                          for (let k = li; k <= runEnd; k++) members.push(renderTvToken(k, true).node);
                          elements.push(
                            <span key={`grp-${firstWordIdInRun}`} className="word-interlinear-group" style={{ position: "relative", display: "inline-flex" }}>
                              {members}
                              {/* Centered label spanning the whole run. Purely a visual/click
                                  proxy — clicking it forwards to the run's first word's own
                                  (blank, since its value display is suppressed) interlinear
                                  label span, which already has the real click behavior:
                                  toggling group membership in grouping mode, or opening the
                                  value-edit popover otherwise. */}
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const wrapper = (e.currentTarget as HTMLElement).parentElement;
                                  wrapper?.querySelector<HTMLElement>(".word-parse")?.click();
                                }}
                                title={datasetGroupingActive ? t("verse.toggleGrouping") : t("verse.clickToEdit")}
                                className={[
                                  "absolute left-0 right-0 bottom-0 text-center cursor-pointer rounded px-0.5",
                                  datasetGroupingActive
                                    ? "hover:bg-blue-100 dark:hover:bg-blue-900/40"
                                    : "hover:bg-stone-100 dark:hover:bg-stone-700",
                                ].join(" ")}
                                style={{ fontSize: "0.72em", lineHeight: 1.2, color: "var(--interlinear-color)" }}
                                dir={datasetDirection}
                              >
                                {runValue}
                              </span>
                            </span>
                          );
                          li = runEnd + 1;
                          continue;
                        }
                      }

                      elements.push(renderTvToken(li, false).node);
                      li++;
                    }
                    return elements;
                  })}
                  {/* Orphaned anchors: footnotes without an embedded \fn marker in the verse text */}
                  {isLastRow && showFnAnchors && (() => {
                    const tFns = translationFootnotes.filter((f) => f.translationId === tvTranslationId);
                    const orphans = tFns.slice(embeddedFnCount);
                    if (orphans.length === 0) return null;
                    return orphans.map((_, oi) => {
                      if (fnCounters[abbr] === undefined) fnCounters[abbr] = 0;
                      const letter = String.fromCharCode(97 + (fnCounters[abbr]++ % 26));
                      return (
                        <sup key={oi} className="text-[0.65em] font-normal leading-none text-stone-400 dark:text-stone-500 select-none ml-0.5">
                          {letter}
                        </sup>
                      );
                    });
                  })()}
                </p>
              )}
            </div>
          );
        });

        // Uses --source-half-leading (set by parent, scales with lineHeightMultiplier);

        // fallback replicates the 2.5× / 2.25× default line-height used when no parent sets it.
        const labelPaddingTop = isHebrew
          ? "var(--source-half-leading, calc(0.75 * var(--hebrew-font-size, 1.375rem)))"
          : "var(--source-half-leading, calc(0.625 * var(--greek-font-size, 1.25rem)))";
        const verseLabelMinWidth = compactVerseLabels ? "3ch" : "5rem";

        // Push the translation column's first line down so it visually aligns
        // with the verse-number label (which sits at labelPaddingTop).
        // Formula: source-half-leading − translation-half-leading
        // --translation-half-leading is set by ChapterDisplay / PassageView as
        //   calc((--translation-line-height − --translation-font-size) / 2).
        // Fallback assumes line-height ratio 1.625 → half-leading = 0.3125 × fontSize.
        const tvPaddingTop = isHebrew
          ? "calc(var(--source-half-leading, calc(0.75 * var(--hebrew-font-size, 1.375rem))) - var(--translation-half-leading, calc(0.3125 * var(--translation-font-size, 0.875rem))))"
          : "calc(var(--source-half-leading, calc(0.625 * var(--greek-font-size, 1.25rem))) - var(--translation-half-leading, calc(0.3125 * var(--translation-font-size, 0.875rem))))";

        // Suppress the dashed separator when this segment continues the same speech box or annotation.
        // Use the outermost layer to decide — if it continues from the previous segment, no gap.
        const suppressSeparator = !editingParagraphs && !editingHorizontalLines && (
          (layers.length > 0 && !isSegStart) ||
          (annotationsBySegment?.get(segKey) ?? []).some(e => !e.isStart)
        );

        // Build the grid inner content (source column + label column + translation column).
        const gridContent = (
          <>
            {/* Source words (hidden in translation-only mode) */}
            {!hideSourceText && (
              <div
                dir={isHebrew ? "rtl" : "ltr"}
                data-rst-src-block={segKey}
                style={{
                  paddingLeft:  !isHebrew && indentLevel > 0 ? `${indentLevel * 2}rem` : undefined,
                  paddingRight: isHebrew  && indentLevel > 0 ? `${indentLevel * 2}rem` : undefined,
                  textIndent:   compactVerseLabels ? undefined : (`${HANG_PX}px hanging` as React.CSSProperties["textIndent"]),
                  marginRight:  isHebrew && rstSourcePad ? rstSourcePad : undefined,
                }}
              >
                <span
                  data-rst-text={segKey}
                  className={isHebrew ? "text-hebrew" : "text-greek"}
                  lang={isHebrew ? "he" : "grc"}
                >
                  {renderRuns(runs)}
                </span>
              </div>
            )}

            {/* Paragraph label / indent controls (centre column) */}
            <div className="flex items-start justify-center">
              {editingIndents ? (
                <div className="flex flex-col gap-0.5" data-seg-label={segKey}>
                  {/* Source indent row — hidden when translation paragraphs drive the rows */}
                  {!tvRowStarts && <div className="flex items-center gap-0.5">
                    {!indentsLinked && (
                      <span className="text-[9px] font-bold text-stone-400 dark:text-stone-500 w-3 shrink-0 select-none">S</span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onSetSegmentIndent(paraStartId, Math.max(0, indentLevel - 1)); }}
                      disabled={indentLevel === 0}
                      className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                      title={t("verse.decreaseSrcIndent")}
                    >−</button>
                    <span className="text-teal-600 dark:text-teal-400 text-[10px] font-mono w-4 text-center select-none">
                      {indentLevel > 0 ? indentLevel : "·"}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onSetSegmentIndent(paraStartId, Math.min(6, indentLevel + 1)); }}
                      disabled={indentLevel >= 6}
                      className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                      title={t("verse.increaseSrcIndent")}
                    >+</button>
                  </div>}
                  {/* Translation indent row — when decoupled, or when translation paragraphs drive the rows */}
                  {(!indentsLinked || tvRowStarts) && (
                    <div className="flex items-center gap-0.5">
                      {!tvRowStarts && <span className="text-[9px] font-bold text-stone-400 dark:text-stone-500 w-3 shrink-0 select-none">T</span>}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onSetSegmentTvIndent?.(paraStartId, Math.max(0, tvIndentLevel - 1)); }}
                        disabled={tvIndentLevel === 0}
                        className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                        title={t("verse.decreaseTrIndent")}
                      >−</button>
                      <span className="text-teal-600 dark:text-teal-400 text-[10px] font-mono w-4 text-center select-none">
                        {tvIndentLevel > 0 ? tvIndentLevel : "·"}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onSetSegmentTvIndent?.(paraStartId, Math.min(6, tvIndentLevel + 1)); }}
                        disabled={tvIndentLevel >= 6}
                        className="w-5 h-5 flex items-center justify-center text-xs rounded text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-600 disabled:opacity-25 transition-colors"
                        title={t("verse.increaseTrIndent")}
                      >+</button>
                    </div>
                  )}
                </div>
              ) : (
                <span
                  className="text-stone-400 dark:text-stone-600 text-sm font-mono select-none"
                  data-seg-label={segKey}
                  data-osis-ref={`${book}.${chapter}.${verseNum}`}
                  style={{ minWidth: verseLabelMinWidth, textAlign: "center", paddingTop: labelPaddingTop }}
                >
                  {paraLabels[si]}
                  {si === 0 && translationTexts.length > 0 && (() => {
                    // Cross-chapter remap label (e.g. "[1:17]" for MT Jonah 2:1)
                    const crossLabel = translationVerseLabelFn?.(verseNum);
                    if (crossLabel) {
                      return (
                        <span
                          className="block text-[0.7em] leading-tight mt-0.5"
                          style={{ color: "var(--text-muted)" }}
                        >
                          [{crossLabel}]
                        </span>
                      );
                    }
                    // Same-chapter offset label (e.g. "[1]" for MT Ps 22:2 in ULT)
                    if (translationVerseOffset > 0 && verseNum > translationVerseOffset) {
                      return (
                        <span
                          className="block text-[0.7em] leading-tight mt-0.5"
                          style={{ color: "var(--text-muted)" }}
                        >
                          [{verseNum - translationVerseOffset}]
                        </span>
                      );
                    }
                    return null;
                  })()}
                  {si === 0 && hasIntertextualLink && onOpenIntertextual && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onOpenIntertextual(verseNum); }}
                      className="block mx-auto mt-0.5 text-stone-400 hover:text-amber-500 dark:text-stone-600 dark:hover:text-amber-400 transition-colors"
                      title={t("verse.viewIntertextual")}
                    >
                      <IntertextualWebIcon size={9} />
                    </button>
                  )}
                </span>
              )}
            </div>

            {/* Translation content. Hanging indent lives on each <p> element. */}
            <div
              className="flex flex-col gap-1"
              data-seg-translation={segKey}
              style={{
                paddingTop: tvPaddingTop,
                marginLeft: rstSourcePad || undefined,
              }}
            >
              {/* Translation column header — shown once, at the top of the whole
                  passage, instead of repeating each translation's abbreviation
                  on every verse (which was crowding the column). Rendered inside
                  this grid cell (not as a sibling) — gridContent's direct
                  children are positioned by the enclosing 3-column grid
                  (source | label | translation), so an extra sibling here would
                  consume the translation column's own slot and push the real
                  content down into a new implicit row starting back at column 1. */}
              {isFirstVerseOfPassage && si === 0 && translationTexts.length > 1 &&
               !editingTranslation && !editingTranslationSource && (
                <div className="text-[10px] font-mono font-semibold text-stone-400 dark:text-stone-500 uppercase tracking-wider whitespace-nowrap">
                  {translationTexts.map((t) => t.abbr).join(" | ")}
                </div>
              )}
              {tvRowContent}
              {/* Placeholder shown on the first row when a translation is active but
                  this chapter has no text yet — prompts the user to start translating. */}
              {allTvSegs.length === 0 && si === 0 && !editingTranslation && !editingTranslationSource &&
               /* Suppress for superscription-only verses — no translation text is expected
                  when the active translation uses KJV numbering and this verse is covered
                  by the offset (e.g. MT Ps 3:1 when ULT starts at MT verse 2). */
               !(translationVerseOffset > 0 && verseNum <= translationVerseOffset) && (
                <p className="text-xs italic select-none" style={{ color: "var(--text-muted)" }}>
                  {t("toolbar2.enableEditingToTranslate")}
                </p>
              )}
              {/* Footnotes appear under the translation text, in the last source row only */}
              {si === sourceSegments.length - 1 && translationFootnotes.length > 0 && (
                <div className="mt-0.5 space-y-0.5">
                  {translationFootnotes.map((fn, idx) => {
                    const label = String.fromCharCode(97 + (idx % 26));
                    return (
                      <div key={fn.id} className="flex items-start gap-1">
                        <p className="flex-1 text-xs italic text-stone-500 dark:text-stone-400 leading-snug">
                          <sup className="font-normal not-italic mr-0.5 text-stone-400">{label}</sup>
                          {renderFootnoteContent(fn.content)}
                        </p>
                        {onEditFootnote && (
                          <button
                            type="button"
                            onClick={() => onEditFootnote(fn)}
                            className="text-stone-500 hover:text-sky-500 dark:text-stone-400 dark:hover:text-sky-400 text-xs leading-none mt-0.5 shrink-0"
                            title={t("verse.editFootnote")}
                          >✎</button>
                        )}
                        {editingFootnotes && onDeleteFootnote && (
                          <button
                            type="button"
                            onClick={() => onDeleteFootnote(fn.translationId, fn.id)}
                            className="text-amber-400 hover:text-red-500 dark:text-amber-500 dark:hover:text-red-400 text-xs leading-none mt-0.5 shrink-0"
                            title={t("verse.deleteFootnote")}
                          >×</button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        );

        // Line-group / Poetry-anchor spacing override — same mechanism as the
        // no-translation layout above (see its comment); this with-translation
        // layout previously had no equivalent, so a mark needing extra room here
        // (e.g. a stacked Balance/Symmetry anchor) silently had nowhere to put it.
        const lineSpacingOverride = si > 0 && !suppressSeparator
          ? lineSpacingMap?.get(segKey)
          : undefined;

        // minmax(0, 1fr), not bare 1fr: a bare 1fr track's minimum is its
        // min-content width, so a deeply indented row (indent padding + 32px
        // hang + its longest word, e.g. 1 Sam 16:7e at indent 4) grows its own
        // translation track and shrinks the source track — shifting that one
        // row's verse label and source text sideways. Keep every row's
        // columns identical; an over-long last word may spill a few px into
        // the gutter instead (overflow-wrap would split it mid-word).
        const gridStyle: React.CSSProperties = {
          gridTemplateColumns: hideSourceText ? "auto minmax(0, 1fr)" : "minmax(0, 1fr) auto minmax(0, 1fr)",
          ...(lineSpacingOverride !== undefined ? { marginTop: lineSpacingOverride } : {}),
        };
        const gridClass = `grid items-start${editingSpeech ? " cursor-crosshair" : ""}${editingAnnotations ? " cursor-pointer" : ""}${si > 0 && !suppressSeparator && lineSpacingOverride === undefined ? " mt-1" : ""}`;

        return (
          // data-rst-seg is used by RstRelationOverlay to measure segment position
          <div key={si} data-rst-seg={segKey}>
            {/* Separator (scene or regular paragraph break) on a within-verse segment */}
            {si > 0 && !suppressSeparator && renderSegSeparator(segKey)}
            {/* Flex wrapper: syllable/stress column on the left, the annotation
                column on the right of the text grid */}
            <div className="flex items-stretch">
              {!tvRowStarts && renderSyllableStressColForSeg(seg)}
              <div className="flex-1 min-w-0">
                {/* Grid layout: nested speech-box divs wrap from the outside in.
                    The innermost div carries the grid styles; outer divs are borders only. */}
                {wrapInSpeechLayers(layers, gridContent, gridStyle, gridClass)}
              </div>
              {renderAnnotationColForSeg(segKey)}
              {renderPoetryColForSeg(segKey)}
            </div>
          </div>
        );
      })}

    </div>
  );
}
