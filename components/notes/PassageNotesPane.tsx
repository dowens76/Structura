"use client";

import { useEffect, useRef, useState } from "react";
import NoteEditor from "./NoteEditor";
import ChapterSummarySection from "./ChapterSummarySection";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import { extractTextFromTipTap, tiptapToHtml } from "@/lib/utils/tiptap-text";
import { collectLiveNotes } from "@/lib/utils/collectNotes";
import CopyButton, { escHtml, plainToHtml, type CopyPayload } from "./CopyButton";

interface VerseRef { ch: number; v: number; }

interface NoteSection {
  key: string;
  noteType: "verse" | "chapter" | "passage";
  label: string;
  book?: string;
  chapter?: number;
  /** Set for verse sections so we can scroll to them */
  verseRef?: VerseRef;
  /** Used to group section visually */
  isChapterHeading?: boolean;
}

interface PassageNotesPaneProps {
  /** Omit both when there is no passage (e.g. a plain single-chapter view) —
   *  the passage-level note section is only rendered when both are present. */
  passageId?: number;
  passageLabel?: string;      // e.g. "The Creation Account"
  book: string;               // OSIS code
  bookName: string;
  /** Ordered list of { ch, v } for all verses in the passage */
  orderedVerses: VerseRef[];
  isMultiChapter: boolean;
  /** True when the passage covers exactly one full chapter */
  isWholeChapter?: boolean;
  /** The chapter number when isWholeChapter is true */
  wholeChapterNum?: number;
  /** Verse to scroll to — a verse number clicked in the text, or (when
   *  `fromSync`) the verse now at the top of the text while sync is on */
  scrollToVerse: (VerseRef & { fromSync?: boolean }) | null;
  onScrollHandled: () => void;
  onClose: () => void;
  synced?: boolean;
  onSyncToggle?: () => void;
  /** Called (only while `synced`) with the verse now at the top of the notes
   *  after the user scrolls them, so the text can follow. */
  onVisibleVerseChange?: (ref: VerseRef) => void;
}

