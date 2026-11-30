"use client";

import Link from "next/link";
import { useRef, useState, useEffect, useMemo, type ReactNode } from "react";
import NotesExportMenu from "./NotesExportMenu";
import ImageExportMenu, { type ImagePreset } from "./ImageExportMenu";
import { rgbaCanvasToTiff } from "@/lib/export/tiff-encoder";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import { ExportVerseRangeContext } from "./exportVerseRange";
import { verseKey, type ExportVerseRef } from "@/lib/export/verseRange";

// ── Export size ─────────────────────────────────────────────────────────────
// L (13pt) has been intentionally excluded: its 1.5rem screen font creates
// layout proportions that don't carry cleanly to print, and 13pt is too large
// for a dense study-document layout.  S (9pt) and M (11pt) cover the realistic
// range for both browser-path (html-to-image) and Tauri (WKWebView) PDF export.

type ExportSize = "sm" | "md";

// ── Paper size ───────────────────────────────────────────────────────────────

type PaperSize = "letter" | "a4";

/** Max content width per paper size, matching the printable area.
 *  Letter (702px ≈ 43.9rem): 42rem leaves ~0.95rem centering margin each side.
 *  A4    (680px ≈ 42.5rem): 40rem leaves ~1.25rem centering margin each side. */
const PRINT_CONTENT_WIDTH: Record<PaperSize, string> = {
  letter: "42rem",
  a4:     "40rem",
};

// ── Export background ────────────────────────────────────────────────────────

type ExportBg = "transparent" | "white" | "black";

const BG_EXPORT_STYLES: Record<ExportBg, React.CSSProperties> = {
  transparent: { background: "transparent", "--background": "transparent" } as React.CSSProperties,
  white:       { background: "white",       "--background": "white"       } as React.CSSProperties,
  black:       { background: "black",       "--background": "black"       } as React.CSSProperties,
};

/**
 * Screen-resolution font-size CSS vars per size tier.  md uses all defaults
 * (globals.css fallbacks), so its object is empty.
 */
const SCREEN_SIZE_VARS: Record<ExportSize, React.CSSProperties> = {
  sm: {
    "--hebrew-font-size":      "1.1rem",
    "--greek-font-size":       "1.0rem",
    "--translation-font-size": "0.75rem",
  } as React.CSSProperties,
  md: {} as React.CSSProperties,
};

/** Source-text font sizes for Tauri @media print pre-measurement and the
 *  print <style> block.  11pt matches the legacy default. */
const PRINT_SOURCE_SIZE: Record<ExportSize, string> = {
  sm: "9pt",
  md: "11pt",
};

/** Base font size for the print-only header (title, author, meta fields). */
const PRINT_HEADER_SIZE: Record<ExportSize, string> = {
  sm: "10pt",
  md: "12pt",
};

// ── Dark-mode vars ───────────────────────────────────────────────────────────

/**
 * Dark-mode CSS variable overrides applied inline on the content wrapper
 * when the user has chosen dark export.  These cascade to all descendants,
 * overriding the `:root` light values regardless of the app's own theme.
 */
const DARK_EXPORT_STYLE: React.CSSProperties = {
  "--background":       "#111a24",
  "--foreground":       "#ede8df",
  "--surface":          "#1a2535",
  "--surface-muted":    "#1f2f3f",
  "--border":           "#2a3a4a",
  "--border-muted":     "#3a4e62",
  "--text-muted":       "#8a9aaa",
  "--accent":           "#d4aa50",
  "--accent-hover":     "#e0be70",
  "--interlinear-color":"#c96448",
  background:           "#111a24",
} as React.CSSProperties;

