"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import Superscript from "@tiptap/extension-superscript";
import Subscript from "@tiptap/extension-subscript";
import Placeholder from "@tiptap/extension-placeholder";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import ZoteroCitePicker from "./ZoteroCitePicker";
import ScriptureTooltip from "./ScriptureTooltip";
import { ScriptureRefPlugin } from "@/lib/scripture/ScriptureRefPlugin";
import { onCollectNotes } from "@/lib/utils/collectNotes";
import { extractTextFromTipTap, tiptapToHtml } from "@/lib/utils/tiptap-text";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import CopyButton from "./CopyButton";

// ─── Search-highlight ProseMirror extension ───────────────────────────────────

const SearchHighlightKey = new PluginKey<{ decorations: DecorationSet; query: string }>(
  "searchHighlight"
);

function buildDecorations(doc: ProseMirrorNode, query: string): DecorationSet {
  if (!query) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  const q = query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const text = node.text.toLowerCase();
    let idx = text.indexOf(q);
    while (idx !== -1) {
      decorations.push(
        Decoration.inline(pos + idx, pos + idx + query.length, {
          class: "search-highlight-match",
        })
      );
      idx = text.indexOf(q, idx + 1);
    }
  });
  return DecorationSet.create(doc, decorations);
}

// Augment TipTap command types
declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    searchHighlight: {
      setSearchQuery: (query: string) => ReturnType;
    };
  }
}

