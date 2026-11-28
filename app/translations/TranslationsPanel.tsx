"use client";

import { useState, useEffect, useRef, type ReactNode } from "react";
import PageShell from "@/components/ui/PageShell";
import SectionHeading from "@/components/ui/SectionHeading";
import Button from "@/components/ui/Button";
import {
  VERSIFICATION_SCHEMES,
  VERSIFICATION_SCHEME_LABELS,
  DEFAULT_VERSIFICATION_SCHEME,
  type VersificationScheme,
} from "@/lib/versification/schemes";
import { useTranslation, languageName } from "@/lib/i18n/LocaleContext";

interface TranslationRow {
  id: number;
  name: string;
  abbreviation: string;
  language: string | null;
  versificationScheme: VersificationScheme;
}

const LANGUAGES: { code: string; label: string }[] = [
  { code: "", label: "— unset —" }, // label localized at render (translationsPage.unset)
  { code: "trl", label: "Transliteration" },
  { code: "af", label: "Afrikaans" },
  { code: "sq", label: "Albanian" },
  { code: "am", label: "Amharic" },
  { code: "ar", label: "Arabic" },
  { code: "hy", label: "Armenian" },
  { code: "az", label: "Azerbaijani" },
  { code: "eu", label: "Basque" },
  { code: "be", label: "Belarusian" },
  { code: "bn", label: "Bengali" },
  { code: "bs", label: "Bosnian" },
  { code: "bg", label: "Bulgarian" },
  { code: "ca", label: "Catalan" },
  { code: "zh", label: "Chinese" },
  { code: "hr", label: "Croatian" },
  { code: "cs", label: "Czech" },
  { code: "da", label: "Danish" },
  { code: "nl", label: "Dutch" },
  { code: "en", label: "English" },
  { code: "eo", label: "Esperanto" },
  { code: "et", label: "Estonian" },
  { code: "fi", label: "Finnish" },
  { code: "fr", label: "French" },
  { code: "ka", label: "Georgian" },
  { code: "de", label: "German" },
  { code: "el", label: "Greek" },
  { code: "gu", label: "Gujarati" },
  { code: "he", label: "Hebrew" },
  { code: "hi", label: "Hindi" },
  { code: "hu", label: "Hungarian" },
  { code: "id", label: "Indonesian" },
  { code: "ga", label: "Irish" },
  { code: "it", label: "Italian" },
  { code: "ja", label: "Japanese" },
  { code: "kn", label: "Kannada" },
  { code: "kk", label: "Kazakh" },
  { code: "ko", label: "Korean" },
  { code: "lv", label: "Latvian" },
  { code: "lt", label: "Lithuanian" },
  { code: "mk", label: "Macedonian" },
  { code: "ms", label: "Malay" },
  { code: "ml", label: "Malayalam" },
  { code: "mt", label: "Maltese" },
  { code: "mr", label: "Marathi" },
  { code: "mn", label: "Mongolian" },
  { code: "ne", label: "Nepali" },
  { code: "no", label: "Norwegian" },
  { code: "fa", label: "Persian" },
  { code: "pl", label: "Polish" },
  { code: "pt", label: "Portuguese" },
  { code: "pa", label: "Punjabi" },
  { code: "ro", label: "Romanian" },
  { code: "ru", label: "Russian" },
  { code: "sr", label: "Serbian" },
  { code: "si", label: "Sinhala" },
  { code: "sk", label: "Slovak" },
  { code: "sl", label: "Slovenian" },
  { code: "so", label: "Somali" },
  { code: "es", label: "Spanish" },
  { code: "sw", label: "Swahili" },
  { code: "sv", label: "Swedish" },
  { code: "tl", label: "Tagalog" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "th", label: "Thai" },
  { code: "tr", label: "Turkish" },
  { code: "uk", label: "Ukrainian" },
  { code: "ur", label: "Urdu" },
  { code: "uz", label: "Uzbek" },
  { code: "vi", label: "Vietnamese" },
  { code: "cy", label: "Welsh" },
  { code: "xh", label: "Xhosa" },
  { code: "zu", label: "Zulu" },
];

/** Frame-less stand-in for PageShell when the panel is embedded in another page. */
function Bare({ children }: { title: ReactNode; children: ReactNode }) {
  return <>{children}</>;
}

/**
 * The translations list and editor. Rendered inside Manage Content
 * (`embedded`), and standalone with its own PageShell otherwise.
 */
