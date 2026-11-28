import { NextResponse } from "next/server";
import { isContentNotInstalledError } from "./errors";

/**
 * The response for a request that needed a content pack that isn't
 * installed, or null if `e` is some other error.
 */
export function contentErrorResponse(e: unknown): NextResponse | null {
  if (!isContentNotInstalledError(e)) return null;
  return NextResponse.json({ error: "content_not_installed", id: e.packId }, { status: 409 });
}

/**
 * Wrap a route handler so a missing content pack becomes
 * `409 { error: "content_not_installed", id }` instead of a bare 500.
 * Other errors are rethrown unchanged.
 */
export function withContentGuard<A extends unknown[], R extends Response>(
  handler: (...args: A) => R | Promise<R>,
): (...args: A) => Promise<R | NextResponse> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (e) {
      const res = contentErrorResponse(e);
      if (res) return res;
      throw e;
    }
  };
}

/**
 * Refuse requests made from another website. The app's API is served on
 * localhost, so without this any page open in a browser could install or
 * remove texts. Same-origin requests (the app itself, including the Tauri
 * webview) and non-browser clients pass.
 */
export function rejectCrossSite(req: Request): NextResponse | null {
  const site = req.headers.get("sec-fetch-site");
  const forbidden = NextResponse.json({ error: "cross_site_request" }, { status: 403 });
  if (site && site !== "same-origin" && site !== "none") return forbidden;
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost: string | null = null;
    try { originHost = new URL(origin).host; } catch { /* "null" or malformed */ }
    if (originHost !== req.headers.get("host")) return forbidden;
  }
  return null;
}

/** JSON error response for a content-store failure. */
export function contentStoreErrorResponse(e: unknown): NextResponse {
  const code = (e as { code?: string } | null)?.code;
  const message = e instanceof Error ? e.message : String(e);
  const status =
    code === "not_writable" || code === "busy" ? 409 :
    code === "unknown_pack" || code === "manifest" || code === "archive" ? 400 :
    500;
  if (status === 500) console.error("[content]", e);
  return NextResponse.json({ error: code ?? "content_error", message }, { status });
}
