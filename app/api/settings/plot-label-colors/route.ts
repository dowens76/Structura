import { NextRequest, NextResponse } from "next/server";
import { getAppSetting, setAppSetting } from "@/lib/db/queries";
import { PLOT_LABEL_SET } from "@/lib/utils/annotations";

export const dynamic = "force-dynamic";

// User overrides for plot clause-label colors, keyed by plot label
// ("Conflict" → "#AA0000"). Labels without an entry use the PLOT_ELEMENTS
// default. Stored in app_settings (not localStorage) so it survives the
// packaged app's unstable localStorage origin and is included in backups.
const KEY = "plotLabelColors";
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

export async function GET() {
  const raw = await getAppSetting(KEY);
  let colors: Record<string, string> = {};
  try { colors = sanitize(raw ? JSON.parse(raw) : {}); } catch { /* corrupt value → defaults */ }
  return NextResponse.json({ colors });
}

export async function PUT(request: NextRequest) {
  let body: { colors?: unknown };
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const colors = sanitize(body.colors);
  await setAppSetting(KEY, JSON.stringify(colors));
  return NextResponse.json({ colors });
}