export interface ExportCustomField {
  id: string;
  name: string;
  value: string;
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildPrintHeaderHtml(
  header: ExportPrintHeader | undefined,
  hidden: Set<string>,
  fontSize: string,
  contentWidth: string,
): string {
  if (!header) return "";
  const rows: string[] = [];

  // All child sizes use em so they scale with the container font-size.
  rows.push(`<h1 style="font-family:Georgia,'Times New Roman',serif;font-size:1.25em;font-weight:bold;color:#1a1a1a">${escHtml(header.title)}</h1>`);
  rows.push(`<p style="font-size:0.75em;color:#78716c;margin-top:2px">${escHtml(header.subtitle)}</p>`);

  if (header.authorName && !hidden.has("__author__"))
    rows.push(`<p style="font-size:0.75em;color:#78716c">Author: ${escHtml(header.authorName)}</p>`);

  if (header.mainIdea && !hidden.has("__mainidea__"))
    rows.push(`<div style="margin-top:0.75em"><p style="font-size:0.67em;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:#9c8b78">Main Idea</p><p style="font-size:1em;color:#3d3530;margin-top:2px">${escHtml(header.mainIdea)}</p></div>`);

  if (header.outlineHtml && !hidden.has("__outline__"))
    rows.push(`<div style="margin-top:0.75em"><p style="font-size:0.67em;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:#9c8b78">Outline</p><div style="font-size:1em;color:#3d3530;margin-top:2px">${header.outlineHtml}</div></div>`);

  for (const f of header.customFields ?? []) {
    if (f.value && !hidden.has(f.id))
      rows.push(`<div style="margin-top:0.75em"><p style="font-size:0.67em;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:#9c8b78">${escHtml(f.name)}</p><p style="font-size:1em;color:#3d3530;margin-top:2px;white-space:pre-wrap">${escHtml(f.value)}</p></div>`);
  }

  // max-width + margin:auto centers the header to match the image below.
  // break-inside:avoid keeps all items on one page.
  return `<div style="font-size:${fontSize};max-width:${contentWidth};margin-left:auto;margin-right:auto;padding-bottom:0.5rem;margin-bottom:0.5rem;border-bottom:1px solid #ddd8ce;break-inside:avoid;page-break-inside:avoid">${rows.join("")}</div>`;
}

export interface ExportPrintHeader {
  title: string;
  subtitle: string;
  authorName?: string;
  mainIdea?: string;
  outlineHtml?: string;
  customFields?: ExportCustomField[];
}

interface Props {
  children: ReactNode;
  /** URL to the Reveal.js API route for this chapter/passage */
  revealHref: string;
  /** Suggested filename stem, e.g. "Gen-1" or "passage-4" */
  filename: string;
  /** URL to navigate back to the source chapter or passage */
  backHref: string;
  /** When provided, a Notes export menu is shown in the toolbar. */
  noteContext?: {
    /** Human-readable document title, e.g. "Genesis 1" */
    title: string;
    /** All note keys to include (chapter + verse keys in order) */
    keys: string[];
    /** Key for the meta blob (main idea + custom fields) — rendered as structured sections */
    metaKey?: string;
  };
  /** When provided, renders a print-only header with optional fields controlled by checkboxes. */
  printHeader?: ExportPrintHeader;
  /** Every (chapter, verse) in the current view, in order. When given, the
   *  toolbar offers a From/To verse picker; the whole view is the default. */
  verses?: ExportVerseRef[];
  /** Book name for the print-header title when a sub-range is picked. */
  bookName?: string;
}

export default function ExportLayout({ children, revealHref, filename: baseFilename, backHref, noteContext, printHeader: basePrintHeader, verses = [], bookName }: Props) {
  const { t } = useTranslation();

  // ── Verse range ──────────────────────────────────────────────────────────────
  // Indices into `verses`; the default (first → last) exports the whole view.
  const [fromIdx, setFromIdx] = useState(0);
  const [toIdx, setToIdx] = useState(Math.max(0, verses.length - 1));
  const lastIdx = Math.max(0, verses.length - 1);
  const isSubRange = verses.length > 0 && (fromIdx > 0 || toIdx < lastIdx);
  const multiChapter = verses.length > 0 && verses[0].chapter !== verses[lastIdx].chapter;
  const verseLabel = (v: ExportVerseRef) => (multiChapter ? `${v.chapter}:${v.verse}` : `${v.verse}`);
  const verseRange = useMemo(() => {
    if (!isSubRange) return null;
    const a = verses[fromIdx], b = verses[toIdx];
    return { from: verseKey(a.chapter, a.verse), to: verseKey(b.chapter, b.verse) };
  }, [isSubRange, verses, fromIdx, toIdx]);

  // A picked sub-range gets its own title ("Genesis 1:3–5") and filename.
  let printHeader = basePrintHeader;
  let filename = baseFilename;
  if (isSubRange) {
    const a = verses[fromIdx], b = verses[toIdx];
    const end = a.chapter === b.chapter ? (a.verse === b.verse ? "" : `–${b.verse}`) : `–${b.chapter}:${b.verse}`;
    const ref = `${a.chapter}:${a.verse}${end}`;
    if (printHeader) printHeader = { ...printHeader, title: bookName ? `${bookName} ${ref}` : `${printHeader.title} (${ref})` };
    filename = `${baseFilename}_${ref.replace(/[:–]/g, (c) => (c === ":" ? "." : "-"))}`;
  }

  const textRef = useRef<HTMLDivElement>(null);
  const [pdfStatus, setPdfStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [imgStatus, setImgStatus] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [slidesStatus, setSlidesStatus] = useState<"idle" | "loading" | "done">("idle");
  /** When true, the content wrapper gets dark CSS vars + .dark class so
   *  both the on-screen preview and all captured images use dark colours. */
  const [exportDark, setExportDark] = useState(false);
  /** S / M / L font-size tier for export.  Applies to both PNG and PDF. */
  const [exportSize, setExportSize] = useState<ExportSize>("md");
  /** Background fill: transparent (default), white, or black. */
  const [exportBg, setExportBg] = useState<ExportBg>("transparent");
  /** Paper size for PDF export. */
  const [paperSize, setPaperSize] = useState<PaperSize>("letter");

  // ── Print-header visibility checkboxes ──────────────────────────────────────
  // Empty set = all fields shown; add an id to hide that field.
  const [hiddenFields, setHiddenFields] = useState<Set<string>>(new Set());
  const [contentOpen,  setContentOpen]  = useState(false);
  const contentMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (contentMenuRef.current && !contentMenuRef.current.contains(e.target as Node))
        setContentOpen(false);
    }
    if (contentOpen) document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [contentOpen]);

