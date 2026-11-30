import type { DisplayMode, GrammarFilterState, InterlinearSubMode } from "@/lib/morphology/types";
import type { ColorRule, RuleConditions } from "@/lib/morphology/colorRules";

// Shared between the live view (which writes these keys) and the export links
// (which read them to build the export URL). Client- and server-safe: no DB
// imports, so NavLinks / PassageExportLink can use it in the browser.

export const DISPLAY_MODE_KEY = "structura:displayMode";
export const INTERLINEAR_SUB_MODE_KEY = "structura:interlinearSubMode";
export const GRAMMAR_FILTER_KEY = "structura:grammarFilter";
export const COLOR_RULES_KEY = "structura:colorRules";

export const POS_KEYS = [
  "noun", "verb", "adjective", "adverb", "preposition",
  "conjunction", "pronoun", "particle", "article", "interjection",
] as const satisfies readonly (keyof GrammarFilterState)[];

export const DEFAULT_GRAMMAR_FILTER: GrammarFilterState = {
  noun: true, verb: true, adjective: true, adverb: true,
  preposition: true, conjunction: true, pronoun: true,
  particle: true, article: true, interjection: true,
};

const CONDITION_KEYS: (keyof RuleConditions)[] = [
  "partOfSpeech", "stem", "tense", "voice", "mood",
  "person", "gender", "wordNumber", "verbCase", "state",
];

/** Coerces untrusted JSON (localStorage or a URL param) into a GrammarFilterState. */
export function sanitizeGrammarFilter(raw: unknown): GrammarFilterState {
  const out = { ...DEFAULT_GRAMMAR_FILTER };
  if (raw && typeof raw === "object") {
    for (const k of POS_KEYS) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === "boolean") out[k] = v;
    }
  }
  return out;
}

/** Coerces untrusted JSON into ColorRule[], dropping anything malformed. */
export function sanitizeColorRules(raw: unknown): ColorRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: ColorRule[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const { id, label, color, conditions } = r as Record<string, unknown>;
    if (typeof color !== "string" || !/^#[0-9a-fA-F]{3,8}$/.test(color)) continue;
    const cond: RuleConditions = {};
    if (conditions && typeof conditions === "object") {
      for (const k of CONDITION_KEYS) {
        const v = (conditions as Record<string, unknown>)[k];
        if (Array.isArray(v)) cond[k] = v.filter((x): x is string => typeof x === "string");
      }
    }
    rules.push({
      id: typeof id === "string" ? id : String(rules.length),
      label: typeof label === "string" ? label : "",
      color,
      conditions: cond,
    });
  }
  return rules;
}

function readJson(key: string): unknown {
  const raw = localStorage.getItem(key);
  return raw === null ? undefined : JSON.parse(raw);
}

/**
 * Adds the live view's display mode to export URL params, read from
 * localStorage at call time: Interlinear carries its sub-mode, Color carries
 * the grammar filter (only the switched-off parts of speech, `gf`) and the
 * custom color rules (`cr`). Clean adds nothing.
 */
export function appendExportViewParams(params: URLSearchParams): void {
  const displayMode = readJson(DISPLAY_MODE_KEY);
  if (displayMode === "interlinear") {
    params.set("mode", "interlinear");
    const subModeRaw = localStorage.getItem(INTERLINEAR_SUB_MODE_KEY);
    if (subModeRaw) params.set("sub", subModeRaw);
  } else if (displayMode === "color") {
    params.set("mode", "color");
    const filter = sanitizeGrammarFilter(readJson(GRAMMAR_FILTER_KEY));
    const off = POS_KEYS.filter((k) => !filter[k]);
    if (off.length > 0) params.set("gf", off.join(","));
    const rules = sanitizeColorRules(readJson(COLOR_RULES_KEY));
    if (rules.length > 0) {
      params.set("cr", JSON.stringify(rules.map(({ color, conditions }) => ({ color, conditions }))));
    }
  }
}

/**
 * Parses the `mode`/`sub`/`gf`/`cr` export query params (written by
 * appendExportViewParams) back into typed values. Falls back to Clean/Lemma
 * for anything missing or malformed.
 */
export function parseExportViewParams(sp: {
  mode?: string | string[];
  sub?: string | string[];
  gf?: string | string[];
  cr?: string | string[];
}): {
  displayMode: DisplayMode;
  interlinearSubMode: InterlinearSubMode;
  grammarFilter: GrammarFilterState;
  colorRules: ColorRule[];
} {
  const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
  const modeRaw = first(sp.mode);
  const displayMode: DisplayMode =
    modeRaw === "interlinear" ? "interlinear" : modeRaw === "color" ? "color" : "clean";

  let interlinearSubMode: InterlinearSubMode = "lemma";
  const subRaw = first(sp.sub);
  if (subRaw) {
    try {
      const parsed = JSON.parse(subRaw);
      if (
        parsed === "lemma" || parsed === "strongs" || parsed === "morph" ||
        parsed === "transliteration" || parsed === "constituent" ||
        (parsed && typeof parsed === "object" && parsed.type === "dataset" && typeof parsed.id === "number")
      ) {
        interlinearSubMode = parsed;
      }
    } catch { /* malformed param — fall back to lemma */ }
  }

  const grammarFilter = { ...DEFAULT_GRAMMAR_FILTER };
  const gfRaw = first(sp.gf);
  if (gfRaw) {
    for (const k of gfRaw.split(",")) {
      if ((POS_KEYS as readonly string[]).includes(k)) grammarFilter[k as keyof GrammarFilterState] = false;
    }
  }

  let colorRules: ColorRule[] = [];
  const crRaw = first(sp.cr);
  if (crRaw) {
    try { colorRules = sanitizeColorRules(JSON.parse(crRaw)); } catch { /* malformed — no rules */ }
  }

  return { displayMode, interlinearSubMode, grammarFilter, colorRules };
}
