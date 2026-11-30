import { getBooks, getBooksWithWords, getWorkspaceById, getUltBooks, getVcbBooks } from "@/lib/db/queries";
import type { Book } from "@/lib/db/schema";
import type { Testament } from "@/lib/morphology/types";
import { LXX_BOOK_DISPLAY_ORDER, OSIS_BOOKS_OT, OSIS_BOOKS_NT } from "@/lib/utils/osis";
import { getActiveWorkspaceId } from "@/lib/workspace";
import HomeContent from "@/components/home/HomeContent";
import { isPackAvailable } from "@/lib/content/availability";
import { listState } from "@/lib/content/store";
import { HAS_DEDICATED_CONTENT_DIR } from "@/lib/content/paths";
import { redirect } from "next/navigation";

// Must run per request: the setup redirect depends on this machine's content
// folder, which doesn't exist at build time.
export const dynamic = "force-dynamic";

export default async function Home() {
  // First launch without bundled texts (or the first after upgrading from a
  // build that bundled them): let the user choose what to download.
  if (!listState().setupDone) redirect("/content/setup");

  let otBooks: Book[] = [];
  let ntBooks: Book[] = [];
  let lxxBooks: Book[] = [];
  let ultBooks: string[] = [];
  let vcbBooks: string[] = [];
  let translationOnly = false;
  let translationInstalled = false;

  try {
    const workspaceId = await getActiveWorkspaceId();
    const workspace = await getWorkspaceById(workspaceId);
    translationOnly = workspace?.translationOnly ?? false;

    // Only list a text's books when its pack is installed (Manage Content).
    [otBooks, ntBooks, lxxBooks] = await Promise.all([
      isPackAvailable("OSHB")   ? getBooks("OT" as Testament) : [],
      isPackAvailable("SBLGNT") ? getBooks("NT" as Testament) : [],
      isPackAvailable("LXX")    ? getBooksWithWords("STEPBIBLE_LXX") : [],
    ]);
    const lxxOrder = new Map(LXX_BOOK_DISPLAY_ORDER.map((c, i) => [c, i]));
    lxxBooks.sort((a, b) => {
      const ai = lxxOrder.get(a.osisCode) ?? 999;
      const bi = lxxOrder.get(b.osisCode) ?? 999;
      return ai - bi;
    });

    // Always fetch so footer can show license lines when installed.
    ultBooks = getUltBooks();
    vcbBooks = getVcbBooks();
    translationInstalled = ultBooks.length + vcbBooks.length > 0;
    // Translations are read through the Hebrew OT / Greek NT chapter pages,
    // so list only the books whose source text is installed: a user with only
    // the Hebrew OT sees ULT's Genesis–Malachi.
    const readable = new Set([
      ...(otBooks.length ? OSIS_BOOKS_OT : []),
      ...(ntBooks.length ? OSIS_BOOKS_NT : []),
    ]);
    ultBooks = ultBooks.filter((b) => readable.has(b));
    vcbBooks = vcbBooks.filter((b) => readable.has(b));
  } catch {
    // DB not initialized yet
  }

  return (
    <HomeContent
      otBooks={otBooks}
      ntBooks={ntBooks}
      lxxBooks={lxxBooks}
      translationOnly={translationOnly}
      ultBooks={ultBooks}
      vcbBooks={vcbBooks}
      canInstallTexts={HAS_DEDICATED_CONTENT_DIR}
      translationNeedsSource={translationInstalled && otBooks.length + ntBooks.length === 0}
    />
  );
}
