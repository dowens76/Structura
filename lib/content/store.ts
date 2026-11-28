// Machine-local content store: which packs are installed, which the user
// removed, and the install/remove pipeline.
//
// state.json is deliberately kept out of user.db so that restoring a backup
// on another machine never installs or removes files there.

import fs from "fs";
import crypto from "crypto";
import zlib from "zlib";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { PACKS, getPack } from "./catalog";
import {
  CONTENT_DIR,
  HAS_DEDICATED_CONTENT_DIR,
  STATE_PATH,
  packPath,
} from "./paths";
import { onContentChanged } from "@/lib/db";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface InstalledInfo {
  /** Manifest version, or "local" for a file found on disk without a record. */
  version: string;
  sha256: string | null;
  bytes: number;
}

export interface ContentState {
  installed: Record<string, InstalledInfo>;
  /** Packs the user removed. Never re-installed automatically. */
  removed: string[];
  setupDone: boolean;
}

/** One entry of content-manifest.json on the content-vN release. */
export interface ManifestPack {
  version: string;
  url: string;
  /** Size of the uncompressed .db. */
  bytes: number;
  /** Size of the .db.gz download. */
  gzBytes: number;
  /** sha256 (hex) of the uncompressed .db. */
  sha256: string;
}

export interface ContentManifest {
  /** e.g. "content-v1" */
  release: string;
  packs: Record<string, ManifestPack>;
}

export type InstallStatus = "queued" | "downloading" | "verifying" | "done" | "error";

export interface InstallProgress {
  status: InstallStatus;
  receivedBytes: number;
  totalBytes: number;
  error?: string;
}

export class ContentStoreError extends Error {
  constructor(message: string, readonly code: "not_writable" | "unknown_pack" | "checksum" | "size" | "download" | "manifest" | "busy" | "archive") {
    super(message);
    this.name = "ContentStoreError";
  }
}

// ── State ─────────────────────────────────────────────────────────────────────

function emptyState(): ContentState {
  return { installed: {}, removed: [], setupDone: false };
}

function readStateFile(): ContentState {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) as Partial<ContentState>;
    return {
      installed: raw.installed ?? {},
      removed: Array.isArray(raw.removed) ? raw.removed : [],
      setupDone: !!raw.setupDone,
    };
  } catch {
    return emptyState();
  }
}

function writeStateFile(state: ContentState): void {
  fs.mkdirSync(CONTENT_DIR, { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_PATH);
}

/**
 * Current state, reconciled with what's actually on disk: the file is the
 * source of truth for "installed". A file with no record (dev data/, the
 * bundled databases, or a copy placed by hand) shows as version "local"; a
 * record whose file has gone is dropped.
 *
 * Without a dedicated content folder (dev, or the packaged app before the
 * switch) there is nothing to set up, so setupDone is reported as true.
 */
export function listState(): ContentState {
  const state = readStateFile();
  const installed: Record<string, InstalledInfo> = {};
  for (const pack of PACKS) {
    const file = packPath(pack.id);
    let bytes: number;
    try { bytes = fs.statSync(file).size; } catch { continue; }
    installed[pack.id] = state.installed[pack.id] ?? { version: "local", sha256: null, bytes };
  }
  return {
    installed,
    removed: state.removed.filter((id) => !installed[id]),
    setupDone: HAS_DEDICATED_CONTENT_DIR ? state.setupDone : true,
  };
}

export function isInstalled(id: string): boolean {
  const pack = getPack(id);
  return !!pack && fs.existsSync(packPath(id));
}

/** Bytes used by installed packs, in total and per pack. */
export function diskUsage(): { total: number; perPack: Record<string, number> } {
  const perPack: Record<string, number> = {};
  let total = 0;
  for (const [id, info] of Object.entries(listState().installed)) {
    perPack[id] = info.bytes;
    total += info.bytes;
  }
  return { total, perPack };
}

export function markSetupDone(): void {
  assertWritable();
  writeStateFile({ ...readStateFile(), setupDone: true });
}

function assertWritable(): void {
  if (!HAS_DEDICATED_CONTENT_DIR) {
    throw new ContentStoreError(
      "Content can only be changed when STRUCTURA_CONTENT_DIR is set (the bundled and dev databases are left alone).",
      "not_writable",
    );
  }
}

function requirePack(id: string) {
  const pack = getPack(id);
  if (!pack) throw new ContentStoreError(`Unknown content pack: ${id}`, "unknown_pack");
  return pack;
}

// ── Progress (shared across module instances, like the DB cache) ─────────────

const g = globalThis as typeof globalThis & {
  __structuraContentProgress?: Map<string, InstallProgress>;
  __structuraContentQueue?: Promise<void>;
};
const progress = g.__structuraContentProgress ?? (g.__structuraContentProgress = new Map());

export function getProgress(): Record<string, InstallProgress> {
  return Object.fromEntries(progress);
}

// ── Install ───────────────────────────────────────────────────────────────────

function removeSidecars(file: string): void {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try { fs.unlinkSync(file + suffix); } catch { /* absent */ }
  }
}

/**
 * Write a pack from a stream to its final location:
 * gunzip (if needed) → hash + count → `<file>.part` → verify → atomic rename.
 * The existing file, if any, is left untouched unless every check passes.
 */
