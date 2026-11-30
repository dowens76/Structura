// Shapes returned by /api/content routes. Client-safe (no server imports).

import type { PackKind } from "./catalog";

export type PackStatus = "installed" | "update_available" | "removed" | "not_installed";

export interface InstallProgressInfo {
  status: "queued" | "downloading" | "verifying" | "done" | "error";
  receivedBytes: number;
  totalBytes: number;
  error?: string;
}

export interface PackOverview {
  id: string;
  name: { en: string; vi: string };
  kind: PackKind;
  language: string;
  core: boolean;
  status: PackStatus;
  installed: { version: string; bytes: number } | null;
  remote: { version: string; bytes: number; gzBytes: number } | null;
  annotationCount: number;
  /** Names of translation-only workspaces that need this pack. */
  requiredByTranslationOnly: string[];
}

export interface ContentOverview {
  writable: boolean;
  setupDone: boolean;
  offline: boolean;
  release: string | null;
  diskBytes: number;
  packs: PackOverview[];
  progress: Record<string, InstallProgressInfo>;
}
