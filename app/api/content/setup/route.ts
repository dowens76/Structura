import { NextRequest, NextResponse } from "next/server";
import { markSetupDone } from "@/lib/content/store";
import { contentStoreErrorResponse, rejectCrossSite } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

/** POST /api/content/setup — the "Choose your texts" screen is finished. */
export async function POST(req: NextRequest) {
  const forbidden = rejectCrossSite(req);
  if (forbidden) return forbidden;
  try {
    markSetupDone();
  } catch (e) {
    return contentStoreErrorResponse(e);
  }
  return NextResponse.json({ setupDone: true });
}
