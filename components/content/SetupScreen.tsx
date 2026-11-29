"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import PageShell from "@/components/ui/PageShell";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import type { PackKind } from "@/lib/content/catalog";
import { InstallFromFileButton, ProgressLine } from "./BuiltInTexts";
import { formatBytes, useContent } from "./useContent";
import { translationsWithoutSource } from "./dependencies";

const KINDS: PackKind[] = ["bible", "translation", "lexicon"];

/**
 * "Choose your texts": shown on first launch of a build whose texts aren't
 * bundled (and after upgrading from one that bundled them). Every pack starts
 * ticked. Works offline: the Retry and "Install from file" paths are always
 * available, and "Skip for now" never leaves the app unusable.
 */
export default function SetupScreen() {
  const { t, locale } = useTranslation();
  const router = useRouter();
  const { overview, progress, loading, error, busy, reload, install, importFile } = useContent();
  // Every pack starts ticked; remember only what the user unticks.
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set());
  const [started, setStarted] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const packs = useMemo(() => overview?.packs ?? [], [overview]);
  const pending = packs.filter((p) => !p.installed && !unticked.has(p.id));
  const totals = pending.reduce(
    (acc, p) => ({ gz: acc.gz + (p.remote?.gzBytes ?? 0), disk: acc.disk + (p.remote?.bytes ?? 0) }),
    { gz: 0, disk: 0 },
  );
  const sourceless = translationsWithoutSource(packs, (p) => !!p.installed || !unticked.has(p.id));
  const failed = packs.filter((p) => !p.installed && progress[p.id]?.status === "error");
  const allDone = started && !busy && pending.length === 0;

  const toggle = (id: string) =>
    setUnticked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function finish() {
    setFinishing(true);
    await fetch("/api/content/setup", { method: "POST" }).catch(() => {});
    router.replace("/");
    router.refresh();
  }

  return (
    <PageShell title={t("content.setupTitle")} subtitle={t("content.setupIntro")}>
      <div className="space-y-6">
        {overview?.offline && (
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
            <div key={kind} className="space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500">
                {t(`content.kind_${kind}`)}
              </p>
              {group.map((p) => {
                const prog = progress[p.id];
                return (
                  <label
                    key={p.id}
                    className="flex items-center gap-3 py-1.5 border-t text-sm cursor-pointer"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <input
                      type="checkbox"
                      className="accent-[var(--accent)]"
                      aria-label={p.name[locale]}
                      checked={!!p.installed || !unticked.has(p.id)}
                      disabled={!!p.installed || started}
                      onChange={() => toggle(p.id)}
                    />
                    <span className="flex-1">{p.name[locale]}</span>
                    <span className="w-20 text-right text-stone-500 dark:text-stone-400">
                      {p.remote ? formatBytes(p.remote.gzBytes) : p.installed ? formatBytes(p.installed.bytes) : "—"}
                    </span>
                    <span className="w-40">
                      {prog && (prog.status !== "done" || !p.installed) ? <ProgressLine p={prog} /> : p.installed ? (
                        <span className="text-emerald-700 dark:text-emerald-400">{t("content.status_installed")}</span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          );
        })}

        {overview && (
          <div className="space-y-3">
            {sourceless.length > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400">
              {t("content.translationNeedsSource", { names: sourceless.map((p) => p.name[locale]).join(", ") })}
            </p>
            )}
            {pending.length > 0 && !overview.offline && (
              <p className="text-xs text-stone-500 dark:text-stone-400">
                {t("content.setupTotals", { download: formatBytes(totals.gz), disk: formatBytes(totals.disk) })}
              </p>
            )}
            {started && !busy && failed.length > 0 && (
              <p className="text-sm text-amber-700 dark:text-amber-400">{t("content.setupSomeFailed")}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {allDone || (pending.length === 0 && !busy) ? (
                <Button onClick={finish} disabled={finishing}>{t("content.setupContinue")}</Button>
              ) : (
                <Button
                  disabled={busy || overview.offline || !overview.writable || pending.length === 0}
                  onClick={async () => { setStarted(true); await install(pending.map((p) => p.id)); }}
                >
                  {busy ? t("content.setupInstalling") : failed.length ? t("content.retry") : t("content.setupDownload")}
                </Button>
              )}
              <InstallFromFileButton
                disabled={busy || !overview.writable}
                ids={pending.length ? pending.map((p) => p.id) : undefined}
                onFile={async (file, ids) => { setStarted(true); return importFile(file, ids); }}
              />
              {!allDone && (
                <Button variant="secondary" size="sm" onClick={finish} disabled={finishing || busy}>
                  {t("content.setupSkip")}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </PageShell>
  );
}
