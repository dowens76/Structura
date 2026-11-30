import { NextRequest, NextResponse } from "next/server";
import {
  deleteCharacter, updateCharacter,
  removeCharacterRefsForWords, getWordRefsByLemmas, bulkInsertCharacterRefs,
} from "@/lib/db/queries";
import { getActiveWorkspaceId } from "@/lib/workspace";
import { filterRefsToView, type ViewLocus } from "@/lib/utils/viewLoci";
import { withContentGuard } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

// PATCH /api/characters/:id  body: { name, color, lemmas?, prevLemmas?, corpusType?, corpusGroupingId?, corpusChapter?, corpusPassageId?, corpusBooks?, textSource?, currentChapter?, book? }
async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const numId = parseInt(id, 10);
  if (isNaN(numId)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }
  let body: {
    name?: string; color?: string;
    lemmas?: string[] | null; prevLemmas?: string[] | null;
    corpusType?: string; corpusGroupingId?: number | null; corpusChapter?: number | null; corpusPassageId?: number | null;
    corpusBooks?: string[]; textSource?: string; currentChapter?: number; viewLoci?: ViewLocus[]; book?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { name, color, lemmas, prevLemmas, corpusType, corpusGroupingId, corpusChapter, corpusPassageId, corpusBooks, textSource, currentChapter, viewLoci, book } = body;
  if (!name || !color) {
    return NextResponse.json({ error: "Missing name or color" }, { status: 400 });
  }
  const character = await updateCharacter(numId, name, color, lemmas, {
    corpusType, corpusGroupingId, corpusChapter, corpusPassageId,
  });

  // Re-run lemma search when lemmas changed
  const lemmasChanged = lemmas !== undefined && JSON.stringify(lemmas ?? []) !== JSON.stringify(prevLemmas ?? []);
  let chapterRefs: Array<{ wordId: string; book: string; chapter: number; textSource: string }> = [];
  let removedWordIds: string[] = [];

  if (lemmasChanged && lemmas?.length && corpusBooks?.length && textSource) {
    const workspaceId = await getActiveWorkspaceId();
    const allRefs = await getWordRefsByLemmas(lemmas, corpusBooks, textSource);
    // Refs don't record whether they came from the lemma search or were
    // assigned by hand, so never wipe the character. Only undo words the
    // *previous* lemmas matched that the new lemmas don't — i.e. a lemma was
    // removed. Adding a lemma never deletes anything.
    if (prevLemmas?.length) {
      const keep = new Set(allRefs.map((r) => r.wordId));
      const prevRefs = await getWordRefsByLemmas(prevLemmas, corpusBooks, textSource);
      removedWordIds = prevRefs.map((r) => r.wordId).filter((w) => !keep.has(w));
      await removeCharacterRefsForWords(numId, removedWordIds);
    }
    await bulkInsertCharacterRefs(numId, allRefs, workspaceId);
    chapterRefs = filterRefsToView(allRefs, viewLoci, book, currentChapter);
  }

  return NextResponse.json({ character, chapterRefs, removedWordIds });
}

// DELETE /api/characters/:id
async function handleDELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const numId = parseInt(id, 10);
  if (isNaN(numId)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }
  await deleteCharacter(numId);
  return NextResponse.json({ ok: true });
}

export const PATCH = withContentGuard(handlePATCH);
export const DELETE = withContentGuard(handleDELETE);
