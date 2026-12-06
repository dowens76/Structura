import { NextRequest, NextResponse } from "next/server";
import { withContentGuard } from "@/lib/content/guard";
import { getRelatedLemmas } from "@/lib/lexicon/related";

export const dynamic = "force-dynamic";

// GET /api/lexicon/related?ids=H7965,H3467
// Lemmas sharing a root with the given lemma-tag ids (Hebrew Strong's numbers
// or Greek lemmas), for suggesting additions to a lemma word tag.
async function handleGET(request: NextRequest) {
  const ids = (request.nextUrl.searchParams.get("ids") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
  if (ids.length === 0) return NextResponse.json({ related: [] });
  const related = await getRelatedLemmas(ids);
  return NextResponse.json({ related });
}

export const GET = withContentGuard(handleGET);
