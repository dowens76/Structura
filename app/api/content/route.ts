import { NextRequest, NextResponse } from "next/server";
import { PACKS } from "@/lib/content/catalog";
import { HAS_DEDICATED_CONTENT_DIR } from "@/lib/content/paths";
import { availableUpdates, diskUsage, getProgress, listState, removePacks } from "@/lib/content/store";
import { getRemoteManifest } from "@/lib/content/remote";
import { annotationCountsByPack, translationOnlyWorkspaces, TRANSLATION_ONLY_REQUIRED_PACKS } from "@/lib/content/usage";
import { contentStoreErrorResponse, rejectCrossSite } from "@/lib/content/guard";
import type { ContentOverview, PackStatus } from "@/lib/content/api-types";

export const dynamic = "force-dynamic";

/**
 * GET /api/content — everything Manage Content and the setup screen need:
 * each pack's local status and remote version, annotation counts and
 * translation-only workspaces (for the removal warning), disk use, and any
 * installs in progress. Works offline from the cached manifest.
 */
export async function GET() {
  const state = listState();
  const { manifest, offline } = await getRemoteManifest();
  const updates = new Set(availableUpdates(manifest));
  const counts = annotationCountsByPack();
  const tlWorkspaces = translationOnlyWorkspaces();

  const packs = PACKS.map((p) => {
    const installed = state.installed[p.id] ?? null;
    const remote = manifest?.packs[p.id] ?? null;
    const status: PackStatus =
      installed ? (updates.has(p.id) ? "update_available" : "installed") :
      state.removed.includes(p.id) ? "removed" :
      "not_installed";
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      language: p.language,
      core: !!p.core,
      status,
      installed: installed && { version: installed.version, bytes: installed.bytes },
      remote: remote && { version: remote.version, bytes: remote.bytes, gzBytes: remote.gzBytes },
      annotationCount: counts[p.id] ?? 0,
      requiredByTranslationOnly:
        (TRANSLATION_ONLY_REQUIRED_PACKS as readonly string[]).includes(p.id) ? tlWorkspaces : [],
    };
  });

  const body: ContentOverview = {
    writable: HAS_DEDICATED_CONTENT_DIR,
    setupDone: state.setupDone,
    offline,
    release: manifest?.release ?? null,
    diskBytes: diskUsage().total,
    packs,
    progress: getProgress(),
  };
  return NextResponse.json(body);
}

/** DELETE /api/content  { ids: string[] } — remove packs from this computer. */
export async function DELETE(req: NextRequest) {
  const forbidden = rejectCrossSite(req);
  if (forbidden) return forbidden;
  let ids: unknown;
  try { ({ ids } = await req.json()); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === "string")) {
    return NextResponse.json({ error: "ids must be a non-empty array of pack ids" }, { status: 400 });
  }
  try {
    removePacks(ids as string[]);
  } catch (e) {
    return contentStoreErrorResponse(e);
  }
  return NextResponse.json({ removed: ids, diskBytes: diskUsage().total });
}
