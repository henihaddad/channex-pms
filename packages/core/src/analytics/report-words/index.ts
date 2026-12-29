import { accountLanguage } from "../../mail/fill.js";
import type { AccountLanguage } from "../../mail/types.js";
import { ar } from "./ar.js";
import { en } from "./en.js";
import { fr } from "./fr.js";
import type { ReportWords } from "./words.js";

export type { ReportText, ReportWords } from "./words.js";

const WORDS: Readonly<Record<AccountLanguage, ReportWords>> = { en, fr, ar };

/** In the languages of the console; English for whoever reads another one. */
export const reportWords = (locale: string | null | undefined): ReportWords =>
  WORDS[accountLanguage(locale)];
