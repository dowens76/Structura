import { NextResponse } from "next/server";
import { getProgress } from "@/lib/content/store";

export const dynamic = "force-dynamic";

// GET /api/content/progress → { progress: { [id]: { status, receivedBytes, totalBytes, error? } } }
export async function GET() {
  return NextResponse.json({ progress: getProgress() });
}
