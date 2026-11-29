"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import SectionHeading from "@/components/ui/SectionHeading";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import type { PackKind } from "@/lib/content/catalog";
import type { InstallProgressInfo, PackOverview } from "@/lib/content/api-types";
import { formatBytes, useContent } from "./useContent";
import { translationsWithoutSource } from "./dependencies";

const KINDS: PackKind[] = ["bible", "translation", "lexicon"];

/** Status line for an install in progress (or just finished / failed). */
export function ProgressLine({ p }: { p: InstallProgressInfo }) {
  const { t } = useTranslation();
  const pct = p.totalBytes > 0 ? Math.min(100, Math.round((p.receivedBytes / p.totalBytes) * 100)) : 0;
  return (
    <div className="flex flex-col gap-1 min-w-[8rem]">
      <span className={`text-xs ${p.status === "error" ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
        {t(`content.progress_${p.status}`, { pct, error: p.error ?? "" })}
      </span>
      {(p.status === "downloading" || p.status === "queued") && (
        <div className="h-1 rounded bg-stone-200 dark:bg-stone-700 overflow-hidden">
          <div className="h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

/** "Install from file…": a hidden file input for a Structura-Content .zip. */
export function InstallFromFileButton({
  onFile, disabled, ids,
}: { onFile: (file: File, ids?: string[]) => Promise<boolean>; disabled?: boolean; ids?: string[] }) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setReading(true);
          try { await onFile(file, ids); } finally { setReading(false); }
        }}
      />
      <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => inputRef.current?.click()}>
        {reading ? t("content.readingFile") : t("content.installFromFile")}
      </Button>
    </>
  );
}

function RemoveConfirm({
  packs, orphaned, onCancel, onConfirm,
}: { packs: PackOverview[]; orphaned: PackOverview[]; onCancel: () => void; onConfirm: () => void }) {
  const { t, locale } = useTranslation();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true">
      <div
        className="max-w-lg w-full rounded-lg border p-6 flex flex-col gap-4 shadow-xl"
        style={{ backgroundColor: "var(--background)", borderColor: "var(--border)", color: "var(--foreground)" }}
      >
        <h2 className="text-lg font-semibold">{t("content.confirmRemoveTitle")}</h2>
        <p className="text-sm text-stone-600 dark:text-stone-400">{t("content.confirmRemoveBody")}</p>
        <ul className="flex flex-col gap-3">
          {packs.map((p) => (
            <li key={p.id} className="text-sm">
              <div className="font-medium">{p.name[locale]}</div>
              {p.annotationCount > 0 && (
                <div className="text-amber-700 dark:text-amber-400">
                  {t("content.warnAnnotations", { count: p.annotationCount.toLocaleString() })}
                </div>
              )}
              {p.requiredByTranslationOnly.length > 0 && (
                <div className="text-amber-700 dark:text-amber-400">
                  {t("content.warnTranslationOnly", {
                    testament: t(p.id === "SBLGNT" ? "content.newTestament" : "content.oldTestament"),
                    names: p.requiredByTranslationOnly.join(", "),
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
        {orphaned.length > 0 && (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            {t("content.warnTranslationNoBooks", { names: orphaned.map((p) => p.name[locale]).join(", ") })}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>{t("content.cancel")}</Button>
          <Button variant="danger" onClick={onConfirm}>{t("content.remove")}</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The "Built-in texts" section of Manage Content: what's installed, what can
 * be added back or updated, removal with a warning, and offline install.
 * `highlight` preselects one pack (from an "Install" card's ?install=ID).
 */
export default function BuiltInTexts({ highlight }: { highlight?: string }) {
  const { t, locale } = useTranslation();
  const router = useRouter();
  const { overview, progress, loading, error, busy, reload, install, remove, importFile } = useContent();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(highlight ? [highlight] : []));
  const [confirming, setConfirming] = useState(false);
  const highlightRef = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    if (overview && highlight) highlightRef.current?.scrollIntoView({ block: "center" });
  }, [overview, highlight]);

  // A finished install/removal changes what pages and pickers show.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) router.refresh();
    wasBusy.current = busy;
  }, [busy, router]);

  const packs = useMemo(() => overview?.packs ?? [], [overview]);
  const selectedPacks = packs.filter((p) => selected.has(p.id));
  const toInstall = selectedPacks.filter((p) => p.status === "removed" || p.status === "not_installed");
  const toRemove = selectedPacks.filter((p) => p.status === "installed" || p.status === "update_available");
  // Installed or selected to install, yet no source text to open through.
  const sourceless = translationsWithoutSource(packs, (p) => !!p.installed || toInstall.includes(p));
  // Translations the selected removal would leave with no books to open.
  const orphaned = translationsWithoutSource(packs, (p) => !!p.installed && !toRemove.includes(p))
    .filter(() => translationsWithoutSource(packs, (p) => !!p.installed).length === 0);
  const writable = !!overview?.writable;
  const canDownload = writable && !overview?.offline;

  const toggle = (id: string) =>
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const rowAction = (p: PackOverview) => {
    const label =
      p.status === "removed" ? t("content.addBack") :
      p.status === "not_installed" ? t("content.install") :
      p.status === "update_available" ? t("content.update") : null;
    if (!label || !p.remote) return null;
    return (
      <Button size="sm" variant="secondary" disabled={!canDownload || busy} onClick={() => install([p.id])}>
        {label}
      </Button>
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap">
        <SectionHeading>{t("content.builtInTexts")}</SectionHeading>
        {overview && (
          <span className="text-xs text-stone-500 dark:text-stone-400">
            {t("content.diskUsed", { size: formatBytes(overview.diskBytes) })}
          </span>
        )}
      </div>

      {overview && !writable && (
        <p className="text-sm text-stone-500 dark:text-stone-400">{t("content.notWritable")}</p>
      )}
      {overview && writable && overview.offline && (
        <div className="text-sm rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-3 flex items-center justify-between gap-3">
          <span>{t("content.offline")}</span>
          <Button size="sm" variant="secondary" onClick={() => reload()} disabled={loading}>{t("content.retry")}</Button>
        </div>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400">{t("content.actionFailed", { error })}</p>}

      {!overview && loading && <p className="text-sm text-stone-400">…</p>}

      {overview && KINDS.map((kind) => {
        const group = packs.filter((p) => p.kind === kind);
        if (group.length === 0) return null;
        return (
          <table key={kind} className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                <th className="w-6" />
                <th className="py-1">{t(`content.kind_${kind}`)}</th>
                <th className="py-1 w-24">{t("content.colSize")}</th>
                <th className="py-1 w-44">{t("content.colStatus")}</th>
                <th className="w-24" />
              </tr>
            </thead>
            <tbody>
              {group.map((p) => {
                const prog = progress[p.id];
                const size = p.installed?.bytes ?? p.remote?.bytes ?? null;
                return (
                  <tr
                    key={p.id}
                    ref={p.id === highlight ? highlightRef : undefined}
                    className={`border-t ${p.id === highlight ? "bg-sky-50 dark:bg-sky-950/30" : ""}`}
                    style={{ borderColor: "var(--border)" }}
                  >
                    <td className="py-2">
                      <input
                        type="checkbox"
                        aria-label={p.name[locale]}
                        checked={selected.has(p.id)}
                        disabled={!writable}
                        onChange={() => toggle(p.id)}
                        className="accent-[var(--accent)]"
                      />
                    </td>
                    <td className="py-2 pr-2">{p.name[locale]}</td>
                    <td className="py-2 text-stone-500 dark:text-stone-400">{size != null ? formatBytes(size) : "—"}</td>
                    <td className="py-2">
                      {/* In progress, failed, or finished but not yet in the reloaded overview. */}
                      {prog && !(prog.status === "done" && p.installed) ? <ProgressLine p={prog} /> : (
                        <span className={
                          p.status === "installed" ? "text-emerald-700 dark:text-emerald-400" :
                          p.status === "update_available" ? "text-sky-700 dark:text-sky-400" :
                          "text-stone-500 dark:text-stone-400"
                        }>
                          {t(`content.status_${p.status}`)}
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-right">{rowAction(p)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        );
      })}

      {overview && sourceless.length > 0 && (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          {t("content.translationNeedsSource", { names: sourceless.map((p) => p.name[locale]).join(", ") })}
        </p>
      )}

      {overview && writable && (
        <div className="flex flex-wrap gap-2 pt-2">
          <Button size="sm" disabled={!canDownload || busy || toInstall.length === 0} onClick={() => install(toInstall.map((p) => p.id))}>
            {t("content.installSelected")}
          </Button>
          <Button size="sm" variant="danger" disabled={busy || toRemove.length === 0} onClick={() => setConfirming(true)}>
            {t("content.removeSelected")}
          </Button>
          <InstallFromFileButton onFile={importFile} disabled={busy} ids={toInstall.length ? toInstall.map((p) => p.id) : undefined} />
        </div>
      )}

      {confirming && (
        <RemoveConfirm
          packs={toRemove}
          orphaned={orphaned}
          onCancel={() => setConfirming(false)}
          onConfirm={async () => {
            setConfirming(false);
            if (await remove(toRemove.map((p) => p.id))) {
              setSelected(new Set());
              router.refresh();
            }
          }}
        />
      )}
    </section>
  );
}
