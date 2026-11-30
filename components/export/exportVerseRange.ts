"use client";

import { createContext, useContext } from "react";

/**
 * The verse range the user picked in the export toolbar, as inclusive
 * verseKey bounds (lib/export/verseRange.ts). null = export the whole view,
 * which is the default.
 */
export const ExportVerseRangeContext = createContext<{ from: number; to: number } | null>(null);

export function useExportVerseRange() {
  return useContext(ExportVerseRangeContext);
}