export default function TranslationsPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const Shell = embedded ? Bare : PageShell;
  const { t } = useTranslation();
  const [rows, setRows] = useState<TranslationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAbbr, setNewAbbr] = useState("");
  const [newLang, setNewLang] = useState("");
  const [newScheme, setNewScheme] = useState<VersificationScheme>(DEFAULT_VERSIFICATION_SCHEME);
  const [error, setError] = useState<string | null>(null);
  const dragIdx = useRef<number | null>(null);

  useEffect(() => {
    fetch("/api/translations")
      .then((r) => r.json())
      .then((data: TranslationRow[]) => { setRows(data); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  async function patchField(id: number, patch: Partial<Pick<TranslationRow, "name" | "abbreviation" | "language" | "versificationScheme">>) {
    setSaving(id);
    const res = await fetch("/api/translations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, ...patch }),
    });
    if (res.ok) {
      setRows((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r));
    } else {
      const { error: msg } = await res.json();
      setError(msg ?? t("translationsPage.updateFailed"));
    }
    setSaving(null);
  }

  async function handleDelete(id: number) {
    setDeleting(true);
    await fetch(`/api/translations?id=${id}`, { method: "DELETE" });
    setRows((prev) => prev.filter((r) => r.id !== id));
    setConfirmDeleteId(null);
    setDeleting(false);
  }

  async function handleCreate() {
    const name = newName.trim();
    const abbreviation = newAbbr.trim().toUpperCase();
    if (!name || !abbreviation) { setError("Name and abbreviation are required."); return; }
    setError(null);
    setCreating(true);
    const res = await fetch("/api/translations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, abbreviation, language: newLang || null, versificationScheme: newScheme }),
    });
    if (!res.ok) {
      const { error: msg } = await res.json();
      setError(msg ?? t("translationsPage.createFailed"));
    } else {
      const { id } = await res.json();
      setRows((prev) => [...prev, { id, name, abbreviation, language: newLang || null, versificationScheme: newScheme }]);
      setNewName(""); setNewAbbr(""); setNewLang(""); setNewScheme(DEFAULT_VERSIFICATION_SCHEME);
    }
    setCreating(false);
  }

  function handleDragStart(e: React.DragEvent, idx: number) {
    dragIdx.current = idx;
    // Firefox requires data to be set on the drag for the drag session to be
    // considered valid; without it dragover/drop never fire and the row snaps
    // back to its original position on release.
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(idx));
  }

  function handleDragEnter(e: React.DragEvent) {
    // Some browsers (Safari, Firefox) only allow drop on a target whose
    // dragenter was also accepted — without this, dragover fires but shows
    // a "not allowed" cursor and drop never applies.
    e.preventDefault();
  }

  function handleDragOver(e: React.DragEvent, idx: number) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragIdx.current === null || dragIdx.current === idx) return;
    const next = [...rows];
    const [moved] = next.splice(dragIdx.current, 1);
    next.splice(idx, 0, moved);
    dragIdx.current = idx;
    setRows(next);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
  }

  function handleDragEnd() {
    dragIdx.current = null;
    const items = rows.map((r, idx) => ({ id: r.id, sortOrder: idx }));
    fetch("/api/translations/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items }),
    });
  }

  const inputCls = "w-full text-sm px-2 py-1 rounded border border-stone-300 dark:border-stone-600 bg-stone-50 dark:bg-stone-900 focus:outline-none focus:ring-1 focus:ring-sky-500";
  const labelCls = "text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500 mb-0.5 block";

  return (
    <Shell title={t("translationsPage.title")}>
      <div className="space-y-6">
        <div className="space-y-4">
          {loading && <p className="text-sm text-stone-400">{t("translationsPage.loading")}</p>}
          {!loading && rows.length === 0 && (
            <p className="text-sm text-stone-400 dark:text-stone-500">{t("translationsPage.none")}</p>
          )}
          {rows.length > 1 && (
            <p className="text-xs text-stone-400 dark:text-stone-500">
              {t("translationsPage.dragBefore")} <span className="text-stone-300 dark:text-stone-600">⠿</span> {t("translationsPage.dragAfter")}
            </p>
          )}
          {rows.map((row, idx) => (
            <div
              key={row.id}
              draggable={rows.length > 1}
              onDragStart={(e) => handleDragStart(e, idx)}
              onDragEnter={handleDragEnter}
              onDragOver={(e) => handleDragOver(e, idx)}
              onDrop={handleDrop}
              onDragEnd={handleDragEnd}
              className="flex items-start gap-1"
            >
              {rows.length > 1 && (
                <span
                  className="mt-3 cursor-grab active:cursor-grabbing select-none text-stone-300 dark:text-stone-600 text-sm leading-none shrink-0"
                  title={t("translationsPage.drag")}
                >
                  ⠿
                </span>
              )}
              <div className="flex-1 min-w-0">
                <TranslationEditor
                  row={row}
                  saving={saving === row.id}
                  onSave={(patch) => patchField(row.id, patch)}
                  confirmingDelete={confirmDeleteId === row.id}
                  deleting={deleting && confirmDeleteId === row.id}
                  onRequestDelete={() => setConfirmDeleteId(row.id)}
                  onCancelDelete={() => setConfirmDeleteId(null)}
                  onConfirmDelete={() => handleDelete(row.id)}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Create new */}
        <div className="border-t pt-4 space-y-3" style={{ borderColor: "var(--border)" }}>
          <SectionHeading size="label">{t("translationsPage.newTranslation")}</SectionHeading>
          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>{t("translationsPage.name")}</label>
              <input
                className={inputCls}
                placeholder={t("translationsPage.namePlaceholder")}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); }}
              />
            </div>
            <div>
              <label className={labelCls}>{t("translationsPage.abbreviation")}</label>
              <input
                className={inputCls}
                placeholder={t("translationsPage.abbrPlaceholder")}
                maxLength={12}
                value={newAbbr}
                onChange={(e) => setNewAbbr(e.target.value.toUpperCase())}
                onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); }}
              />
            </div>
            <div>
              <label className={labelCls}>{t("translationsPage.language")}</label>
              <select
                className={inputCls}
                value={newLang}
                onChange={(e) => setNewLang(e.target.value)}
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>{l.code ? languageName(t, l.label) : t("translationsPage.unset")}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls} title={t("translationsPage.versificationTitle")}>
                {t("translationsPage.versification")}
              </label>
              <select
                className={inputCls}
                value={newScheme}
                onChange={(e) => setNewScheme(e.target.value as VersificationScheme)}
              >
                {VERSIFICATION_SCHEMES.map((s) => (
                  <option key={s} value={s}>{s === "vietnamese" ? t("translationsPage.vietnameseScheme") : VERSIFICATION_SCHEME_LABELS[s]}</option>
                ))}
              </select>
            </div>
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <Button onClick={handleCreate} disabled={creating}>
            {creating ? t("translationsPage.creating") : t("translationsPage.create")}
          </Button>
        </div>
      </div>
    </Shell>
  );
}

