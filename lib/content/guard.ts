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
