/**
 * Thrown when code needs a content pack that isn't installed. Pages catch it
 * to show an "Install" card; API routes turn it into
 * `409 { error: "content_not_installed", id }`.
 */
export class ContentNotInstalledError extends Error {
  constructor(readonly packId: string) {
    super(`Content pack not installed: ${packId}`);
    this.name = "ContentNotInstalledError";
  }
}

export function isContentNotInstalledError(e: unknown): e is ContentNotInstalledError {
  return e instanceof ContentNotInstalledError
    // instanceof can fail across duplicated module instances in Next.js dev.
    || (e instanceof Error && e.name === "ContentNotInstalledError" && "packId" in e);
}