function TranslationEditor({
  row,
  saving,
  onSave,
  confirmingDelete,
  deleting,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  row: TranslationRow;
  saving: boolean;
  onSave: (patch: Partial<Pick<TranslationRow, "name" | "abbreviation" | "language" | "versificationScheme">>) => void;
  confirmingDelete: boolean;
  deleting: boolean;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(row.name);
  const [abbr, setAbbr] = useState(row.abbreviation);
  const [lang, setLang] = useState(row.language ?? "");
  const [scheme, setScheme] = useState<VersificationScheme>(row.versificationScheme);

  const inputCls = "w-full text-sm px-2 py-1 rounded border border-stone-300 dark:border-stone-600 bg-stone-50 dark:bg-stone-900 focus:outline-none focus:ring-1 focus:ring-sky-500";
  const labelCls = "text-[10px] font-semibold uppercase tracking-wider text-stone-400 dark:text-stone-500 mb-0.5 block";

  return (
    <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: confirmingDelete ? "var(--color-pos-verb)" : "var(--border)" }}>
      <div className="grid grid-cols-4 gap-3">
        <div>
          <label className={labelCls}>{t("translationsPage.name")}</label>
          <input
            className={inputCls}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name.trim() !== row.name) onSave({ name: name.trim() }); }}
          />
        </div>
        <div>
          <label className={labelCls}>{t("translationsPage.abbreviation")}</label>
          <input
            className={inputCls}
            value={abbr}
            maxLength={12}
            onChange={(e) => setAbbr(e.target.value.toUpperCase())}
            onBlur={() => { if (abbr.trim() && abbr.trim() !== row.abbreviation) onSave({ abbreviation: abbr.trim() }); }}
          />
        </div>
        <div>
          <label className={labelCls}>{t("translationsPage.language")}</label>
          <select
            className={inputCls}
            value={lang}
            onChange={(e) => { setLang(e.target.value); onSave({ language: e.target.value || null }); }}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.code ? languageName(t, l.label) : t("translationsPage.unset")}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} title={t("translationsPage.versificationTitle")}>
            {t("translationsPage.versification")}
          </label>
          <select
            className={inputCls}
            value={scheme}
            onChange={(e) => { const v = e.target.value as VersificationScheme; setScheme(v); onSave({ versificationScheme: v }); }}
          >
            {VERSIFICATION_SCHEMES.map((s) => (
              <option key={s} value={s}>{s === "vietnamese" ? t("translationsPage.vietnameseScheme") : VERSIFICATION_SCHEME_LABELS[s]}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <div>
          {saving && <p className="text-[10px] text-stone-400">{t("translationsPage.saving")}</p>}
        </div>
        {!confirmingDelete ? (
          <button
            onClick={onRequestDelete}
            className="text-[11px] text-stone-400 hover:text-red-500 dark:hover:text-red-400 transition-colors"
          >
            {t("translationsPage.remove")}
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-red-500 dark:text-red-400">
              Delete &quot;{row.name}&quot; and all its verses?
            </span>
            <button
              onClick={onCancelDelete}
              className="text-[11px] px-2 py-0.5 rounded border border-stone-300 dark:border-stone-600 text-stone-500 hover:text-stone-700 dark:hover:text-stone-300 transition-colors"
            >
              {t("translationsPage.cancel")}
            </button>
            <button
              onClick={onConfirmDelete}
              disabled={deleting}
              className="text-[11px] px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white disabled:opacity-50 transition-colors"
            >
              {deleting ? t("translationsPage.deleting") : t("translationsPage.delete")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
