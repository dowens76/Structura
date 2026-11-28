"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ContentOverview, InstallProgressInfo } from "@/lib/content/api-types";

/** "18.9 MB" — decimal units, like the OS file browsers on macOS. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const isActive = (p: InstallProgressInfo) =>
  p.status === "queued" || p.status === "downloading" || p.status === "verifying";

async function readError(res: Response): Promise<string> {
  try {
    const body = await res.json() as { message?: string; error?: string };
    return body.message ?? body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * Client state for Manage Content and the setup screen: the overview from
 * GET /api/content, plus install / remove / import actions. While installs
 * run it polls /api/content/progress, and reloads the overview once they end.
 */
export function useContent() {
  const [overview, setOverview] = useState<ContentOverview | null>(null);
  const [progress, setProgress] = useState<Record<string, InstallProgressInfo>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/content", { cache: "no-store" });
      if (!res.ok) throw new Error(await readError(res));
      const data = await res.json() as ContentOverview;
      setOverview(data);
      setProgress(data.progress);
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const stopPolling = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
  };

  const startPolling = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(async () => {
      try {
        const { progress: p } = await fetch("/api/content/progress", { cache: "no-store" })
          .then((r) => r.json()) as { progress: Record<string, InstallProgressInfo> };
        setProgress(p);
        if (!Object.values(p).some(isActive)) {
          stopPolling();
          await reload();
        }
      } catch { /* transient: keep polling */ }
    }, 500);
  }, [reload]);

  useEffect(() => {
    reload().then((data) => {
      if (data && Object.values(data.progress).some(isActive)) startPolling();
    });
    return stopPolling;
  }, [reload, startPolling]);

  const install = useCallback(async (ids: string[]) => {
    setError(null);
    const res = await fetch("/api/content/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      const msg = await readError(res);
      if (res.status === 503) await reload(); // shows the offline notice
      setError(msg);
      return false;
    }
    const { progress: p } = await res.json() as { progress: Record<string, InstallProgressInfo> };
    setProgress(p);
    startPolling();
    return true;
  }, [reload, startPolling]);

  const remove = useCallback(async (ids: string[]) => {
    setError(null);
    const res = await fetch("/api/content", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) setError(await readError(res));
    await reload();
    return res.ok;
  }, [reload]);

  const importFile = useCallback(async (file: File, ids?: string[]) => {
    setError(null);
    const form = new FormData();
    form.append("archive", file);
    if (ids) form.append("ids", JSON.stringify(ids));
    const res = await fetch("/api/content/import", { method: "POST", body: form });
    if (!res.ok) {
      setError(await readError(res));
      return false;
    }
    const { progress: p } = await res.json() as { progress: Record<string, InstallProgressInfo> };
    setProgress(p);
    startPolling();
    return true;
  }, [startPolling]);

  const busy = Object.values(progress).some(isActive);

  return { overview, progress, loading, error, setError, busy, reload, install, remove, importFile };
}
