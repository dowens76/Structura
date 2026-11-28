"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import { getPack } from "@/lib/content/catalog";

/**
 * Shown in place of a page whose text (content pack) isn't installed.
 * "Install" opens Manage Content with that pack selected.
 */
export default function ContentNotInstalled({ packId }: { packId: string }) {
  const router = useRouter();
  const { t, locale } = useTranslation();
  const pack = getPack(packId);
  const name = pack ? pack.name[locale] : packId;

  return (
    <div
      className="min-h-screen flex items-center justify-center p-6"
      style={{ backgroundColor: "var(--background)", color: "var(--foreground)" }}
    >
      <div className="max-w-md w-full rounded-lg border border-stone-200 dark:border-stone-700 p-6 flex flex-col gap-4">
        <h1 className="text-lg font-semibold">{t("content.notInstalledTitle", { name })}</h1>
        <p className="text-sm text-stone-600 dark:text-stone-400">{t("content.notInstalledBody")}</p>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/content?install=${encodeURIComponent(packId)}`}
            className="px-4 py-2 rounded text-sm font-medium bg-stone-800 text-white hover:bg-stone-700 dark:bg-stone-200 dark:text-stone-900 dark:hover:bg-stone-300"
          >
            {t("content.install")}
          </Link>
          <button
            onClick={() => router.back()}
            className="px-4 py-2 rounded text-sm font-medium transition-colors bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700"
          >
            {t("content.goBack")}
          </button>
        </div>
      </div>
    </div>
  );
}
