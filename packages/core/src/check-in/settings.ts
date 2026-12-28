import { realDate } from "./people.js";

/** What the host asks of guests before they arrive (spec 10 §10.6a). */
export interface CheckInSettings {
  /** The hour they come. */
  arrival: boolean;
  /** Everyone's name, where no law asks for more. */
  names: boolean;
  /** What the law of the listing's country asks for, where we know it. */
  register: boolean;
  /**
   * The first day of arrival that counts for it. Whoever came before was reported the way the
   * host always did it, and is not late with us; `null` counts every stay.
   */
  registerFrom: string | null;
  rules: {
    ask: boolean;
    /** A drawn signature as well as the typed name. */
    draw: boolean;
    /** The text by language, with the variables of the message templates. */
    texts: Readonly<Record<string, string>>;
  };
  /** The door code waits until the check-in is done. */
  holdCode: boolean;
}

/** What the guest's page has always asked: the hour and the names, and nothing depends on it. */
export const DEFAULT_CHECK_IN: CheckInSettings = {
  arrival: true,
  names: true,
  register: false,
  registerFrom: null,
  rules: { ask: false, draw: true, texts: {} },
  holdCode: false,
};

export const MAX_RULES_TEXT = 20_000;

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);

export function parseCheckIn(raw: unknown): CheckInSettings {
  const r = record(raw);
  const d = DEFAULT_CHECK_IN;
  const rules = record(r.rules);
  const texts: Record<string, string> = {};
  for (const [locale, t] of Object.entries(record(rules.texts)))
    if (/^[a-z]{2}$/.test(locale) && typeof t === "string" && t.trim() !== "")
      texts[locale] = t.trim().slice(0, MAX_RULES_TEXT);
  return {
    arrival: bool(r.arrival, d.arrival),
    names: bool(r.names, d.names),
    register: bool(r.register, d.register),
    registerFrom: typeof r.registerFrom === "string" ? realDate(r.registerFrom) : d.registerFrom,
    rules: {
      // without a text there is nothing to agree to
      ask: bool(rules.ask, d.rules.ask) && Object.keys(texts).length > 0,
      draw: bool(rules.draw, d.rules.draw),
      texts,
    },
    holdCode: bool(r.holdCode, d.holdCode),
  };
}

/** The text in the guest's language, else in the host's, else whichever was written. */
export function rulesText(
  settings: CheckInSettings,
  language: string | null,
  fallback: string,
): { locale: string; text: string } | null {
  const { texts } = settings.rules;
  for (const locale of [(language ?? "").slice(0, 2).toLowerCase(), fallback, "en"]) {
    const t = texts[locale];
    if (t !== undefined) return { locale, text: t };
  }
  const first = Object.entries(texts)[0];
  return first ? { locale: first[0], text: first[1] } : null;
}
