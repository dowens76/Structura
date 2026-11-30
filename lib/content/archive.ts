// Offline install from a Structura-Content archive: either the
// Structura-Content-vN.zip from the content release, or a folder it was
// extracted to. Both contain content-manifest.json plus one <file>.db.gz per
// pack; every pack is checked against the archive manifest's sha256.

import fs from "fs";
import path from "path";
import { Readable } from "stream";
import JSZip from "jszip";
import { getPack } from "./catalog";
import { ContentStoreError, listState, queueLocalInstall, type ContentManifest, type ManifestPack } from "./store";

const MANIFEST_NAME = "content-manifest.json";

export interface ArchiveContents {
  release: string;
  /** Pack ids queued for install. */
  ids: string[];
  /** Requested ids that the archive doesn't contain. */
  missing: string[];
}

type Opener = () => Promise<{ stream: Readable; gzipped: boolean }>;

interface OpenedArchive {
  manifest: ContentManifest;
  open(id: string, entry: ManifestPack): Opener | null;
}

function parseManifest(text: string): ContentManifest {
  let m: ContentManifest;
  try { m = JSON.parse(text) as ContentManifest; } catch {
    throw new ContentStoreError("The archive's content-manifest.json is not valid JSON.", "archive");
  }
  if (!m || typeof m.packs !== "object") throw new ContentStoreError("The archive's content-manifest.json has no packs.", "archive");
  return m;
}

/** The pack's file name inside the archive: the last path segment of its url. */
function memberName(entry: ManifestPack): string {
  return path.posix.basename(entry.url.split(/[?#]/)[0]);
}

async function openFolder(dir: string): Promise<OpenedArchive> {
  const manifestPath = path.join(dir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) throw new ContentStoreError(`No ${MANIFEST_NAME} in ${dir}`, "archive");
  const manifest = parseManifest(fs.readFileSync(manifestPath, "utf8"));
  return {
    manifest,
    open(_id, entry) {
      const file = path.join(dir, memberName(entry));
      if (!fs.existsSync(file)) return null;
      return async () => ({ stream: fs.createReadStream(file), gzipped: file.endsWith(".gz") });
    },
  };
}

async function openZip(zipPath: string): Promise<OpenedArchive> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await fs.promises.readFile(zipPath));
  } catch {
    throw new ContentStoreError("The file isn't a readable .zip archive.", "archive");
  }
  // Allow the archive to wrap everything in one top-level folder.
  const manifestFile = Object.values(zip.files).find((f) => !f.dir && path.posix.basename(f.name) === MANIFEST_NAME);
  if (!manifestFile) throw new ContentStoreError(`No ${MANIFEST_NAME} in the archive`, "archive");
  const base = path.posix.dirname(manifestFile.name);
  const manifest = parseManifest(await manifestFile.async("string"));
  return {
    manifest,
    open(_id, entry) {
      const name = memberName(entry);
      const member = zip.file(base === "." ? name : `${base}/${name}`);
      if (!member) return null;
      return async () => ({ stream: member.nodeStream("nodebuffer") as unknown as Readable, gzipped: name.endsWith(".gz") });
    },
  };
}

async function openArchive(archivePath: string): Promise<OpenedArchive> {
  let stat: fs.Stats;
  try { stat = fs.statSync(archivePath); } catch {
    throw new ContentStoreError(`Not found: ${archivePath}`, "archive");
  }
  return stat.isDirectory() ? openFolder(archivePath) : openZip(archivePath);
}

/**
 * Queue installs for the packs in an archive and return what was queued;
 * poll getProgress() for status.
 *
 * With `ids`, installs those of them the archive contains (the rest are
 * reported as `missing`). Without, installs everything in it except packs the
 * user removed and packs already installed with the same checksum.
 */
export async function installFromArchive(archivePath: string, ids?: string[]): Promise<ArchiveContents> {
  const archive = await openArchive(archivePath);
  const state = listState();
  const queued: Parameters<typeof queueLocalInstall>[0] = [];
  const missing = ids ? ids.filter((id) => !archive.manifest.packs[id]) : [];

  for (const [id, entry] of Object.entries(archive.manifest.packs)) {
    if (!getPack(id)) continue;
    if (!entry || typeof entry.sha256 !== "string" || typeof entry.bytes !== "number") continue;
    if (ids) {
      if (!ids.includes(id)) continue;
    } else if (state.removed.includes(id) || state.installed[id]?.sha256 === entry.sha256.toLowerCase()) {
      continue;
    }
    const open = archive.open(id, entry);
    if (!open) {
      if (ids) missing.push(id);
      continue;
    }
    queued.push({ id, entry, open });
  }
  if (queued.length === 0) {
    throw new ContentStoreError(
      missing.length ? `Not in this archive: ${missing.join(", ")}` : "Nothing in this archive needs installing.",
      "archive",
    );
  }
  queueLocalInstall(queued);
  return { release: archive.manifest.release, ids: queued.map((q) => q.id), missing };
}
