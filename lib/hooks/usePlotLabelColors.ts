"use client";

import { useCallback, useSyncExternalStore } from "react";
import { LEGACY_PLOT_LABEL_ALIASES, plotDefaultColor, type PlotPalette } from "@/lib/utils/annotations";

// Plot clause-label colors: the chosen built-in palette (standard or
// colorblind-friendly) plus per-label user overrides on top of it, persisted
// in app_settings via /api/settings/plot-label-colors. Module-level cache +
// useSyncExternalStore (same pattern as useSynopticCategories) so every
// annotation badge and the Settings panel share one copy and re-render
// together on change.
export type PlotColorOverrides = Record<string, string>;
type PlotColorState = { colors: PlotColorOverrides; palette: PlotPalette };

let cache: PlotColorState = { colors: {}, palette: "standard" };
let fetched = false;
const listeners = new Set<() => void>();

function notify() { for (const l of listeners) l(); }

function ensureFetched() {
  if (fetched || typeof window === "undefined") return;
  fetched = true;
  fetch("/api/settings/plot-label-colors")
    .then((r) => (r.ok ? r.json() : {}))
    .then((d: { colors?: PlotColorOverrides; palette?: PlotPalette }) => {
      if (persistTimer) return; // a local edit is newer than this response
      cache = { colors: d.colors ?? {}, palette: d.palette === "colorblind" ? "colorblind" : "standard" };
      notify();
    })
    .catch(() => { fetched = false; /* retry on next mount */ });
}

function subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb); }; }
function getSnapshot() { return cache; }
const EMPTY: PlotColorState = { colors: {}, palette: "standard" };
function getServerSnapshot() { return EMPTY; }

// Native color inputs fire on every drag step; update the UI immediately but
// write the whole state once the user pauses.
let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    fetch("/api/settings/plot-label-colors", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cache),
    }).catch((e) => console.error("Saving plot label colors failed:", e));
  }, 300);
}

/** Effective color for a plot label: user override, else the active
 *  palette's default. A legacy abbreviation such as "Con" follows its full
 *  label's override and default. Undefined for unknown labels, so callers
 *  fall back to the stored row color. */
export function resolvePlotColor(
  label: string,
  overrides: PlotColorOverrides,
  palette: PlotPalette = "standard",
): string | undefined {
  const full = LEGACY_PLOT_LABEL_ALIASES[label] ?? label;
  return overrides[label] ?? overrides[full] ?? plotDefaultColor(full, palette);
}

export function usePlotLabelColors() {
  ensureFetched();
  const { colors: overrides, palette } = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const plotColor = useCallback(
    (label: string) => resolvePlotColor(label, overrides, palette),
    [overrides, palette],
  );

  /** Set (or with null, clear) one label's override; label "all" + null resets every label. */
  const setPlotColor = useCallback((label: string | "all", color: string | null) => {
    let next: PlotColorOverrides;
    if (label === "all") next = {};
    else {
      next = { ...cache.colors };
      const def = plotDefaultColor(label, cache.palette);
      if (color && color.toUpperCase() !== def?.toUpperCase()) next[label] = color.toUpperCase();
      else delete next[label];
    }
    cache = { ...cache, colors: next };
    notify();
    schedulePersist();
  }, []);

  /** Switch the built-in palette; per-label overrides stay on top of it. */
  const setPlotPalette = useCallback((next: PlotPalette) => {
    if (next === cache.palette) return;
    cache = { ...cache, palette: next };
    notify();
    schedulePersist();
  }, []);

  return { overrides, palette, plotColor, setPlotColor, setPlotPalette };
}
