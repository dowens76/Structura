import { NextRequest, NextResponse } from "next/server";
import { getAppSetting, setAppSetting } from "@/lib/db/queries";
import { PLOT_LABEL_SET, PLOT_PALETTES, type PlotPalette } from "@/lib/utils/annotations";

export const dynamic = "force-dynamic";

// User overrides for plot clause-label colors, keyed by plot label
// ("Conflict" → "#AA0000"). Labels without an entry use the PLOT_ELEMENTS
// default. Stored in app_settings (not localStorage) so it survives the
// packaged app's unstable localStorage origin and is included in backups.
// The chosen built-in palette ("standard" | "colorblind") lives under its own
// key; overrides apply on top of whichever palette is active.
const KEY = "plotLabelColors";
const PALETTE_KEY = "plotLabelPalette";
const HEX = /^#[0-9a-fA-F]{6}$/;

function sanitize(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object") return out;
  for (const [label, color] of Object.entries(input as Record<string, unknown>)) {
    if (PLOT_LABEL_SET.has(label) && typeof color === "string" && HEX.test(color)) {
      out[label] = color.toUpperCase();
    }
  }
  return out;
}

function toPalette(v: unknown): PlotPalette | null {
  return PLOT_PALETTES.includes(v as PlotPalette) ? (v as PlotPalette) : null;
}

export async function GET() {
  const [raw, rawPalette] = await Promise.all([getAppSetting(KEY), getAppSetting(PALETTE_KEY)]);
  let colors: Record<string, string> = {};
  try { colors = sanitize(raw ? JSON.parse(raw) : {}); } catch { /* corrupt value → defaults */ }
  return NextResponse.json({ colors, palette: toPalette(rawPalette) ?? "standard" });
}

export async function PUT(request: NextRequest) {
  let body: { colors?: unknown; palette?: unknown };
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const colors = sanitize(body.colors);
  await setAppSetting(KEY, JSON.stringify(colors));
  const palette = toPalette(body.palette);
  if (palette) await setAppSetting(PALETTE_KEY, palette);
  return NextResponse.json({ colors, palette: palette ?? toPalette(await getAppSetting(PALETTE_KEY)) ?? "standard" });
}
