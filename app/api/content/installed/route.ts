import { NextResponse } from "next/server";
import { PACKS } from "@/lib/content/catalog";
import { isPackAvailable } from "@/lib/content/availability";

export const dynamic = "force-dynamic";

// GET /api/content/installed → { installed: ["OSHB", "SBLGNT", "BDB", ...] }
// Pack ids whose data can be read; pickers use it to hide removed texts.
export async function GET() {
  return NextResponse.json({ installed: PACKS.filter((p) => isPackAvailable(p.id)).map((p) => p.id) });
}
