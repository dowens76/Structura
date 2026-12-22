import { useEffect, type RefObject } from "react";

/** Viewport y of the top of the text area actually visible inside the
 *  chapter scroll container — i.e. below the sticky toolbar, which is a child
 *  of the container and covers its top edge. */
export function textVisibleTop(container: HTMLElement): number {
  const top = container.getBoundingClientRect().top;
  const toolbar = container.querySelector<HTMLElement>(":scope > [data-chapter-toolbar-area]");
  if (!toolbar) return top;
  return Math.max(top, toolbar.getBoundingClientRect().bottom);
}

interface Anchor {
  el: HTMLElement;
  verseKey: string;
  wordId: string | null;
  /** Anchor element's top, relative to the visible top edge of the text. */
  offset: number;
}

const VERSE_SEL = "[data-passage-verse-key]";

/** First verse wrapper whose bottom is below `visibleTop` (binary search —
 *  verses are stacked in document order). */
function firstVisibleVerse(verses: NodeListOf<HTMLElement>, visibleTop: number): HTMLElement | null {
  let lo = 0, hi = verses.length - 1, found: HTMLElement | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (verses[mid].getBoundingClientRect().bottom > visibleTop + 1) {
      found = verses[mid];
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return found;
}

function pickAnchor(container: HTMLElement): Anchor | null {
  // At the very top there's nothing to hold: let new content push down.
  if (container.scrollTop <= 0) return null;
  const visibleTop = textVisibleTop(container);
  const verse = firstVisibleVerse(container.querySelectorAll<HTMLElement>(VERSE_SEL), visibleTop);
  if (!verse) return null;
  const verseKey = verse.dataset.passageVerseKey ?? "";
  // Prefer the first visible word — finer than the verse box, so the line
  // being read stays put even when the anchor verse itself grows above it.
  for (const w of verse.querySelectorAll<HTMLElement>("[data-word-id]")) {
    const r = w.getBoundingClientRect();
    if (r.height === 0 || r.bottom <= visibleTop + 1) continue;
    return { el: w, verseKey, wordId: w.dataset.wordId ?? null, offset: r.top - visibleTop };
  }
  return { el: verse, verseKey, wordId: null, offset: verse.getBoundingClientRect().top - visibleTop };
}

/** Re-find an anchor whose element was replaced by a re-render. */
function resolveAnchorEl(container: HTMLElement, a: Anchor): HTMLElement | null {
  if (a.el.isConnected && container.contains(a.el)) return a.el;
  const verse = container.querySelector<HTMLElement>(
    `[data-passage-verse-key="${CSS.escape(a.verseKey)}"]`
  );
  if (!verse) return null;
  if (a.wordId) {
    const w = verse.querySelector<HTMLElement>(`[data-word-id="${CSS.escape(a.wordId)}"]`);
    if (w) return w;
  }
  return verse;
}

/**
 * Keep the text the user is reading in place when the layout above it
 * changes height — e.g. toggling the ¶ tool adds or removes vertical space
 * on every paragraph. Browsers' native CSS scroll anchoring would do this,
 * but WebKit (the packaged desktop app's webview) doesn't implement it, so
 * the view jumped there. The caller should also set `overflow-anchor: none`
 * on the container so Chromium doesn't double-correct.
 *
 * The anchor (first word visible below the sticky toolbar, with its offset)
 * is re-recorded on every scroll; when anything in the text resizes, the
 * container is scrolled so that word sits at the same offset again.
 */
export function useScrollAnchor(
  containerRef: RefObject<HTMLElement | null>,
  /** Changes whenever the set of rendered verses changes, so the observed
   *  elements are refreshed. */
  versesKey: unknown,
) {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let anchor: Anchor | null = pickAnchor(container);

    function onScroll() {
      anchor = pickAnchor(container!);
    }

    const ro = new ResizeObserver(() => {
      if (!anchor) return;
      const el = resolveAnchorEl(container!, anchor);
      if (!el) { anchor = pickAnchor(container!); return; }
      const offset = el.getBoundingClientRect().top - textVisibleTop(container!);
      const diff = offset - anchor.offset;
      if (Math.abs(diff) >= 1) {
        container!.scrollTop += diff;
      }
      anchor = { ...anchor, el };
    });
    // Direct children (sticky toolbar + content column) catch most changes;
    // the verse wrappers catch a change above the anchor that happens to be
    // offset by an equal change below it (total height unchanged).
    for (const child of container.children) ro.observe(child);
    for (const v of container.querySelectorAll<HTMLElement>(VERSE_SEL)) ro.observe(v);

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [containerRef, versesKey]);
}