  function toggleField(id: string) {
    setHiddenFields(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Fields that actually have content — only these appear as checkboxes.
  const headerFields: Array<{ id: string; label: string }> = printHeader
    ? [
        ...(printHeader.authorName  ? [{ id: "__author__",   label: t("exportUi.authorName") }] : []),
        ...(printHeader.mainIdea    ? [{ id: "__mainidea__", label: t("exportUi.mainIdea")   }] : []),
        ...(printHeader.outlineHtml ? [{ id: "__outline__",  label: t("exportUi.outline")     }] : []),
        ...(printHeader.customFields ?? [])
          .filter(f => !!f.value)
          .map(f => ({ id: f.id, label: f.name })),
      ]
    : [];

  const hasContentMenu = headerFields.length > 0;

  // Mirror the current app theme on first render so the toggle starts in a
  // sensible state (dark app → dark export default; light app → light export).
  useEffect(() => {
    setExportDark(document.documentElement.classList.contains("dark"));
  }, []);

  // When the font-size tier changes, CSS vars on the content wrapper update and
  // the browser reflows text at the new sizes.  All three overlay components
  // (WordArrowOverlay, RstRelationOverlay) listen for
  // "structura:screen-remeasure" and re-run their scheduleMeasure() path so React
  // state is updated with the new screen-layout positions.
  //
  // Word elements carry `transition: all 0.1s` so the font-size change animates
  // over ~100 ms.  getBoundingClientRect() returns intermediate positions during
  // the animation, so a plain double-RAF (~32 ms) dispatches the event while
  // words are still mid-transition — arrows land at the wrong positions.
  // We wait one RAF (to let the commit paint) then 160 ms (transition + margin)
  // before dispatching so the layout is fully settled.
  useEffect(() => {
    let raf1: number;
    let timeout: ReturnType<typeof setTimeout>;
    raf1 = requestAnimationFrame(() => {
      timeout = setTimeout(() => {
        window.dispatchEvent(new CustomEvent("structura:screen-remeasure"));
      }, 160);
    });
    return () => {
      cancelAnimationFrame(raf1);
      clearTimeout(timeout);
    };
  }, [exportSize, verseRange]);

  async function handlePdf() {
    if (pdfStatus === "loading") return;
    setPdfStatus("loading");

    const el = textRef.current;

    try {
      if ("__TAURI_INTERNALS__" in window) {
        // ── WKWebView / Tauri ────────────────────────────────────────────────
        // WKWebView applies @media print CSS and reflows to paper dimensions
        // when invoke("print_page") triggers the native print operation.  The
        // tricky part: structura:print-prepare must fire AFTER the DOM reflects
        // the print layout, so overlays measure positions that match what
        // WKWebView will render on paper.
        //
        // Strategy:
        //   1. Resize annotation columns (same as print CSS does).
        //   2. Inject a temporary <style> that mirrors every @media print rule
        //      that changes segment geometry (font sizes, container max-width).
        //   3. Wait for the resulting reflow (double-RAF).
        //   4. Dispatch structura:print-prepare — overlays now measure at
        //      print-equivalent coordinates with flushSync.
        //   5. Invoke the native print dialog.  WKWebView re-applies the same
        //      @media print rules, producing no second reflow.
        //   6. Restore the DOM after the dialog closes.
        const annotCols = el
          ? Array.from(el.querySelectorAll<HTMLElement>('[class~="w-48"]'))
          : [];
        annotCols.forEach(col => { col.style.width = "8rem"; });

        // Mirror the layout-changing subset of @media print rules so overlays
        // re-measure at the positions WKWebView will actually render.
        //
        // IMPORTANT: use an absolute rem value (42rem = 672px) rather than
        // 100% for the container width.  "100%" resolves to the viewport
        // width on screen but to the printable-area width (~680px for A4,
        // ~702px for US Letter) in print context.  A rem value is the same
        // in both contexts, so the pre-measurement here exactly matches what
        // WKWebView renders — keeping RST arrows correctly anchored.
        // Content width varies by paper size: 42rem for Letter, 40rem for A4.
        const contentW = PRINT_CONTENT_WIDTH[paperSize];
        const printSim = document.createElement("style");
        printSim.textContent = [
          `[lang='he'], .text-hebrew { font-size: ${PRINT_SOURCE_SIZE[exportSize]} !important; }`,
          `[lang='grc'], .text-greek { font-size: ${PRINT_SOURCE_SIZE[exportSize]} !important; }`,
          `[data-png-crop-to] { max-width: ${contentW} !important; }`,
          // WordArrowOverlay measures coordinates relative to [data-png-target]
          // (= outerRef, the full-width wrapper div).  Without this rule,
          // outerRef stays at full viewport width during printSim while WKWebView
          // renders it at the content width — creating a horizontal offset equal to
          // (viewport − contentW) / 2 for every free-form arrow path.
          // Constraining outerRef to the same contentW here makes the printSim
          // coordinate origin match the WKWebView print coordinate origin exactly.
          `[data-png-target] { max-width: ${contentW} !important; margin-left: auto !important; margin-right: auto !important; }`,
        ].join("\n");
        document.head.appendChild(printSim);

        try {
          // Give the font-size + max-width reflow time to complete.
          await new Promise<void>(r =>
            requestAnimationFrame(() => requestAnimationFrame(() => r()))
          );

          // Overlays re-measure synchronously (flushSync) at the print layout.
          window.dispatchEvent(new CustomEvent("structura:print-prepare"));

          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("print_page");
        } finally {
          // Restore screen layout — always runs, even if invoke() throws.
          printSim.remove();
          annotCols.forEach(col => { col.style.width = ""; });
        }
      } else {
        // ── Regular browser ──────────────────────────────────────────────────
        // Capture the content as a canvas image (same pipeline as PNG export),
        // then print it inside a hidden iframe. This sidesteps print-CSS reflow
        // and SVG re-measurement timing issues that affect window.print() on
        // the live page — the captured image is already pixel-perfect.
        //
        // PDF is always light-mode regardless of the exportDark toggle.
        // Temporarily strip the dark vars from the content wrapper before
        // capturing, then restore them — size vars are left in place because
        // they don't affect the light/dark appearance.
        const wrapper = textRef.current;
        if (exportDark && wrapper) {
          wrapper.classList.remove("dark");
          for (const key of Object.keys(DARK_EXPORT_STYLE)) {
            wrapper.style.removeProperty(key);
          }
          // Wait for the DOM to repaint in light mode before capturing.
          await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        }

        const pngTargetEl = (el?.querySelector("[data-png-target]") as HTMLElement | null) ?? el;
        const cropTo =
          (pngTargetEl?.querySelector("[data-png-crop-to]") as HTMLElement | null) ?? undefined;
        if (!pngTargetEl) throw new Error("No capture target");
        const bgColor = exportBg === "transparent" ? undefined : exportBg;
        let dataUrl: string;
        try {
          dataUrl = await renderToPng(pngTargetEl, cropTo, 2, bgColor);
        } finally {
          // Always restore the dark wrapper, even if renderToPng throws.
          if (exportDark && wrapper) {
            wrapper.classList.add("dark");
            for (const [key, value] of Object.entries(DARK_EXPORT_STYLE)) {
              wrapper.style.setProperty(key, value as string);
            }
          }
        }

        // Build the optional print header HTML block.
        const headerHtml = buildPrintHeaderHtml(printHeader, hiddenFields, PRINT_HEADER_SIZE[exportSize], PRINT_CONTENT_WIDTH[paperSize]);

        const iframe = document.createElement("iframe");
        iframe.style.cssText =
          "position:fixed;width:0;height:0;border:none;left:-9999px;top:-9999px;";
        document.body.appendChild(iframe);
        try {
          const iDoc = iframe.contentDocument!;
          iDoc.open();
          const pageSize = paperSize === "a4" ? "A4" : "letter";
          const imgMaxW  = PRINT_CONTENT_WIDTH[paperSize];
          iDoc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>
            @page { size: ${pageSize}; margin: 1.5cm; }
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body { background: white; font-family: Georgia, 'Times New Roman', serif; }
            img {
              display: block;
              max-width: ${imgMaxW};
              width: 100%;
              height: auto;
              margin-left: auto;
              margin-right: auto;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .img-wrap {
              break-before: avoid;
              page-break-before: avoid;
            }
          </style></head><body>${headerHtml}<div class="img-wrap"><img src="${dataUrl}"></div></body></html>`);
          iDoc.close();

          // Wait for the image to finish loading inside the iframe.
          await new Promise<void>((resolve) => {
            const img = iDoc.querySelector(".img-wrap img") as HTMLImageElement;
            if (img.complete) { resolve(); return; }
            img.onload = () => resolve();
          });

          // Print and wait until the dialog is dismissed before cleaning up.
          await new Promise<void>((resolve) => {
            iframe.contentWindow!.addEventListener("afterprint", () => resolve(), { once: true });
            iframe.contentWindow!.print();
          });
        } finally {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }
      }
      setPdfStatus("done");
    } catch (err) {
      console.error("PDF export failed:", err);
      setPdfStatus("error");
    }
    setTimeout(() => setPdfStatus("idle"), 3000);
  }

  /**
   * Render an element to a transparent-background PNG data URL.
   *
   * Two rendering paths:
   *
   * Tauri/WKWebView — native capture, scroll-and-stitch:
   *   Calls the Rust `capture_viewport_png` command which uses WKWebView's
   *   `takeSnapshot()` API — the same full HTML renderer that displays the page.
   *   Custom fonts (Ezra SIL, Gentium Plus), BiDi/RTL text shaping, and inline
   *   SVG overlays (RST arrows, word arrows) all render exactly as on screen.
   *   Full-page height is captured by hiding the toolbar, scrolling through the
   *   content in viewport-sized strips, and compositing onto a single canvas.
   *
   * Regular browser — html-to-image:
   *   Serialises the DOM to an SVG <foreignObject> and draws to canvas.  Fonts
   *   embed correctly via the auto-detect path in all desktop browsers.
   *
   * If `cropTo` is supplied the output is cropped to that element's bounds
   * (used to trim blank side-margins from the max-w-4xl inner container).
   */
  /**
   * Browser-only: render `el` to an HTMLCanvasElement at the given pixelRatio.
   * Crop coordinates are captured before the async toCanvas call to avoid the
   * screen-remeasure scrollbar-shift race (see renderToPng comment).
   */
  async function renderToCanvas(
    el: HTMLElement,
    cropTo: HTMLElement | undefined,
    pixelRatio: number,
    backgroundColor?: string,
  ): Promise<HTMLCanvasElement> {
    const { toCanvas } = await import("html-to-image");
    const baseOpts = backgroundColor ? { pixelRatio, backgroundColor } : { pixelRatio };
    const render = (opts: object) => toCanvas(el, { ...baseOpts, ...opts });

    const elRect   = cropTo ? el.getBoundingClientRect() : null;
    const cropRect = cropTo ? cropTo.getBoundingClientRect() : null;

    // Capture expected canvas size before render so we can detect scaling.
    // html-to-image caps canvas dimensions at 16384 px (checkCanvasDimensions)
    // and scales content proportionally when exceeded.  If that happens, our
    // crop coordinates (at the original pixelRatio) point to the wrong pixels.
    const expectedW = el.clientWidth  * pixelRatio;
    const expectedH = el.clientHeight * pixelRatio;

    let canvas: HTMLCanvasElement;
    try {
      canvas = await render({});
    } catch {
      canvas = await render({ skipFonts: true });
    }

    if (cropTo && elRect && cropRect) {
      // Compute scale factors in case html-to-image capped the canvas dimensions.
      const scaleX = canvas.width  / expectedW;
      const scaleY = canvas.height / expectedH;

      const sx = Math.round((cropRect.left - elRect.left) * pixelRatio * scaleX);
      const sy = Math.round((cropRect.top  - elRect.top)  * pixelRatio * scaleY);
      const sw = Math.round(cropRect.width  * pixelRatio * scaleX);
      const sh = Math.round(cropRect.height * pixelRatio * scaleY);
      const cropped = document.createElement("canvas");
      cropped.width  = sw;
      cropped.height = sh;
      cropped.getContext("2d")!.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return cropped;
    }
    return canvas;
  }

  async function renderToPng(el: HTMLElement, cropTo?: HTMLElement, pixelRatio = 2, backgroundColor?: string): Promise<string> {
    // ── Tauri path: native WKWebView HTML renderer ───────────────────────────
    if ("__TAURI_INTERNALS__" in window) {
      const { invoke } = await import("@tauri-apps/api/core");
      const dpr = window.devicePixelRatio || 1;

      // Hide the export toolbar (display:none removes it from layout so it
      // doesn't leave a blank gap and doesn't appear in the screenshot).
      const toolbar = document.querySelector<HTMLElement>(".export-toolbar");
      const prevDisplay = toolbar?.style.display ?? "";
      if (toolbar) toolbar.style.display = "none";

      const savedScrollX = window.scrollX;
      const savedScrollY = window.scrollY;

      const exportPageEl = document.querySelector<HTMLElement>("[data-export-page]");
      const prevBodyBg   = document.body.style.background;
      const prevPageBg   = exportPageEl?.style.backgroundColor ?? "";

      // Scroll-and-stitch helper: sets `bg` on the page, captures viewport
      // strips, composites onto a solid-filled canvas, and returns it.
      // WKWebView takeSnapshot() always renders over an opaque (white) native
      // background — it does not produce transparent pixels — so we always
      // capture with a solid bg and derive transparency in the caller when needed.
      async function stitch(bg: string): Promise<HTMLCanvasElement> {
        document.body.style.background = bg;
        if (exportPageEl) exportPageEl.style.backgroundColor = bg;

        // Wait for the background paint before measuring coordinates.
        await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));

        const elRect      = el.getBoundingClientRect();
        const totalHeight = el.scrollHeight;
        const elLeft      = elRect.left;

        const MARGIN_CSS   = Math.ceil(0.10 * 96); // ≈ 10 CSS px
        const topMarginCSS = MARGIN_CSS;
        let srcXOffset     = 0;
        let outCSSW        = elRect.width;

        if (cropTo) {
          const cRect         = cropTo.getBoundingClientRect();
          const maxLeftExpand = Math.max(0, cRect.left - elLeft);
          const leftExpand    = Math.min(MARGIN_CSS, maxLeftExpand);
          srcXOffset = (cRect.left - leftExpand) - elLeft;
          outCSSW    = cRect.width + leftExpand + MARGIN_CSS;
        }

        const outW = Math.round(outCSSW * dpr);
        const outH = Math.round((totalHeight + topMarginCSS + MARGIN_CSS) * dpr);

        const canvas = document.createElement("canvas");
        canvas.width  = outW;
        canvas.height = outH;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, outW, outH);

        const scrollBase = savedScrollY + elRect.top;
        const viewH      = window.innerHeight;
        let destCSSY     = 0;

        while (destCSSY < totalHeight) {
          window.scrollTo(0, scrollBase + destCSSY);

          await new Promise<void>(r =>
            requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50)))
          );

          const b64 = await invoke<string>("capture_viewport_png");

          const rect         = el.getBoundingClientRect();
          const visibleElTop = Math.max(0, rect.top);
          const remaining    = totalHeight - destCSSY;
          const stripCSS     = Math.min(viewH - visibleElTop, remaining);
          if (stripCSS <= 0) break;

          const srcX = Math.round((rect.left + srcXOffset) * dpr);
          const srcY = Math.round(visibleElTop             * dpr);
          const srcH = Math.round(stripCSS                 * dpr);
          const dstY = Math.round((destCSSY + topMarginCSS) * dpr);

          await new Promise<void>((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              ctx.drawImage(img, srcX, srcY, outW, srcH, 0, dstY, outW, srcH);
              resolve();
            };
            img.onerror = reject;
            img.src = `data:image/png;base64,${b64}`;
          });

          destCSSY += stripCSS;
        }

        // Reset scroll so the next stitch pass starts from a clean position.
        window.scrollTo(savedScrollX, savedScrollY);
        return canvas;
      }

      try {
        if (!backgroundColor) {
          // Transparent export — dual-pass compositing.
          // Because WKWebView takeSnapshot() composites over the native window
          // background (white) regardless of CSS transparency, we capture once
          // on white and once on black, then recover true RGBA per-pixel:
          //
          //   on white:  p_w = c·α + 255·(1−α)
          //   on black:  p_b = c·α
          //   → α = 255 − (p_w − p_b)
          //   → c = p_b / α
          const white = await stitch("white");
          const black = await stitch("black");

          const { width: W, height: H } = white;
          const out    = document.createElement("canvas");
          out.width    = W;
          out.height   = H;
          const outCtx = out.getContext("2d")!;

          const wPx  = white.getContext("2d")!.getImageData(0, 0, W, H).data;
          const bPx  = black.getContext("2d")!.getImageData(0, 0, W, H).data;
          const oImg = outCtx.createImageData(W, H);

          for (let i = 0; i < wPx.length; i += 4) {
            const a = Math.round(
              255 - ((wPx[i] - bPx[i]) + (wPx[i+1] - bPx[i+1]) + (wPx[i+2] - bPx[i+2])) / 3
            );
            if (a > 0) {
              const af = a / 255;
              oImg.data[i]   = Math.min(255, Math.round(bPx[i]   / af));
              oImg.data[i+1] = Math.min(255, Math.round(bPx[i+1] / af));
              oImg.data[i+2] = Math.min(255, Math.round(bPx[i+2] / af));
            }
            oImg.data[i+3] = a;
          }

          outCtx.putImageData(oImg, 0, 0);
          return out.toDataURL("image/png");
        } else {
          // Solid background — single pass.
          return (await stitch(backgroundColor)).toDataURL("image/png");
        }
      } finally {
        window.scrollTo(savedScrollX, savedScrollY);
        if (toolbar) toolbar.style.display = prevDisplay;
        document.body.style.background = prevBodyBg;
        if (exportPageEl) exportPageEl.style.backgroundColor = prevPageBg;
      }
    }

    // ── Regular browser path: html-to-image ──────────────────────────────────
    // Delegates to renderToCanvas (crop-coordinate race fix lives there).
    const canvas = await renderToCanvas(el, cropTo, pixelRatio, backgroundColor);
    return canvas.toDataURL("image/png");
  }

  /**
   * Export the chapter/passage as an image in one of three quality presets:
   *
   *   "presentation" — PNG at 1× pixel ratio (compact file, screen/slide use)
   *   "hifi"         — PNG at 1.5× (144 PPI, crisp on HiDPI / Retina screens)
   *   "print"        — TIFF at ≈3.125× (300 DPI), CMYK colour, no compression
   *
   * Pixel-ratio mapping assumes a 96 CSS px/in reference density:
   *   1  × 96 =  96 PPI  → presentation (close to the 72 PPI target)
   *   1.5× 96 = 144 PPI  → high-fidelity
   *   300 / 96 ≈ 3.125×  → print-ready 300 DPI
   *
   * The Tauri path always captures at native device DPR via WKWebView; the
   * pixelRatio only affects the browser (html-to-image) path.
   */
  async function handleImageExport(preset: ImagePreset) {
    if (!textRef.current || imgStatus === "loading") return;
    setImgStatus("loading");

    // Trigger a full overlay remeasure and wait for it to settle.
    // structura:screen-remeasure is dispatched by the exportSize useEffect after
    // RAF+160 ms; the overlay then runs a double-RAF before updating React state.
    // Dispatching it here and waiting 250 ms guarantees the SVG is fully repainted
    // at the current font size before the viewport screenshot is taken.
    window.dispatchEvent(new CustomEvent("structura:screen-remeasure"));
    await new Promise<void>(r => setTimeout(r, 250));

    try {
      // [data-png-target]: outerRef — full-width so nothing is clipped.
      // [data-png-crop-to]: containerRef (max-w-4xl) — trims blank side margins.
      const pngTarget =
        (textRef.current.querySelector("[data-png-target]") as HTMLElement | null)
        ?? textRef.current;
      const cropTo =
        pngTarget.querySelector("[data-png-crop-to]") as HTMLElement | undefined ?? undefined;

      // For the browser html-to-image path, backgroundColor is passed directly
      // to toCanvas (the html-to-image option). For the Tauri viewport-capture
      // path, the background is already on textRef and rendered by WKWebView.
      const bgColor = exportBg === "transparent" ? undefined : exportBg;

      const pixelRatio =
        preset === "presentation" ? 1      :
        preset === "hifi"         ? 1.5    :
        /* print */                 300 / 96; // ≈3.125 → 300 DPI

      if (preset === "print") {
        // ── TIFF / CMYK path ────────────────────────────────────────────────
        if ("__TAURI_INTERNALS__" in window) {
          // Tauri captures at native DPR; load the result into a canvas so we
          // can apply the same RGBA→CMYK conversion as the browser path.
          const dataUrlPng = await renderToPng(pngTarget, cropTo, pixelRatio);
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = reject;
            i.src = dataUrlPng;
          });
          const tmp = document.createElement("canvas");
          tmp.width = img.width; tmp.height = img.height;
          tmp.getContext("2d")!.drawImage(img, 0, 0);
          const tiffBytes = rgbaCanvasToTiff(tmp, 300);
          const blob = new Blob([tiffBytes], { type: "image/tiff" });
          const tiffDataUrl = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader();
            fr.onload  = () => resolve(fr.result as string);
            fr.onerror = reject;
            fr.readAsDataURL(blob);
          });
          const { invoke } = await import("@tauri-apps/api/core");
          const saved = await invoke<boolean>("save_file", {
            filename: `structura-${filename}.tif`,
            dataUrl: tiffDataUrl,
            filterName: "TIFF Image",
            ext: "tif",
          });
          if (!saved) { setImgStatus("idle"); return; }
        } else {
          // Browser path: render to canvas, convert to CMYK TIFF, download.
          const canvas = await renderToCanvas(pngTarget, cropTo, pixelRatio, bgColor);
          const tiffBytes = rgbaCanvasToTiff(canvas, 300);
          const blob = new Blob([tiffBytes], { type: "image/tiff" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `structura-${filename}.tif`;
          a.click();
          URL.revokeObjectURL(url);
        }
      } else {
        // ── PNG path (presentation or hifi) ─────────────────────────────────
        const url = await renderToPng(pngTarget, cropTo, pixelRatio, bgColor);

        // WKWebView (Tauri Mac) does not honour `<a download>` for data URLs.
        if ("__TAURI_INTERNALS__" in window) {
          const { invoke } = await import("@tauri-apps/api/core");
          const saved = await invoke<boolean>("save_file", {
            filename: `structura-${filename}.png`,
            dataUrl: url,
            filterName: "PNG Image",
            ext: "png",
          });
          if (!saved) { setImgStatus("idle"); return; }
        } else {
          const a = document.createElement("a");
          a.href = url;
          a.download = `structura-${filename}.png`;
          a.click();
        }
      }

      setImgStatus("done");
    } catch (err) {
      console.error("Image export failed:", err);
      setImgStatus("error");
    }
    setTimeout(() => setImgStatus("idle"), 3000);
  }

  async function handleSlides() {
    if (slidesStatus === "loading") return;
    setSlidesStatus("loading");
    try {
      const res = await fetch(revealHref);
      if (!res.ok) throw new Error(`${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `structura-${filename}.html`;
      a.click();
      URL.revokeObjectURL(url);
      setSlidesStatus("done");
    } catch (err) {
      console.error("Slides export failed:", err);
      setSlidesStatus("idle");
    }
    setTimeout(() => setSlidesStatus("idle"), 2000);
  }

  const btnBase =
    "px-3 py-1.5 rounded text-xs font-medium transition-colors disabled:opacity-50";
  const btnPrimary = `${btnBase} bg-stone-700 text-white hover:bg-stone-800`;
  const btnSecondary = `${btnBase} bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:bg-stone-200 dark:hover:bg-stone-700`;

  return (
    <>
      {/* Print-only CSS — establishes the baseline light-mode print theme. */}
      <style>{`
        @media print {
          .export-toolbar { display: none !important; }
          @page { size: ${paperSize === "a4" ? "A4" : "letter"}; margin: 1.5cm; }
          .export-print-header {
            max-width: ${PRINT_CONTENT_WIDTH[paperSize]} !important;
            margin-left: auto !important;
            margin-right: auto !important;
            padding: 1.5rem 1.5rem 0.75rem !important;
            border-bottom: 1px solid #ddd8ce;
            margin-bottom: 0.5rem;
            font-size: ${PRINT_HEADER_SIZE[exportSize]} !important;
          }
          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }

          /* Annotation column: shrink from w-48 (12 rem) to 8 rem in portrait
             layout so source and translation columns each get ~206 px.
             handlePdf() applies the same change in JS before measuring arrows,
             keeping SVG coordinates consistent with the printed layout. */
          [data-png-target] [class~="w-48"] { width: 8rem !important; }

          /* Content container: use a fixed rem width rather than 100%.
             "100%" would resolve to the printable-area width in print context
             but to the viewport width on screen, so the pre-print JS measurement
             and the actual WKWebView render would use different widths — shifting
             RST arrows off their anchor points.  A rem value is the same in both
             contexts.  Width is 42rem for Letter, 40rem for A4. */
          [data-png-crop-to] { max-width: ${PRINT_CONTENT_WIDTH[paperSize]} !important; }

          /* Constrain the outer wrapper (WordArrowOverlay's coordinate origin) to
             the same width so free-form arrow paths computed during the
             structura:print-prepare pre-measurement land at identical pixel
             positions in the WKWebView render.  Without this, outerRef is full
             viewport width on screen but only ≈content-width in the print context,
             shifting every free-form arrow by (viewport − contentW) / 2.
             margin: auto centers the block within the printable area. */
          [data-png-target] { max-width: ${PRINT_CONTENT_WIDTH[paperSize]} !important; margin-left: auto !important; margin-right: auto !important; break-before: avoid; page-break-before: avoid; }

          /* Default: force light-mode CSS variables so print is black-on-white.
             The dark-export override block below supersedes this when active. */
          [data-export-page] {
            background: white !important;
            --background: white;
            --foreground: #1f2f3f;
            --surface: #ffffff;
            --surface-muted: #f1ede5;
            --border: #ddd8ce;
            --border-muted: #ccc5b8;
            --text-muted: #7a6e5e;
            --accent: #c89b3c;
            --accent-hover: #a87d28;
            --interlinear-color: #b04a32;
          }

          /* Reduce source-text font sizes for print.  Screen values (≈22 px Hebrew,
             ≈20 px Greek) are too large for a printed study document; the size
             follows the S/M/L selector (9 pt / 11 pt / 13 pt).  handlePdf()
             pre-applies these same rules via a temporary injected stylesheet so
             overlays can re-measure at the correct print positions before the
             native dialog opens. */
          [lang="he"], .text-hebrew { font-size: ${PRINT_SOURCE_SIZE[exportSize]} !important; }
          [lang="grc"], .text-greek { font-size: ${PRINT_SOURCE_SIZE[exportSize]} !important; }

          /* Translation footnotes: force a legible colour so they always print
             clearly regardless of light/dark mode. */
          [data-seg-translation] p.italic { color: #3d3530 !important; }
          [data-seg-translation] p.italic sup { color: #6b6058 !important; }
          /* Keep each footnote's text on the same page — prevents a lone
             superscript anchor appearing on one page with the text on the next. */
          [data-seg-translation] > div { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>


      {/* Floating toolbar */}
      <div
        className="export-toolbar sticky top-4 z-20 flex justify-between px-6 pointer-events-none"
        aria-hidden="false"
      >
        <Link
          href={backHref}
          className="pointer-events-auto px-3 py-1.5 rounded-xl shadow-lg border text-xs font-medium transition-colors"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--border)",
            color: "var(--text-muted)",
          }}
          title={t("exportUi.goBack")}
        >
          {t("exportUi.back")}
        </Link>
        <div
          className="pointer-events-auto flex items-center gap-2 px-4 py-2 rounded-xl shadow-lg border text-sm"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--border)",
          }}
        >
          <span className="text-xs font-medium mr-1" style={{ color: "var(--text-muted)" }}>
            {t("exportUi.export")}
          </span>

          {/* Dark / light export toggle */}
          <button
            onClick={() => setExportDark(v => !v)}
            title={exportDark ? t("exportUi.toLight") : t("exportUi.toDark")}
            className={[
              btnBase,
              "w-[2.1rem] text-center",
              exportDark
                ? "bg-stone-800 text-amber-300 hover:bg-stone-700 ring-1 ring-stone-600"
                : "bg-stone-100 text-stone-500 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-400 dark:hover:bg-stone-700",
            ].join(" ")}
          >
            {exportDark ? "🌙" : "☀️"}
          </button>

          {/* Font size: S / M / L */}
          <div
            className="flex rounded overflow-hidden border"
            style={{ borderColor: "var(--border)" }}
            title={t("exportUi.fontSize")}
          >
            {(["sm", "md"] as ExportSize[]).map((sz, i) => (
              <button
                key={sz}
                onClick={() => setExportSize(sz)}
                title={sz === "sm" ? t("exportUi.small") : t("exportUi.medium")}
                className={[
                  "px-2 py-1 text-xs font-medium transition-colors leading-none",
                  i > 0 ? "border-l" : "",
                  exportSize === sz
                    ? "bg-stone-600 text-white dark:bg-stone-500"
                    : "bg-stone-100 text-stone-600 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700",
                ].join(" ")}
                style={i > 0 ? { borderColor: "var(--border)" } : undefined}
              >
                {sz === "sm" ? "S" : "M"}
              </button>
            ))}
          </div>

          {/* Background: transparent / white / black */}
          <div
            className="flex rounded overflow-hidden border"
            style={{ borderColor: "var(--border)" }}
            title={t("exportUi.background")}
          >
            {(["transparent", "white", "black"] as ExportBg[]).map((bg, i) => (
              <button
                key={bg}
                onClick={() => setExportBg(bg)}
                title={bg === "transparent" ? t("exportUi.transparent") : bg === "white" ? t("exportUi.white") : t("exportUi.black")}
                className={[
                  "px-2 py-1 transition-colors leading-none flex items-center justify-center",
                  i > 0 ? "border-l" : "",
                  exportBg === bg
                    ? "bg-stone-600 dark:bg-stone-500"
                    : "bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700",
                ].join(" ")}
                style={i > 0 ? { borderColor: "var(--border)" } : undefined}
              >
                {bg === "transparent" ? (
                  <span style={{ display: "inline-block", width: "0.7rem", height: "0.7rem", border: "1.5px dashed", borderColor: exportBg === bg ? "white" : "#78716c", borderRadius: "2px" }} />
                ) : (
                  <span style={{ display: "inline-block", width: "0.7rem", height: "0.7rem", background: bg, border: bg === "white" ? "1px solid #aaa" : "1px solid #444", borderRadius: "2px" }} />
                )}
              </button>
            ))}
          </div>

          {/* Paper size: Letter / A4 */}
          <div
            className="flex rounded overflow-hidden border"
            style={{ borderColor: "var(--border)" }}
            title={t("exportUi.paperSize")}
          >
            {(["letter", "a4"] as PaperSize[]).map((ps, i) => (
              <button
                key={ps}
                onClick={() => setPaperSize(ps)}
                title={ps === "letter" ? t("exportUi.letter") : t("exportUi.a4")}
                className={[
                  "px-2 py-1 text-xs font-medium transition-colors leading-none",
                  i > 0 ? "border-l" : "",
                  paperSize === ps
                    ? "bg-stone-600 text-white dark:bg-stone-500"
                    : "bg-stone-100 text-stone-600 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700",
                ].join(" ")}
                style={i > 0 ? { borderColor: "var(--border)" } : undefined}
              >
                {ps === "letter" ? t("exportUi.ltr") : "A4"}
              </button>
            ))}
          </div>

          {verses.length > 1 && (
            <div className="flex items-center gap-1 text-xs" title={t("exportUi.versesTitle")}>
              <span style={{ color: "var(--text-muted)" }}>{t("exportUi.verses")}</span>
              <select
                aria-label={t("exportUi.fromVerse")}
                value={fromIdx}
                onChange={(e) => {
                  const i = Number(e.target.value);
                  setFromIdx(i);
                  if (toIdx < i) setToIdx(i);
                }}
                className="rounded border px-1 py-0.5 text-xs"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)", color: "var(--foreground)" }}
              >
                {verses.map((v, i) => <option key={i} value={i}>{verseLabel(v)}</option>)}
              </select>
              <span style={{ color: "var(--text-muted)" }}>–</span>
              <select
                aria-label={t("exportUi.toVerse")}
                value={toIdx}
                onChange={(e) => {
                  const i = Number(e.target.value);
                  setToIdx(i);
                  if (fromIdx > i) setFromIdx(i);
                }}
                className="rounded border px-1 py-0.5 text-xs"
                style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)", color: "var(--foreground)" }}
              >
                {verses.map((v, i) => <option key={i} value={i}>{verseLabel(v)}</option>)}
              </select>
              {isSubRange && (
                <button
                  onClick={() => { setFromIdx(0); setToIdx(lastIdx); }}
                  title={t("exportUi.allVersesTitle")}
                  className="px-1.5 py-0.5 rounded text-xs bg-stone-100 text-stone-600 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
                >
                  {t("exportUi.allVerses")}
                </button>
              )}
            </div>
          )}

          <span className="w-px h-4 rounded" style={{ backgroundColor: "var(--border)" }} aria-hidden="true" />

          <button
            className={pdfStatus === "error" ? `${btnBase} bg-red-600 text-white` : btnPrimary}
            onClick={handlePdf}
            disabled={pdfStatus === "loading"}
            title={t("exportUi.pdfTitle")}
          >
            {pdfStatus === "loading"
              ? t("exportUi.opening")
              : pdfStatus === "done"
                ? "✓ PDF"
                : pdfStatus === "error"
                  ? t("exportUi.pdfFailed")
                  : "📄 PDF"}
          </button>
          <ImageExportMenu status={imgStatus} onExport={handleImageExport} />
          {/* Slides export hidden — code preserved, not yet exposed in UI
          <button
            className={btnSecondary}
            onClick={handleSlides}
            disabled={slidesStatus === "loading"}
            title="Download a self-contained Reveal.js HTML presentation"
          >
            {slidesStatus === "loading" ? "Building…" : slidesStatus === "done" ? "✓ Slides" : "🎞 Slides"}
          </button>
          */}

          {noteContext && (
            <>
              <span
                className="w-px h-4 rounded"
                style={{ backgroundColor: "var(--border)" }}
                aria-hidden="true"
              />
              <NotesExportMenu
                noteKeys={noteContext.keys}
                title={noteContext.title}
                filename={filename}
                metaKey={noteContext.metaKey}
              />
            </>
          )}

          {hasContentMenu && (
            <>
              <span className="w-px h-4 rounded" style={{ backgroundColor: "var(--border)" }} aria-hidden="true" />
              <div ref={contentMenuRef} className="relative">
                <button
                  className={btnSecondary}
                  onClick={() => setContentOpen(o => !o)}
                  title={t("exportUi.contentTitle")}
                >
                  {t("exportUi.content")} {contentOpen ? "▴" : "▾"}
                </button>
                {contentOpen && (
                  <div
                    className="absolute right-0 top-full mt-1 w-52 rounded-lg shadow-lg border z-50 py-2 px-3 space-y-1.5"
                    style={{ backgroundColor: "var(--surface)", borderColor: "var(--border)" }}
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--text-muted)" }}>
                      {t("exportUi.includeHeader")}
                    </p>
                    {headerFields.map(field => (
                      <label key={field.id} className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={!hiddenFields.has(field.id)}
                          onChange={() => toggleField(field.id)}
                          className="accent-amber-600"
                        />
                        <span className="text-xs" style={{ color: "var(--foreground)" }}>{field.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Content area.
          data-export-size — matched by the [data-export-size="sm/lg"] CSS rules in
          the <style> block above to set --hebrew/greek/translation-font-size vars.
          When exportDark is true:
            • className="dark"  → activates all Tailwind dark: utilities on descendants
            • DARK_EXPORT_STYLE → overrides :root CSS vars for this subtree so every
              var(--foreground) / var(--surface) / etc. resolves to the dark palette
            • background        → fills the wrapper itself with the dark background */}
      <div
        ref={textRef}
        data-export-size={exportSize}
        className={exportDark ? "dark" : ""}
        style={{ ...(exportDark ? DARK_EXPORT_STYLE : {}), ...BG_EXPORT_STYLES[exportBg] }}
      >
        {/* Print-only header — hidden on screen, rendered by WKWebView at print time.
            Font size is set by .export-print-header in @media print; all child sizes use em. */}
        {printHeader && (
          <div className="hidden print:block export-print-header">
            <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.25em", fontWeight: "bold" }}>
              {printHeader.title}
            </h1>
            <p style={{ fontSize: "0.75em", color: "#78716c", marginTop: "0.125em" }}>{printHeader.subtitle}</p>
            {printHeader.authorName && !hiddenFields.has("__author__") && (
              <p style={{ fontSize: "0.75em", color: "#78716c" }}>Author: {printHeader.authorName}</p>
            )}
            {printHeader.mainIdea && !hiddenFields.has("__mainidea__") && (
              <div style={{ marginTop: "0.75em" }}>
                <p style={{ fontSize: "0.67em", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "#9c8b78" }}>Main Idea</p>
                <p style={{ fontSize: "1em", color: "#3d3530", marginTop: "0.125em" }}>{printHeader.mainIdea}</p>
              </div>
            )}
            {printHeader.outlineHtml && !hiddenFields.has("__outline__") && (
              <div style={{ marginTop: "0.75em" }}>
                <p style={{ fontSize: "0.67em", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "#9c8b78" }}>{t("exportUi.outline")}</p>
                <div style={{ fontSize: "1em", color: "#3d3530", marginTop: "0.125em" }} dangerouslySetInnerHTML={{ __html: printHeader.outlineHtml }} />
              </div>
            )}
            {(printHeader.customFields ?? []).filter(f => f.value && !hiddenFields.has(f.id)).map(f => (
              <div key={f.id} style={{ marginTop: "0.75em" }}>
                <p style={{ fontSize: "0.67em", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", color: "#9c8b78" }}>{f.name}</p>
                <p style={{ fontSize: "1em", color: "#3d3530", marginTop: "0.125em", whiteSpace: "pre-wrap" }}>{f.value}</p>
              </div>
            ))}
          </div>
        )}
        <ExportVerseRangeContext.Provider value={verseRange}>
          {children}
        </ExportVerseRangeContext.Provider>
      </div>
    </>
  );
}
