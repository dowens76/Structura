"use client";

import { useCallback, useSyncExternalStore } from "react";
import { PLOT_ELEMENTS, LEGACY_PLOT_LABEL_ALIASES } from "@/lib/utils/annotations";

// User overrides for plot clause-label colors, persisted in app_settings via
// /api/settings/plot-label-colors. Module-level cache + useSyncExternalStore
// (same pattern as useSynopticCategories) so every annotation badge and the
// Settings panel share one copy and re-render together on change.
export type PlotColorOverrides = Record<string, string>;

let cache: PlotColorOverrides = {};
let fetched = false;
const listeners = new Set<() => void>();

function notify() { for (const l of listeners) l(); }

function ensureFetched() {
  if (fetched || typeof window === "undefined") return;
  fetched = true;
  fetch("/api/settings/plot-label-colors")
    .then((r) => (r.ok ? r.json() : { colors: {} }))
    .then((d: { colors?: PlotColorOverrides }) => {
      if (persistTimer) return; // a local edit is newer than this response
      cache = d.colors ?? {}; notify();
    })
    .catch(() => { fetched = false; /* retry on next mount */ });
}

function subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }
function getSnapshot() { return cache; }
const EMPTY: PlotColorOverrides = {};
function getServerSnapshot() { return EMPTY; }

// Native color inputs fire on every drag step; update the UI immediately but
// write the whole map once the user pauses.
let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    fetch("/api/settings/plot-label-colors", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ colors: cache }),
    }).catch((e) => console.error("Saving plot label colors failed:", e));
  }, 300);
}

const DEFAULTS = new Map<string, string>(PLOT_ELEMENTS.map((p) => [p.label, p.color]));

/** Effective color for a plot label: user override (a legacy abbreviation such
 *  as "Con" follows its full label's override), else the built-in default.
 *  Undefined for unknown labels, so callers fall back to the stored row color. */
export function resolvePlotColor(label: string, overrides: PlotColorOverrides): string | undefined {
  const full = LEGACY_PLOT_LABEL_ALIASES[label] ?? label;
  return overrides[label] ?? overrides[full] ?? DEFAULTS.get(label);
}

export function usePlotLabelColors() {
  ensureFetched();
  const overrides = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const plotColor = useCallback(
    (label: string) => resolvePlotColor(label, overrides),
    [overrides],
  );

  /** Set (or with null, clear) one label's override; label "all" + null resets every label. */
  const setPlotColor = useCallback((label: string | "all", color: string | null) => {
    let next: PlotColorOverrides;
    if (label === "all") next = {};
    else {
      next = { ...cache };
      if (color && color.toUpperCase() !== DEFAULTS.get(label)?.toUpperCase()) next[label] = color.toUpperCase();
      else delete next[label];
    }
    cache = next;
    notify();
    schedulePersist();
  }, []);

  return { overrides, plotColor, setPlotColor };
}
