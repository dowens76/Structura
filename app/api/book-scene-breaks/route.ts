import { NextRequest, NextResponse } from "next/server";
import { getBookSceneBreaks } from "@/lib/db/queries";
import { getActiveWorkspaceId } from "@/lib/workspace";
import { withContentGuard } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/book-scene-breaks?book=2Sam&source=OSHB
 * Returns all section breaks for the given book + source combination.
 * Used by the Outline pane to load a continuation book's headings.
 */
async function handleGET(request: NextRequest) {
  const workspaceId = await getActiveWorkspaceId();
  const { searchParams } = new URL(request.url);
  const book   = searchParams.get("book");
  const source = searchParams.get("source");

  if (!book || !source) {
    return NextResponse.json({ error: "Missing params" }, { status: 400 });
  }

  const breaks = await getBookSceneBreaks(book, source, workspaceId);
  return NextResponse.json({ breaks });
}

export const GET = withContentGuard(handleGET);
