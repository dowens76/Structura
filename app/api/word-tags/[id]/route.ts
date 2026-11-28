import { NextRequest, NextResponse } from "next/server";
import { updateWordTag, deleteWordTag, deleteWordTagRefsForWords, getWordRefsByLemmas, bulkInsertWordTagRefs } from "@/lib/db/queries";
import { getActiveWorkspaceId } from "@/lib/workspace";
import { filterRefsToView, type ViewLocus } from "@/lib/utils/viewLoci";
import { withContentGuard } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

// PATCH /api/word-tags/:id  body: { name, color, corpusGroupingId?, lemmas?, corpusBooks?, textSource?, currentChapter?, book? }
async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const numId = parseInt(id, 10);
  if (isNaN(numId)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  let body: {
    name?: string;
    color?: string;
    corpusGroupingId?: number | null;
    lemmas?: string[] | null;
    prevLemmas?: string[] | null;
    corpusBooks?: string[];
    textSource?: string;
    currentChapter?: number;
    viewLoci?: ViewLocus[];
    book?: string;
    corpusType?: string;
    corpusChapter?: number | null;
    corpusPassageId?: number | null;
  };
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { name, color, corpusGroupingId, lemmas, prevLemmas, corpusBooks, textSource, currentChapter, viewLoci, book, corpusType, corpusChapter, corpusPassageId } = body;
  if (!name || !color) return NextResponse.json({ error: "Missing name or color" }, { status: 400 });

  const tag = await updateWordTag(numId, name, color, corpusGroupingId, lemmas, {
    corpusType, corpusGroupingId, corpusChapter, corpusPassageId,
  });

  // Re-run lemma search when lemmas changed on a cluster/word tag
  const lemmasChanged = lemmas !== undefined && JSON.stringify(lemmas ?? []) !== JSON.stringify(prevLemmas ?? []);
  let chapterRefs: Array<{ wordId: string; book: string; chapter: number; textSource: string }> = [];

  let removedWordIds: string[] = [];

  if (lemmasChanged && lemmas?.length && corpusBooks?.length && textSource) {
    const workspaceId = await getActiveWorkspaceId();
    const allRefs = await getWordRefsByLemmas(lemmas, corpusBooks, textSource);
    // Refs carry no record of whether they came from the lemma search or were
    // tagged by hand (incl. every translation-word tag), so never wipe the tag.
    // Only drop words the *previous* lemmas matched that the new lemmas don't —
    // i.e. a lemma was removed. Adding a lemma never deletes anything.
    if (prevLemmas?.length) {
      const keep = new Set(allRefs.map((r) => r.wordId));
      const prevRefs = await getWordRefsByLemmas(prevLemmas, corpusBooks, textSource);
      removedWordIds = prevRefs.map((r) => r.wordId).filter((w) => !keep.has(w));
      await deleteWordTagRefsForWords(numId, removedWordIds);
    }
    await bulkInsertWordTagRefs(numId, allRefs, workspaceId);
    chapterRefs = filterRefsToView(allRefs, viewLoci, book, currentChapter);
  }

  return NextResponse.json({ tag, chapterRefs, removedWordIds });
}

// DELETE /api/word-tags/:id
async function handleDELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const numId = parseInt(id, 10);
  if (isNaN(numId)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  await deleteWordTag(numId);
  return NextResponse.json({ ok: true });
}

export const PATCH = withContentGuard(handlePATCH);
export const DELETE = withContentGuard(handleDELETE);
