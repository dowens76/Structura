// Locating and validating the remote content manifest.
//
// Content packs are published on GitHub releases tagged `content-vN`, separate
// from app releases, so a text can be updated without shipping a new app.
// The newest `content-vN` release's `content-manifest.json` describes the
// packs; each pack's `url` may be absolute or relative to the manifest.

import fs from "fs";
import type { ContentManifest } from "./store";
import { CONTENT_DIR, HAS_DEDICATED_CONTENT_DIR, MANIFEST_CACHE_PATH } from "./paths";

const REPO = "dowens76/Structura";
const RELEASES_API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=100`;
const MANIFEST_ASSET = "content-manifest.json";
/** Downloads must come from this repository's releases. */
const TRUSTED_DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;

/** For testing and mirrors: a manifest URL to use instead of GitHub. */
const MANIFEST_URL_OVERRIDE = process.env.STRUCTURA_CONTENT_MANIFEST_URL || null;

// GitHub's unauthenticated API limit is 60 requests/hour per IP; the release
// list changes rarely, so remember the manifest URL for a while.
const URL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const g = globalThis as typeof globalThis & {
  __structuraManifestUrl?: { url: string; at: number };
};

/** URL of the newest content-vN release's manifest, or null if none / offline. */
async function resolveManifestUrl(): Promise<string | null> {
  if (MANIFEST_URL_OVERRIDE) return MANIFEST_URL_OVERRIDE;
  const cached = g.__structuraManifestUrl;
  if (cached && Date.now() - cached.at < URL_CACHE_TTL_MS) return cached.url;
  try {
    const res = await fetch(RELEASES_API_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Structura-App" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const releases = (await res.json()) as Array<{
      tag_name?: string; draft?: boolean; prerelease?: boolean;
      assets?: Array<{ name: string; browser_download_url: string }>;
    }>;
    let best: { n: number; url: string } | null = null;
    for (const r of releases) {
      const m = /^content-v(\d+)$/.exec(r.tag_name ?? "");
      if (!m || r.draft || r.prerelease) continue;
      const asset = r.assets?.find((a) => a.name === MANIFEST_ASSET);
      const n = parseInt(m[1], 10);
      if (asset && (!best || n > best.n)) best = { n, url: asset.browser_download_url };
    }
    if (!best) return null;
    g.__structuraManifestUrl = { url: best.url, at: Date.now() };
    return best.url;
  } catch {
    return null;
  }
}

/**
 * Resolve relative pack URLs against the manifest's URL, and drop packs whose
 * download isn't from a trusted location (this repo's releases, or the
 * override's own origin when testing).
 */
function normalizeManifest(manifest: ContentManifest, manifestUrl: string | null): ContentManifest {
  const packs: ContentManifest["packs"] = {};
  for (const [id, entry] of Object.entries(manifest.packs ?? {})) {
    if (!entry || typeof entry.url !== "string" || typeof entry.sha256 !== "string") continue;
    let url: string;
    try {
      url = manifestUrl ? new URL(entry.url, manifestUrl).href : new URL(entry.url).href;
    } catch {
      continue;
    }
    const trusted = MANIFEST_URL_OVERRIDE
      ? new URL(url).origin === new URL(MANIFEST_URL_OVERRIDE).origin
      : url.startsWith(TRUSTED_DOWNLOAD_PREFIX);
    if (!trusted) {
      console.warn(`[content] ignoring ${id}: untrusted download URL ${url}`);
      continue;
    }
    packs[id] = { ...entry, url };
  }
  return { release: manifest.release, packs };
}

function readCachedManifest(): ContentManifest | null {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_CACHE_PATH, "utf8")) as ContentManifest;
  } catch {
    return null;
  }
}

function writeCachedManifest(manifest: ContentManifest): void {
  // Never write into the bundled databases folder or dev data/.
  if (!HAS_DEDICATED_CONTENT_DIR) return;
  try {
    fs.mkdirSync(CONTENT_DIR, { recursive: true });
    fs.writeFileSync(MANIFEST_CACHE_PATH, JSON.stringify(manifest));
  } catch { /* caching is optional */ }
}

/**
 * The current remote manifest, with absolute, trusted pack URLs. When GitHub
 * can't be reached, falls back to the copy saved by the last successful fetch
 * (so Manage Content still works offline); `manifest` is null if there's neither.
 */
export async function getRemoteManifest(): Promise<{ manifest: ContentManifest | null; offline: boolean }> {
  const url = await resolveManifestUrl();
  if (url) {
    try {
      const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as ContentManifest;
      if (!raw || typeof raw.packs !== "object") throw new Error("malformed manifest");
      const manifest = normalizeManifest(raw, url);
      writeCachedManifest(manifest);
      return { manifest, offline: false };
    } catch (e) {
      console.warn("[content] manifest fetch failed:", e);
    }
  }
  return { manifest: readCachedManifest(), offline: true };
}