export default function PassageNotesPane({
  passageId,
  passageLabel,
  book,
  bookName,
  orderedVerses,
  isMultiChapter,
  isWholeChapter = false,
  wholeChapterNum,
  scrollToVerse,
  onScrollHandled,
  onClose,
  synced = false,
  onSyncToggle,
  onVisibleVerseChange,
}: PassageNotesPaneProps) {
  const { t } = useTranslation();
  const paneRef = useRef<HTMLDivElement>(null);
  /** Set while the pane is scrolling because the text asked it to, so the
   *  notes→text sync doesn't echo that scroll back. */
  const programmaticScrollRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);

  // Book-level notes opt-in
  const [showBookNotes, setShowBookNotes] = useState(() => {
    try { return localStorage.getItem("structura:showBookNotes") === "true"; } catch { return false; }
  });
  const [bookNoteContent, setBookNoteContent] = useState("{}");
  const [bookNoteLoaded, setBookNoteLoaded] = useState(false);

  useEffect(() => {
    if (!showBookNotes) return;
    setBookNoteLoaded(false);
    const key = `book:${book}`;
    fetch(`/api/notes?keys=${encodeURIComponent(key)}`)
      .then((r) => r.json())
      .then((data: Record<string, { content: string }>) => {
        setBookNoteContent(data[key]?.content ?? "{}");
        setBookNoteLoaded(true);
      })
      .catch(() => { setBookNoteContent("{}"); setBookNoteLoaded(true); });
  }, [book, showBookNotes]);

  function toggleShowBookNotes() {
    setShowBookNotes((v) => {
      const next = !v;
      try { localStorage.setItem("structura:showBookNotes", String(next)); } catch {}
      return next;
    });
  }

  // Build ordered sections: [passage note →] [chapter note →] verse notes
  const sections: NoteSection[] = [];

  // 1. Passage-level note — only when this pane is showing an actual passage
  if (passageId != null && passageLabel != null) {
    sections.push({
      key: `passage:${passageId}`,
      noteType: "passage",
      label: t("notes.passageNoteLabel", { label: passageLabel }),
      book,
      chapter: isWholeChapter ? wholeChapterNum : undefined,
    });
  }

  // 2. Per-chapter and per-verse notes
  const chaptersSeen = new Set<number>();
  for (const { ch, v } of orderedVerses) {
    if (isMultiChapter && !chaptersSeen.has(ch)) {
      chaptersSeen.add(ch);
      sections.push({
        key: `chapter:${book}.${ch}`,
        noteType: "chapter",
        label: t("notes.chapterNoteLabel", { bookName, chapter: String(ch) }),
        book,
        chapter: ch,
        isChapterHeading: true,
      });
    }
    sections.push({
      key: `verse:${book}.${ch}.${v}`,
      noteType: "verse",
      label: `${bookName} ${ch}:${v}`,
      book,
      chapter: ch,
      verseRef: { ch, v },
    });
  }

  // Keys for the passage/chapter summary block (main idea, outline, custom fields)
  const summaryMetaKey = isWholeChapter && wholeChapterNum != null
    ? `meta:chapter:${book}.${wholeChapterNum}`
    : `meta:passage:${passageId}`;
  const summarySermonKey = isWholeChapter && wholeChapterNum != null
    ? `sermon:chapter:${book}.${wholeChapterNum}`
    : `sermon:passage:${passageId}`;

  // Fetch existing content for all keys
  const [noteContents, setNoteContents] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const keys = sections.map((s) => s.key).join(",");
    fetch(`/api/notes?keys=${encodeURIComponent(keys)}`)
      .then((r) => r.json())
      .then((data: Record<string, { content: string }>) => {
        const map: Record<string, string> = {};
        for (const s of sections) {
          map[s.key] = data[s.key]?.content ?? "{}";
        }
        setNoteContents(map);
        setLoaded(true);
      })
      .catch(() => {
        const map: Record<string, string> = {};
        for (const s of sections) map[s.key] = "{}";
        setNoteContents(map);
        setLoaded(true);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passageId, book]);

  // Scroll to a verse section when triggered by clicking a verse label or by
  // the text→notes sync. Scrolls the pane itself rather than calling
  // scrollIntoView, which also scrolls every scrollable ancestor and can be
  // cancelled by a concurrent smooth scroll elsewhere on the page.
  useEffect(() => {
    if (!scrollToVerse || !loaded || !paneRef.current) return;
    const pane = paneRef.current;
    const key = `verse:${book}.${scrollToVerse.ch}.${scrollToVerse.v}`;
    const el = pane.querySelector<HTMLElement>(`[data-note-key="${CSS.escape(key)}"]`);
    if (el) {
      const delta = el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      const max = pane.scrollHeight - pane.clientHeight;
      const target = Math.max(0, Math.min(max, pane.scrollTop + delta));
      if (Math.abs(target - pane.scrollTop) >= 2) {
        programmaticScrollRef.current = true;
        pane.scrollTo({ top: target, behavior: "smooth" });
      }
    }
    onScrollHandled();
  }, [scrollToVerse, loaded, book, onScrollHandled]);

  // Notes → text: when synced, report the verse whose note is at the top of
  // the pane once the user stops scrolling. A chapter-note heading maps to
  // that chapter's first verse; the summary/passage/book blocks map to none.
  const syncedRef = useRef(synced);
  const onVisibleVerseChangeRef = useRef(onVisibleVerseChange);
  const orderedVersesRef = useRef(orderedVerses);
  useEffect(() => {
    syncedRef.current = synced;
    onVisibleVerseChangeRef.current = onVisibleVerseChange;
    orderedVersesRef.current = orderedVerses;
  });
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function syncNow() {
      if (programmaticScrollRef.current) {
        programmaticScrollRef.current = false;
        return;
      }
      if (!syncedRef.current || !onVisibleVerseChangeRef.current) return;
      const paneTop = pane!.getBoundingClientRect().top;
      const els = pane!.querySelectorAll<HTMLElement>("[data-note-key]");
      for (const el of els) {
        if (el.getBoundingClientRect().bottom <= paneTop + 1) continue;
        const key = el.dataset.noteKey ?? "";
        let m = key.match(/^verse:.+\.(\d+)\.(\d+)$/);
        if (m) {
          onVisibleVerseChangeRef.current({ ch: Number(m[1]), v: Number(m[2]) });
          return;
        }
        m = key.match(/^chapter:.+\.(\d+)$/);
        if (m) {
          const ch = Number(m[1]);
          const first = orderedVersesRef.current.find((ov) => ov.ch === ch);
          if (first) onVisibleVerseChangeRef.current({ ch, v: first.v });
          return;
        }
        // Book note / summary / passage note at the top: nothing to follow.
        return;
      }
    }

    function onScroll() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(syncNow, 300);
    }
    pane.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      pane.removeEventListener("scroll", onScroll);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Focus search input when opened
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
    else setQuery("");
  }, [searchOpen]);

  // Compute matching sections
  const q = query.trim().toLowerCase();
  const matchingSections = !q
    ? []
    : sections.filter((s) => {
        if (s.label.toLowerCase().includes(q)) return true;
        const text = extractTextFromTipTap(noteContents[s.key] ?? "{}");
        return text.toLowerCase().includes(q);
      });

  // Reset match index when query changes
  useEffect(() => {
    setMatchIndex(0);
  }, [q]);

  // Scroll to current match
  useEffect(() => {
    if (!q || matchingSections.length === 0 || !paneRef.current) return;
    const section = matchingSections[matchIndex];
    if (!section) return;
    const el = paneRef.current.querySelector(`[data-note-key="${CSS.escape(section.key)}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchIndex, q]);

  function goNext() {
    if (matchingSections.length === 0) return;
    setMatchIndex((i) => (i + 1) % matchingSections.length);
  }
  function goPrev() {
    if (matchingSections.length === 0) return;
    setMatchIndex((i) => (i - 1 + matchingSections.length) % matchingSections.length);
  }

  // ── Copy whole pane to clipboard ─────────────────────────────────────────
  function buildAllNotesPayload(): CopyPayload | null {
    // Live editor state first (catches edits still inside the save debounce),
    // falling back to what was loaded for anything not currently mounted.
    const live = collectLiveNotes();
    const contentOf = (key: string) => live[key] ?? noteContents[key] ?? "{}";

    const blocks: Array<{ label: string; level: 2 | 3; html: string; text: string }> = [];
    const addTiptap = (label: string, level: 2 | 3, content: string) => {
      const text = extractTextFromTipTap(content);
      if (text) blocks.push({ label, level, html: tiptapToHtml(content), text });
    };
    const addPlain = (label: string, level: 2 | 3, value: string) => {
      const text = value.trim();
      if (text) blocks.push({ label, level, html: plainToHtml(text), text });
    };

    if (showBookNotes) {
      addTiptap(t("notes.bookNotesHeader", { bookName }), 2, live[`book:${book}`] ?? bookNoteContent);
    }

    // Summary block
    try {
      const meta = JSON.parse(live[summaryMetaKey] ?? "{}");
      if (typeof meta?.mainIdea === "string") addPlain(t("notes2.mainIdea"), 3, meta.mainIdea);
    } catch { /* ignore */ }
    if (live[summarySermonKey]) addTiptap(t("notes2.teachingOutline"), 3, live[summarySermonKey]);
    try {
      const meta = JSON.parse(live[summaryMetaKey] ?? "{}");
      for (const f of Array.isArray(meta?.customFields) ? meta.customFields : []) {
        if (typeof f?.value === "string") addPlain(f.name || t("notes2.field"), 3, f.value);
      }
    } catch { /* ignore */ }

    for (const section of sections) {
      addTiptap(section.label, section.noteType === "verse" ? 3 : 2, contentOf(section.key));
    }

    if (blocks.length === 0) return null;

    const title = passageLabel ?? (wholeChapterNum != null ? `${bookName} ${wholeChapterNum}` : bookName);
    const html =
      `<div><h1>${escHtml(title)}</h1>` +
      blocks.map((b) => `<h${b.level}>${escHtml(b.label)}</h${b.level}>${b.html}`).join("") +
      `</div>`;
    const plain = [title, ...blocks.map((b) => `${b.label}\n${b.text}`)].join("\n\n");

    return { html, plain };
  }

  // Cmd/Ctrl+F → open search bar
  // Cmd/Ctrl+G → next match, Cmd/Ctrl+Shift+G → previous match
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === "f") {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (e.key === "g") {
        if (!searchOpen || !q) return;
        e.preventDefault();
        e.shiftKey ? goPrev() : goNext();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchOpen, q, matchingSections.length]);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border)] shrink-0">
        {!searchOpen && (
          <h2 className="text-sm font-semibold flex-1" style={{ color: "var(--foreground)" }}>
            {t("notes.panelTitle")}
          </h2>
        )}
        {searchOpen && (
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchOpen(false);
              if (e.key === "Enter") { e.shiftKey ? goPrev() : goNext(); }
            }}
            placeholder={t("notes2.searchPlaceholder")}
            className="flex-1 text-xs px-2 py-1 rounded border border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] placeholder-stone-400 dark:placeholder-stone-500 focus:outline-none focus:ring-1 focus:ring-amber-400"
          />
        )}
        {/* Match counter + navigation arrows (shown while searching with a query) */}
        {searchOpen && q && (
          <>
            <span className="text-xs text-stone-400 dark:text-stone-500 shrink-0 tabular-nums">
              {matchingSections.length === 0
                ? "0"
                : `${matchIndex + 1}/${matchingSections.length}`}
            </span>
            <button
              onClick={goPrev}
              disabled={matchingSections.length === 0}
              title={t("notes2.prevMatch")}
              className="w-5 h-5 flex items-center justify-center rounded text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
            >
              ▲
            </button>
            <button
              onClick={goNext}
              disabled={matchingSections.length === 0}
              title={t("notes2.nextMatch")}
              className="w-5 h-5 flex items-center justify-center rounded text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
            >
              ▼
            </button>
          </>
        )}
        <button
          onClick={() => setSearchOpen((v) => !v)}
          title={searchOpen ? t("notes2.closeSearch") : t("notes2.searchNotes")}
          className={[
            "w-6 h-6 flex items-center justify-center rounded text-xs transition-colors shrink-0",
            searchOpen
              ? "bg-amber-500 text-white"
              : "text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800",
          ].join(" ")}
        >
          🔍
        </button>
        <CopyButton getPayload={buildAllNotesPayload} label={t("notes.copyAll")} disabled={!loaded} />
        {onSyncToggle && (
          <button
            onClick={onSyncToggle}
            title={synced ? t("notes2.unsync") : t("notes2.sync")}
            className={[
              "w-6 h-6 flex items-center justify-center rounded transition-colors shrink-0",
              synced
                ? "bg-blue-500 text-white"
                : "text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800",
            ].join(" ")}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
                 strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
              <path d="M2 8h12M10 5l3 3-3 3" />
              <path d="M6 11L3 8l3-3" />
            </svg>
          </button>
        )}
        <button
          onClick={onClose}
          className="text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 text-lg leading-none shrink-0"
          aria-label={t("notes2.closePane")}
        >
          ×
        </button>
      </div>

      {/* Book notes toggle strip */}
      <div className="shrink-0 flex items-center px-4 py-1.5 border-b" style={{ borderColor: "var(--border)" }}>
        <label className="flex items-center gap-2 cursor-pointer select-none text-xs" style={{ color: "var(--text-muted)" }}>
          <input
            type="checkbox"
            checked={showBookNotes}
            onChange={toggleShowBookNotes}
            className="rounded"
          />
          {t("notes.showBookNotes", { bookName })}
        </label>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto" ref={paneRef}>
        {/* Book-level notes at the top — when opt-in checkbox is checked */}
        {showBookNotes && (
          <div
            data-note-key={`book:${book}`}
            className="border-b border-stone-100 dark:border-stone-800"
          >
            <div
              className="px-4 pt-3 pb-1 text-xs font-semibold select-none"
              style={{ color: "var(--accent)" }}
            >
              {t("notes.bookNotesHeader", { bookName })}
            </div>
            <div className="px-2 pb-3">
              {bookNoteLoaded ? (
                <NoteEditor
                  key={`book:${book}`}
                  noteKey={`book:${book}`}
                  noteType="book"
                  initialContent={bookNoteContent}
                  book={book}
                  searchQuery={q || undefined}
                />
              ) : (
                <div className="px-2 py-2 text-xs" style={{ color: "var(--text-muted)" }}>{t("notes.loading")}</div>
              )}
            </div>
          </div>
        )}

        {/* data-note-key only so the notes→text sync sees the summary as
            "not a verse" when it's at the top, rather than skipping past it */}
        <div data-note-key="summary">
          <ChapterSummarySection
            metaKey={summaryMetaKey}
            sermonKey={summarySermonKey}
            book={book}
            chapter={isWholeChapter ? wholeChapterNum : undefined}
            searchQuery={q || undefined}
          />
        </div>
        {!loaded ? (
          <div className="px-4 py-6 text-xs text-stone-400 dark:text-stone-500">Loading…</div>
        ) : (
          sections.map((section) => {
            return (
              <div
                key={section.key}
                data-note-key={section.key}
                className="border-b border-stone-100 dark:border-stone-800 last:border-b-0"
              >
                {/* Read-only heading */}
                <div
                  className="px-4 pt-3 pb-1 text-xs font-semibold select-none"
                  style={{
                    color: section.noteType !== "verse"
                      ? "var(--accent)"
                      : "var(--text-muted)",
                  }}
                >
                  {section.label}
                </div>

                <div className="px-2 pb-3">
                  <NoteEditor
                    key={section.key}
                    noteKey={section.key}
                    noteType={section.noteType}
                    initialContent={noteContents[section.key] ?? "{}"}
                    book={section.book}
                    chapter={section.chapter}
                    searchQuery={q || undefined}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