async function installFromStream(
  id: string,
  source: Readable,
  expected: { sha256: string; bytes: number; version: string },
  gzipped: boolean,
): Promise<void> {
  const final = packPath(id);
  const part = `${final}.part`;
  fs.mkdirSync(CONTENT_DIR, { recursive: true });

  const hash = crypto.createHash("sha256");
  let written = 0;
  const hasher = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      written += chunk.length;
      cb(null, chunk);
    },
  });

  try {
    if (gzipped) await pipeline(source, zlib.createGunzip(), hasher, fs.createWriteStream(part));
    else         await pipeline(source, hasher, fs.createWriteStream(part));

    const p = progress.get(id);
    if (p) p.status = "verifying";

    if (written !== expected.bytes) {
      throw new ContentStoreError(`${id}: expected ${expected.bytes} bytes, got ${written}`, "size");
    }
    const digest = hash.digest("hex");
    if (digest !== expected.sha256.toLowerCase()) {
      throw new ContentStoreError(`${id}: checksum mismatch`, "checksum");
    }

    // Release any open handle first: Windows can't replace an open file.
    onContentChanged(id, "before-replace");
    removeSidecars(final);
    fs.renameSync(part, final);
  } catch (e) {
    try { fs.unlinkSync(part); } catch { /* absent */ }
    throw e;
  }

  const state = readStateFile();
  state.installed[id] = { version: expected.version, sha256: expected.sha256.toLowerCase(), bytes: written };
  state.removed = state.removed.filter((r) => r !== id);
  writeStateFile(state);

  onContentChanged(id, "installed");
}

/** A pass-through stream that adds the bytes flowing through it to `p.receivedBytes`. */
function progressCounter(p: InstallProgress): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      p.receivedBytes += chunk.length;
      cb(null, chunk);
    },
  });
}

function isBusy(id: string): boolean {
  const s = progress.get(id)?.status;
  return s === "queued" || s === "downloading" || s === "verifying";
}

/**
 * Add an install to the shared queue (one install at a time, in order).
 * `open` supplies the pack's bytes; they're counted for progress, then
 * verified and installed by installFromStream. Returns immediately.
 */
function enqueueInstall(
  id: string,
  entry: ManifestPack,
  open: () => Promise<{ stream: Readable; gzipped: boolean }>,
): void {
  if (isBusy(id)) return;
  progress.set(id, { status: "queued", receivedBytes: 0, totalBytes: entry.gzBytes });
  g.__structuraContentQueue = (g.__structuraContentQueue ?? Promise.resolve()).then(async () => {
    const p = progress.get(id)!;
    try {
      const { stream, gzipped } = await open();
      p.status = "downloading";
      await installFromStream(id, stream.pipe(progressCounter(p)), entry, gzipped);
      p.status = "done";
    } catch (e) {
      p.status = "error";
      p.error = e instanceof Error ? e.message : String(e);
      console.error(`[content] install ${id} failed:`, e);
    }
  });
}

/** Resolves when every queued install has finished (for tests and scripts). */
export function whenIdle(): Promise<void> {
  return g.__structuraContentQueue ?? Promise.resolve();
}

/**
 * Queue downloads for the given packs. Returns immediately; poll
 * getProgress() for status.
 */
export function queueInstall(ids: string[], manifest: ContentManifest): void {
  assertWritable();
  for (const id of ids) {
    requirePack(id);
    if (!manifest.packs[id]) throw new ContentStoreError(`${id} is not in the content manifest`, "manifest");
  }
  for (const id of ids) {
    const entry = manifest.packs[id];
    enqueueInstall(id, entry, async () => {
      const res = await fetch(entry.url, { redirect: "follow" });
      if (!res.ok || !res.body) {
        throw new ContentStoreError(`${id}: download failed (HTTP ${res.status})`, "download");
      }
      return {
        stream: Readable.fromWeb(res.body as import("stream/web").ReadableStream<Uint8Array>),
        gzipped: new URL(entry.url).pathname.endsWith(".gz"),
      };
    });
  }
}

/**
 * Queue installs from local sources (an offline Structura-Content archive).
 * `open` returns the pack's bytes, gzipped or not. Returns immediately.
 */
export function queueLocalInstall(
  packs: Array<{ id: string; entry: ManifestPack; open: () => Promise<{ stream: Readable; gzipped: boolean }> }>,
): void {
  assertWritable();
  packs.forEach((p) => requirePack(p.id));
  for (const p of packs) enqueueInstall(p.id, p.entry, p.open);
}

/**
 * Install a pack from a local file right away (not queued).
 * `.gz` files are gunzipped; anything else is taken as the raw .db.
 */
export async function installFromFile(id: string, filePath: string, entry: ManifestPack): Promise<void> {
  assertWritable();
  requirePack(id);
  await installFromStream(id, fs.createReadStream(filePath), entry, filePath.endsWith(".gz"));
}

// ── Remove ────────────────────────────────────────────────────────────────────

export function removePacks(ids: string[]): void {
  assertWritable();
  ids.forEach(requirePack);
  const busy = ids.filter(isBusy);
  if (busy.length) throw new ContentStoreError(`Can't remove while installing: ${busy.join(", ")}`, "busy");
  const state = readStateFile();
  for (const id of ids) {
    const file = packPath(id);
    onContentChanged(id, "before-replace");
    try { fs.unlinkSync(file); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    removeSidecars(file);
    delete state.installed[id];
    if (!state.removed.includes(id)) state.removed.push(id);
    progress.delete(id);
    onContentChanged(id, "removed");
  }
  writeStateFile(state);
}

// ── Updates ───────────────────────────────────────────────────────────────────

/**
 * Packs with a newer manifest version than the one installed. Removed and
 * never-installed packs are never offered — only updates to what's there.
 */
export function availableUpdates(manifest: ContentManifest | null): string[] {
  if (!manifest) return [];
  const { installed } = listState();
  return Object.entries(installed)
    .filter(([id, info]) => {
      const entry = manifest.packs[id];
      return entry && info.version !== "local" && entry.version !== info.version;
    })
    .map(([id]) => id);
}
