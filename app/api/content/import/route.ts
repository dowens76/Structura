import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { installFromArchive } from "@/lib/content/archive";
import { CONTENT_DIR, HAS_DEDICATED_CONTENT_DIR } from "@/lib/content/paths";
import { getProgress } from "@/lib/content/store";
import { contentStoreErrorResponse, rejectCrossSite } from "@/lib/content/guard";

export const dynamic = "force-dynamic";

function parseIds(raw: unknown): string[] | undefined | null {
  if (raw == null || raw === "") return undefined;
  const v = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
  return Array.isArray(v) && v.every((i) => typeof i === "string") ? v : null;
}

/**
 * POST /api/content/import — install packs from an offline Structura-Content
 * archive. Two forms:
 * - JSON `{ path, ids? }`: an absolute path to the .zip or extracted folder,
 *   as chosen in the desktop app's file dialog.
 * - multipart `archive` (file) + optional `ids` (JSON array): an uploaded
 *   .zip, for the browser / dev build.
 * Queues installs and returns 202; poll /api/content/progress.
 */
export async function POST(req: NextRequest) {
  const forbidden = rejectCrossSite(req);
  if (forbidden) return forbidden;
  if (!HAS_DEDICATED_CONTENT_DIR) {
    return contentStoreErrorResponse(Object.assign(new Error("Content can't be changed in this build."), { code: "not_writable" }));
  }

  const contentType = req.headers.get("content-type") ?? "";
  try {
    if (contentType.startsWith("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("archive");
      const ids = parseIds(form.get("ids"));
      if (!(file instanceof File)) return NextResponse.json({ error: "archive file missing" }, { status: 400 });
      if (ids === null) return NextResponse.json({ error: "ids must be a JSON array of pack ids" }, { status: 400 });
      // The zip is read into memory when opened, so the temp copy can go
      // as soon as installFromArchive has opened it.
      fs.mkdirSync(CONTENT_DIR, { recursive: true });
      const tmp = path.join(CONTENT_DIR, `.import-${Date.now()}.zip`);
      try {
        await pipeline(Readable.fromWeb(file.stream() as import("stream/web").ReadableStream<Uint8Array>), fs.createWriteStream(tmp));
        const result = await installFromArchive(tmp, ids);
        return NextResponse.json({ ...result, progress: getProgress() }, { status: 202 });
      } finally {
        fs.rm(tmp, { force: true }, () => {});
      }
    }

    let body: { path?: unknown; ids?: unknown };
    try { body = await req.json(); } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const ids = parseIds(body.ids);
    if (typeof body.path !== "string" || !path.isAbsolute(body.path)) {
      return NextResponse.json({ error: "path must be an absolute path" }, { status: 400 });
    }
    if (ids === null) return NextResponse.json({ error: "ids must be an array of pack ids" }, { status: 400 });
    const result = await installFromArchive(body.path, ids);
    return NextResponse.json({ ...result, progress: getProgress() }, { status: 202 });
  } catch (e) {
    return contentStoreErrorResponse(e);
  }
}