const SearchHighlightExtension = Extension.create({
  name: "searchHighlight",

  addCommands() {
    return {
      setSearchQuery:
        (query: string) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            tr.setMeta(SearchHighlightKey, query);
            dispatch(tr);
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: SearchHighlightKey,
        state: {
          init(_, { doc }) {
            return { decorations: DecorationSet.empty, query: "" };
          },
          apply(tr, old) {
            const newQuery = tr.getMeta(SearchHighlightKey) as string | undefined;
            const query = newQuery !== undefined ? newQuery : old.query;
            const decorations =
              newQuery !== undefined || tr.docChanged
                ? buildDecorations(tr.doc, query)
                : old.decorations.map(tr.mapping, tr.doc);
            return { decorations, query };
          },
        },
        props: {
          decorations(state) {
            return SearchHighlightKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

// ─── Hebrew font extension ────────────────────────────────────────────────────
// Wraps each run of Hebrew script (words joined by spaces/maqaf count as one
// run) in an inline decoration so it renders in the same font as the source
// text (--hebrew-font-family, which follows the user's font setting).
// Decorations only — nothing is written into the saved note JSON.

const HebrewFontKey = new PluginKey("hebrewFont");
const HEBREW_RUN_RE =
  /[֐-׿יִ-ﭏ]+(?:[  ]+[֐-׿יִ-ﭏ]+)*/g;

function buildHebrewDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    HEBREW_RUN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HEBREW_RUN_RE.exec(node.text)) !== null) {
      decorations.push(
        Decoration.inline(pos + m.index, pos + m.index + m[0].length, {
          class: "note-hebrew",
        }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

const HebrewFontExtension = Extension.create({
  name: "hebrewFont",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: HebrewFontKey,
        state: {
          init: (_, { doc }) => buildHebrewDecorations(doc),
          apply: (tr, old) =>
            tr.docChanged ? buildHebrewDecorations(tr.doc) : old,
        },
        props: {
          decorations(state) {
            return HebrewFontKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

// ─── Component ────────────────────────────────────────────────────────────────

interface NoteEditorProps {
  /** Unique DB key for this note (e.g. "verse:Gen.1.1") */
  noteKey: string;
  noteType: "verse" | "chapter" | "passage" | "sermon" | "meta" | "book";
  /** Initial Tiptap JSON string from DB (may be "{}" for empty) */
  initialContent: string;
  book?: string;
  chapter?: number;
  /** Current search query — highlights all occurrences inline */
  searchQuery?: string;
}

/** Debounce helper */
function useDebouncedSave(fn: (content: string) => void, delay = 800) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return useCallback(
    (content: string) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => fn(content), delay);
    },
    [fn, delay]
  );
}

// Toolbar button
function ToolBtn({
  onClick,
  active,
  disabled,
  title,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault(); // prevent editor losing focus
        onClick();
      }}
      disabled={disabled}
      title={title}
      className={[
        "w-6 h-6 flex items-center justify-center rounded text-xs transition-colors select-none",
        active
          ? "bg-stone-700 text-white dark:bg-stone-200 dark:text-stone-900"
          : "text-stone-500 dark:text-stone-400 hover:bg-stone-200 dark:hover:bg-stone-700",
        disabled ? "opacity-30 pointer-events-none" : "",
      ].join(" ")}
    >
      {children}
    </button>
  );
}

// Divider
function Sep() {
  return <span className="w-px self-stretch bg-stone-200 dark:bg-stone-700 mx-0.5" />;
}

export default function NoteEditor({
  noteKey,
  noteType,
  initialContent,
  book,
  chapter,
  searchQuery,
}: NoteEditorProps) {
  // Parse stored JSON; fall back to empty doc
  let parsedContent: object | undefined;
  try {
    const parsed = JSON.parse(initialContent);
    // Only use if it's a valid Tiptap doc
    if (parsed && typeof parsed === "object" && parsed.type === "doc") {
      parsedContent = parsed;
    }
  } catch {
    /* ignore */
  }

  const save = useCallback(
    async (jsonString: string) => {
      try {
        await fetch("/api/notes", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: noteKey, noteType, content: jsonString, book, chapter }),
        });
      } catch {
        /* silent */
      }
    },
    [noteKey, noteType, book, chapter]
  );

  const debouncedSave = useDebouncedSave(save, 600);

  const { t } = useTranslation();
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Highlight.configure({ multicolor: false }),
      Superscript,
      Subscript,
      Placeholder.configure({ placeholder: t("editor.placeholder") }),
      SearchHighlightExtension,
      HebrewFontExtension,
      ScriptureRefPlugin.configure({ currentBook: book, currentChapter: chapter }),
    ],
    content: parsedContent ?? { type: "doc", content: [{ type: "paragraph" }] },
    onUpdate: ({ editor }) => {
      debouncedSave(JSON.stringify(editor.getJSON()));
    },
    editorProps: {
      attributes: {
        class: "note-editor-content outline-none",
      },
    },
  });

  // Sync if noteKey changes (e.g. pane reused for different note)
  useEffect(() => {
    if (!editor) return;
    let content: object = { type: "doc", content: [{ type: "paragraph" }] };
    try {
      const parsed = JSON.parse(initialContent);
      if (parsed && typeof parsed === "object" && parsed.type === "doc") {
        content = parsed;
      }
    } catch {
      /* ignore */
    }
    const current = JSON.stringify(editor.getJSON());
    if (current !== JSON.stringify(content)) {
      editor.commands.setContent(content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteKey]);

  // Report live (possibly unsaved) content for pane-wide copy
  useEffect(() => {
    if (!editor) return;
    return onCollectNotes((contents) => {
      contents[noteKey] = JSON.stringify(editor.getJSON());
    });
  }, [editor, noteKey]);

  // Update search highlights whenever query changes
  useEffect(() => {
    if (!editor) return;
    editor.commands.setSearchQuery(searchQuery ?? "");
  }, [editor, searchQuery]);

  const [showCitePicker, setShowCitePicker] = useState(false);

  // Scripture reference tooltip state
  const [tooltipRef, setTooltipRef] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCiteClose = useCallback(() => setShowCitePicker(false), []);
  const handleCiteInsert = useCallback(
    (html: string) => {
      if (editor) editor.chain().focus().insertContent(html).run();
      setShowCitePicker(false);
    },
    [editor],
  );

  if (!editor) return null;

  return (
    <div
      className="note-editor"
      onMouseOver={(e) => {
        const el = (e.target as HTMLElement).closest("[data-scripture-ref]") as HTMLElement | null;
        if (!el) return;
        const ref = el.dataset.scriptureRef;
        if (!ref) return;
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        // Only update position/ref when the ref actually changes to avoid
        // creating new anchorPos objects on every mouse-move sub-event.
        if (ref === tooltipRef) return;
        const rect = el.getBoundingClientRect();
        setTooltipRef(ref);
        setTooltipPos({ x: rect.left + rect.width / 2, y: rect.bottom + 4 });
      }}
      onMouseLeave={() => {
        leaveTimer.current = setTimeout(() => setTooltipRef(null), 150);
      }}
    >
      {/* ── Toolbar wrapper — sticky so it stays visible while scrolling a
          long note (bounded by .note-editor, so each note's toolbar hands off
          to the next); also the positioning context for the citation picker ── */}
      <div className="sticky top-0 z-20 bg-[var(--background)]">
      <div className="note-toolbar flex items-center gap-0.5 flex-wrap px-2 py-1 border-b border-stone-100 dark:border-stone-800">
        {/* Paragraph styles */}
        <ToolBtn
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          active={editor.isActive("heading", { level: 1 })}
          title={t("editor.h1")}
        >
          H1
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          active={editor.isActive("heading", { level: 2 })}
          title={t("editor.h2")}
        >
          H2
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          active={editor.isActive("heading", { level: 3 })}
          title={t("editor.h3")}
        >
          H3
        </ToolBtn>

        <Sep />

        {/* Bold / Italic */}
        <ToolBtn
          onClick={() => editor.chain().focus().toggleBold().run()}
          active={editor.isActive("bold")}
          title={t("editor.bold")}
        >
          <strong>B</strong>
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleItalic().run()}
          active={editor.isActive("italic")}
          title={t("editor.italic")}
        >
          <em>I</em>
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleHighlight().run()}
          active={editor.isActive("highlight")}
          title={t("editor.highlight")}
        >
          <span style={{ background: "rgba(250,204,21,0.6)", padding: "0 2px", borderRadius: 2 }}>H</span>
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleSuperscript().run()}
          active={editor.isActive("superscript")}
          title={t("editor.superscript")}
        >
          x<sup style={{ fontSize: "0.65em" }}>2</sup>
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleSubscript().run()}
          active={editor.isActive("subscript")}
          title={t("editor.subscript")}
        >
          x<sub style={{ fontSize: "0.65em" }}>2</sub>
        </ToolBtn>

        <Sep />

        {/* Lists */}
        <ToolBtn
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          active={editor.isActive("bulletList")}
          title={t("editor.bulletList")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
            <circle cx="1.5" cy="2.5" r="1"/>
            <rect x="3.5" y="2" width="8" height="1" rx="0.5"/>
            <circle cx="1.5" cy="6" r="1"/>
            <rect x="3.5" y="5.5" width="8" height="1" rx="0.5"/>
            <circle cx="1.5" cy="9.5" r="1"/>
            <rect x="3.5" y="9" width="8" height="1" rx="0.5"/>
          </svg>
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          active={editor.isActive("orderedList")}
          title={t("editor.numberedList")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
            <text x="0" y="4" fontSize="4" fontFamily="monospace">1.</text>
            <rect x="4" y="2.5" width="7" height="1" rx="0.5"/>
            <text x="0" y="7.5" fontSize="4" fontFamily="monospace">2.</text>
            <rect x="4" y="6" width="7" height="1" rx="0.5"/>
            <text x="0" y="11" fontSize="4" fontFamily="monospace">3.</text>
            <rect x="4" y="9.5" width="7" height="1" rx="0.5"/>
          </svg>
        </ToolBtn>
        {/* Indent / dedent for lists */}
        <ToolBtn
          onClick={() => editor.chain().focus().sinkListItem("listItem").run()}
          disabled={!editor.can().sinkListItem("listItem")}
          title={t("editor.indentList")}
        >
          ⇥
        </ToolBtn>
        <ToolBtn
          onClick={() => editor.chain().focus().liftListItem("listItem").run()}
          disabled={!editor.can().liftListItem("listItem")}
          title={t("editor.outdentList")}
        >
          ⇤
        </ToolBtn>

        <Sep />

        {/* Block quote */}
        <ToolBtn
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          active={editor.isActive("blockquote")}
          title={t("editor.blockquote")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" opacity="0.9">
            <path d="M0 3h4l-2 3h2v3H0V6l2-3zm6 0h4l-2 3h2v3H6V6l2-3z"/>
          </svg>
        </ToolBtn>

        <Sep />

        {/* Zotero citation */}
        <ToolBtn
          onClick={() => setShowCitePicker((v) => !v)}
          active={showCitePicker}
          title={t("editor.zotero")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" opacity="0.9">
            <rect x="1" y="1" width="7" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2"/>
            <line x1="3" y1="4" x2="6" y2="4" stroke="currentColor" strokeWidth="1"/>
            <line x1="3" y1="6" x2="6" y2="6" stroke="currentColor" strokeWidth="1"/>
            <line x1="3" y1="8" x2="5" y2="8" stroke="currentColor" strokeWidth="1"/>
            <circle cx="9.5" cy="9.5" r="2" fill="currentColor" opacity="0.7"/>
            <text x="9.5" y="11.2" textAnchor="middle" fontSize="3" fill="white" fontWeight="bold">Z</text>
          </svg>
        </ToolBtn>

        {/* Copy this note */}
        <CopyButton
          className="ml-auto"
          label={t("notes.copyNote")}
          getPayload={() => {
            const json = JSON.stringify(editor.getJSON());
            const plain = extractTextFromTipTap(json);
            return plain ? { html: `<div>${tiptapToHtml(json)}</div>`, plain } : null;
          }}
        />
      </div>

      {/* Floating citation picker */}
      {showCitePicker && (
        <ZoteroCitePicker
          onInsert={handleCiteInsert}
          onClose={handleCiteClose}
        />
      )}
      </div>{/* end relative wrapper */}

      {/* ── Editor content area ─────────────────────────────────────── */}
      <EditorContent editor={editor} />

      {/* Scripture reference tooltip */}
      {tooltipRef && tooltipPos && (
        <ScriptureTooltip
          osisRef={tooltipRef}
          anchorPos={tooltipPos}
          onCancelLeave={() => {
            if (leaveTimer.current) clearTimeout(leaveTimer.current);
          }}
          onClose={() => setTooltipRef(null)}
        />
      )}
    </div>
  );
}
