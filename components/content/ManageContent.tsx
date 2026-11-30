"use client";

import PageShell from "@/components/ui/PageShell";
import SectionHeading from "@/components/ui/SectionHeading";
import TranslationsPanel from "@/app/translations/TranslationsPanel";
import { useTranslation } from "@/lib/i18n/LocaleContext";
import BuiltInTexts from "./BuiltInTexts";

/** Manage Content: built-in texts (content packs) and the user's translations. */
export default function ManageContent({ highlight }: { highlight?: string }) {
  const { t } = useTranslation();
  return (
    <PageShell title={t("content.title")}>
      <div className="space-y-12">
        <BuiltInTexts highlight={highlight} />
        <section className="space-y-4">
          <SectionHeading>{t("content.translationsHeading")}</SectionHeading>
          <TranslationsPanel embedded />
        </section>
      </div>
    </PageShell>
  );
}
