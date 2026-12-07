/**
 * Fixed palette of 20 distinct colours for Theme and Desc annotations.
 * Arranged in 4 rows of 5 (warm → cool → dark).
 */
export const ANNOTATION_PALETTE = [
  "#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16",
  "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#3b82f6",
  "#6366f1", "#8b5cf6", "#a855f7", "#d946ef", "#ec4899",
  "#f43f5e", "#64748b", "#854d0e", "#166534", "#1e3a8a",
] as const;

// Plot element definitions — predefined labels, full names, and colors.
// `color` is the standard default and `cbColor` the colorblind-friendly one
// (Okabe-Ito based; tension runs through orange instead of red so it stays
// distinct from the stable greens and resolved blues under protanopia and
// deuteranopia). `offArc` marks labels outside the main storyline, which draw
// a dashed strip so they read apart from the arc without relying on color.
export const PLOT_ELEMENTS = [
  { label: "Background Information", fullName: "Background Information", color: "#A8977A", cbColor: "#BBB09A", offArc: true },
  { label: "Foreshadowing",          fullName: "Foreshadowing",          color: "#B07AA1", cbColor: "#E8B4D0", offArc: true },
  { label: "Flashback",              fullName: "Flashback",              color: "#6B7280", cbColor: "#8A8F98", offArc: true },
  { label: "Initial Situation",      fullName: "Initial Situation",      color: "#22C55E", cbColor: "#009E73", offArc: false },
  { label: "Inciting Incident",      fullName: "Inciting Incident",      color: "#F59E0B", cbColor: "#E69F00", offArc: false },
  { label: "Conflict",               fullName: "Conflict",               color: "#EF4444", cbColor: "#D55E00", offArc: false },
  { label: "Rising Tension",         fullName: "Rising Tension",         color: "#B91C1C", cbColor: "#8F3A00", offArc: false },
  { label: "Transforming Action",    fullName: "Transforming Action",    color: "#7C3AED", cbColor: "#A3418A", offArc: false },
  { label: "Climax/Resolution",      fullName: "Climax/Resolution",      color: "#3B82F6", cbColor: "#0072B2", offArc: false },
  { label: "Denouement",             fullName: "Denouement",             color: "#0D9488", cbColor: "#56B4E9", offArc: false },
  { label: "Final Situation",        fullName: "Final Situation",        color: "#15803D", cbColor: "#005C45", offArc: false },
  { label: "Epilogue",               fullName: "Epilogue",               color: "#78716C", cbColor: "#2E2A26", offArc: true },
] as const;

export type PlotPalette = "standard" | "colorblind";
export const PLOT_PALETTES: readonly PlotPalette[] = ["standard", "colorblind"];

/** Built-in default color for a plot label in the given palette (no user overrides). */
export function plotDefaultColor(label: string, palette: PlotPalette): string | undefined {
  const el = PLOT_ELEMENTS.find((p) => p.label === label);
  return el ? (palette === "colorblind" ? el.cbColor : el.color) : undefined;
}

export type PlotLabel = (typeof PLOT_ELEMENTS)[number]["label"];

/** Short plot labels saved by early versions, mapped to their current full label.
 *  Used only to localize them; English display keeps the stored abbreviation. */
export const LEGACY_PLOT_LABEL_ALIASES: Record<string, string> = {
  Info: "Background Information", BackInfo: "Background Information",
  Foreshadow: "Foreshadowing",
  IS: "Initial Situation", InitialSit: "Initial Situation",
  IncitingInc: "Inciting Incident",
  Con: "Conflict", Confict: "Conflict",
  RisingTen: "Rising Tension",
  TA: "Transforming Action", TransAct: "Transforming Action",
  Res: "Climax/Resolution", Resolution: "Climax/Resolution",
  Denoument: "Denouement",
  FS: "Final Situation", FinalSit: "Final Situation",
};

export const PLOT_LABEL_SET: Set<string> = new Set(PLOT_ELEMENTS.map((p) => p.label));

/** Return the PLOT_ELEMENTS entry for a given label, or undefined. */
export function getPlotElement(label: string) {
  return PLOT_ELEMENTS.find((p) => p.label === label);
}

/** True for plot labels outside the main storyline (background, flashback,
 *  foreshadowing, epilogue), including their legacy abbreviations. */
export function isOffArcPlotLabel(label: string): boolean {
  const full = LEGACY_PLOT_LABEL_ALIASES[label] ?? label;
  return getPlotElement(full)?.offArc ?? false;
}

/** Text color that stays readable on a solid badge of the given hex color:
 *  white on dark fills, near-black on light ones (whichever has the higher
 *  WCAG contrast). */
export function badgeTextColor(bgHex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(bgHex);
  if (!m) return "#FFFFFF";
  const ch = (i: number) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
  const DARK_L = 0.0116; // #1C1917 (stone-900)
  const onWhite = 1.05 / (L + 0.05);
  const onDark = (L + 0.05) / (DARK_L + 0.05);
  return onDark > onWhite ? "#1C1917" : "#FFFFFF";
}

export const LINK_TYPES = [
  { value: "quotation",          label: "Quotation",          color: "#d97706" },   // amber
  { value: "allusion",           label: "Allusion",           color: "#3b82f6" },   // blue
  { value: "echo",               label: "Echo",               color: "#6b7280" },   // gray
  { value: "typology",           label: "Typology",           color: "#8b5cf6" },   // violet
  { value: "midrashic_reuse",    label: "Midrashic Reuse",    color: "#dc2626" },   // red
  { value: "paraphrase",         label: "Paraphrase",         color: "#16a34a" },   // green
  { value: "shared_motif",       label: "Shared Motif",       color: "#0891b2" },   // cyan
  { value: "narrative_parallel", label: "Narrative Parallel", color: "#0d9488" },   // teal
  { value: "lexical_parallel",   label: "Lexical Parallel",   color: "#ca8a04" },   // yellow
  { value: "structural_parallel",label: "Structural Parallel",color: "#7c3aed" },   // purple
] as const;

export type LinkTypeValue = (typeof LINK_TYPES)[number]["value"];

export function getLinkTypeColor(linkType: string): string {
  return LINK_TYPES.find((t) => t.value === linkType)?.color ?? "#6b7280";
}
