import { NextRequest, NextResponse } from "next/server";
import { getProgress, queueInstall } from "@/lib/content/store";
import { getRemoteManifest } from "@/lib/content/remote";
import { contentStoreErrorResponse, rejectCrossSite } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/content/install  { ids: string[] }
 * Queue downloads from the content release; poll /api/content/progress.
 * 503 { error: "offline" } when the manifest can't be fetched. A cached
 * manifest is not used for downloads, since its URLs need the network anyway.
 */
export async function POST(req: NextRequest) {
  const forbidden = rejectCrossSite(req);
  if (forbidden) return forbidden;
  let ids: unknown;
  try { ({ ids } = await req.json()); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === "string")) {
    return NextResponse.json({ error: "ids must be a non-empty array of pack ids" }, { status: 400 });
  }
  const { manifest, offline } = await getRemoteManifest();
  if (!manifest || offline) {
    return NextResponse.json({ error: "offline", message: "Couldn't reach the download server." }, { status: 503 });
  }
  try {
    queueInstall(ids as string[], manifest);
  } catch (e) {
    return contentStoreErrorResponse(e);
  }
  return NextResponse.json({ queued: ids, progress: getProgress() }, { status: 202 });
}
