import { ar } from "./ar.js";
import { en } from "./en.js";
import { fr } from "./fr.js";
import type { ReportWords } from "./words.js";

export type { ReportText, ReportWords } from "./words.js";

const LANGUAGES = { en, fr, ar } satisfies Record<string, ReportWords>;
export type ReportLanguage = keyof typeof LANGUAGES;
export const REPORT_LANGUAGES = Object.keys(LANGUAGES) as ReportLanguage[];

/** The reader's language where the reports are written in it; English for the others. */
export function reportLanguage(locale: string | null | undefined): ReportLanguage {
  const code = (locale ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
  return Object.hasOwn(LANGUAGES, code) ? (code as ReportLanguage) : "en";
}

export const reportWords = (locale: string | null | undefined): ReportWords =>
  LANGUAGES[reportLanguage(locale)];
