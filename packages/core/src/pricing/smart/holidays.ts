import { byText } from "../../shared/order.js";
import { LocalDate } from "../../shared/local-date.js";

/**
 * Public holidays by country (spec 06 §6.5c, persona: the owner-operator who forgets that
 * Thursday is a holiday). Computed, never fetched: fixed dates, dates that move with Easter
 * (Western and Orthodox), "first Monday of May" rules and the Islamic feasts by the Umm
 * al-Qura calendar, which local moon sighting can shift by a day.
 *
 * The names are codes; the interface translates them.
 */
export interface Holiday {
  date: string;
  /** Translation key under `holidays`. */
  code: string;
  /** The date depends on a moon sighting and can move by a day. */
  approximate?: boolean;
}

type Rule =
  | { on: "fixed"; month: number; day: number; from?: number; monday?: "sunday" | "weekend" }
  | { on: "easter" | "orthodox"; plus: number }
  /** nth: 1..4, or -1 for the last one of the month. `weekday` is ISO, Monday = 1. */
  | { on: "nth"; month: number; weekday: number; nth: number }
  /** The last `weekday` strictly before a date. */
  | { on: "before"; month: number; day: number; weekday: number }
  | { on: "islamic"; month: number; day: number };

const f = (
  month: number,
  day: number,
  opts: { from?: number; monday?: "sunday" | "weekend" } = {},
): Rule => ({
  on: "fixed",
  month,
  day,
  ...opts,
});
const e = (plus: number): Rule => ({ on: "easter", plus });
const o = (plus: number): Rule => ({ on: "orthodox", plus });
const n = (month: number, weekday: number, nth: number): Rule => ({
  on: "nth",
  month,
  weekday,
  nth,
});
const i = (month: number, day: number): Rule => ({ on: "islamic", month, day });

const GOOD_FRIDAY = -2;
const EASTER_MONDAY = 1;
const ASCENSION = 39;
const WHIT_MONDAY = 50;
const CORPUS_CHRISTI = 60;

const ISLAMIC: ReadonlyArray<readonly [string, Rule]> = [
  ["islamic_new_year", i(1, 1)],
  ["mawlid", i(3, 12)],
  ["eid_al_fitr", i(10, 1)],
  ["eid_al_adha", i(12, 10)],
];

const RULES: Readonly<Record<string, ReadonlyArray<readonly [string, Rule]>>> = {
  PT: [
    ["new_year", f(1, 1)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_sunday", e(0)],
    ["freedom_day", f(4, 25)],
    ["labour_day", f(5, 1)],
    ["corpus_christi", e(CORPUS_CHRISTI)],
    ["national_day", f(6, 10)],
    ["assumption", f(8, 15)],
    ["republic_day", f(10, 5)],
    ["all_saints", f(11, 1)],
    ["independence_day", f(12, 1)],
    ["immaculate_conception", f(12, 8)],
    ["christmas", f(12, 25)],
  ],
  ES: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["labour_day", f(5, 1)],
    ["assumption", f(8, 15)],
    ["national_day", f(10, 12)],
    ["all_saints", f(11, 1)],
    ["constitution_day", f(12, 6)],
    ["immaculate_conception", f(12, 8)],
    ["christmas", f(12, 25)],
  ],
  FR: [
    ["new_year", f(1, 1)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["victory_day", f(5, 8)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["bastille_day", f(7, 14)],
    ["assumption", f(8, 15)],
    ["all_saints", f(11, 1)],
    ["armistice_day", f(11, 11)],
    ["christmas", f(12, 25)],
  ],
  IT: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["easter_sunday", e(0)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["liberation_day", f(4, 25)],
    ["labour_day", f(5, 1)],
    ["republic_day", f(6, 2)],
    ["assumption", f(8, 15)],
    ["st_francis", f(10, 4, { from: 2026 })],
    ["all_saints", f(11, 1)],
    ["immaculate_conception", f(12, 8)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  DE: [
    ["new_year", f(1, 1)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["unity_day", f(10, 3)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  AT: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["corpus_christi", e(CORPUS_CHRISTI)],
    ["assumption", f(8, 15)],
    ["national_day", f(10, 26)],
    ["all_saints", f(11, 1)],
    ["immaculate_conception", f(12, 8)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  CH: [
    ["new_year", f(1, 1)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["national_day", f(8, 1)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  BE: [
    ["new_year", f(1, 1)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["national_day", f(7, 21)],
    ["assumption", f(8, 15)],
    ["all_saints", f(11, 1)],
    ["armistice_day", f(11, 11)],
    ["christmas", f(12, 25)],
  ],
  NL: [
    ["new_year", f(1, 1)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["kings_day", f(4, 27)],
    ["ascension", e(ASCENSION)],
    ["whit_monday", e(WHIT_MONDAY)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  GB: [
    ["new_year", f(1, 1, { monday: "weekend" })],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["may_bank_holiday", n(5, 1, 1)],
    ["spring_bank_holiday", n(5, 1, -1)],
    ["summer_bank_holiday", n(8, 1, -1)],
    ["christmas", f(12, 25)],
    ["boxing_day", f(12, 26)],
  ],
  IE: [
    ["new_year", f(1, 1)],
    ["st_brigid", n(2, 1, 1)],
    ["st_patrick", f(3, 17)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["may_bank_holiday", n(5, 1, 1)],
    ["june_bank_holiday", n(6, 1, 1)],
    ["august_bank_holiday", n(8, 1, 1)],
    ["october_bank_holiday", n(10, 1, -1)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  GR: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["clean_monday", o(-48)],
    ["independence_day", f(3, 25)],
    ["good_friday", o(GOOD_FRIDAY)],
    ["easter_monday", o(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["whit_monday", o(WHIT_MONDAY)],
    ["assumption", f(8, 15)],
    ["ohi_day", f(10, 28)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  HR: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["national_day", f(5, 30)],
    ["corpus_christi", e(CORPUS_CHRISTI)],
    ["resistance_day", f(6, 22)],
    ["victory_day", f(8, 5)],
    ["assumption", f(8, 15)],
    ["all_saints", f(11, 1)],
    ["remembrance_day", f(11, 18)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  PL: [
    ["new_year", f(1, 1)],
    ["epiphany", f(1, 6)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["constitution_day", f(5, 3)],
    ["corpus_christi", e(CORPUS_CHRISTI)],
    ["assumption", f(8, 15)],
    ["all_saints", f(11, 1)],
    ["independence_day", f(11, 11)],
    ["christmas_eve", f(12, 24, { from: 2025 })],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  CZ: [
    ["new_year", f(1, 1)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["labour_day", f(5, 1)],
    ["victory_day", f(5, 8)],
    ["cyril_methodius", f(7, 5)],
    ["jan_hus", f(7, 6)],
    ["statehood_day", f(9, 28)],
    ["independence_day", f(10, 28)],
    ["freedom_day", f(11, 17)],
    ["christmas_eve", f(12, 24)],
    ["christmas", f(12, 25)],
    ["st_stephen", f(12, 26)],
  ],
  US: [
    ["new_year", f(1, 1)],
    ["mlk_day", n(1, 1, 3)],
    ["presidents_day", n(2, 1, 3)],
    ["memorial_day", n(5, 1, -1)],
    ["juneteenth", f(6, 19)],
    ["independence_day", f(7, 4)],
    ["labour_day", n(9, 1, 1)],
    ["columbus_day", n(10, 1, 2)],
    ["veterans_day", f(11, 11)],
    ["thanksgiving", n(11, 4, 4)],
    ["christmas", f(12, 25)],
  ],
  CA: [
    ["new_year", f(1, 1)],
    ["good_friday", e(GOOD_FRIDAY)],
    ["victoria_day", { on: "before", month: 5, day: 25, weekday: 1 }],
    ["canada_day", f(7, 1)],
    ["labour_day", n(9, 1, 1)],
    ["thanksgiving", n(10, 1, 2)],
    ["remembrance_day", f(11, 11)],
    ["christmas", f(12, 25)],
    ["boxing_day", f(12, 26)],
  ],
  AU: [
    ["new_year", f(1, 1)],
    ["australia_day", f(1, 26, { monday: "weekend" })],
    ["good_friday", e(GOOD_FRIDAY)],
    ["easter_monday", e(EASTER_MONDAY)],
    ["anzac_day", f(4, 25)],
    ["christmas", f(12, 25)],
    ["boxing_day", f(12, 26)],
  ],
  ZA: [
    ["new_year", f(1, 1, { monday: "sunday" })],
    ["human_rights_day", f(3, 21, { monday: "sunday" })],
    ["good_friday", e(GOOD_FRIDAY)],
    ["family_day", e(EASTER_MONDAY)],
    ["freedom_day", f(4, 27, { monday: "sunday" })],
    ["labour_day", f(5, 1, { monday: "sunday" })],
    ["youth_day", f(6, 16, { monday: "sunday" })],
    ["womens_day", f(8, 9, { monday: "sunday" })],
    ["heritage_day", f(9, 24, { monday: "sunday" })],
    ["reconciliation_day", f(12, 16, { monday: "sunday" })],
    ["christmas", f(12, 25)],
    ["goodwill_day", f(12, 26, { monday: "sunday" })],
  ],
  TN: [
    ["new_year", f(1, 1)],
    ["independence_day", f(3, 20)],
    ["martyrs_day", f(4, 9)],
    ["labour_day", f(5, 1)],
    ["republic_day", f(7, 25)],
    ["womens_day", f(8, 13)],
    ["evacuation_day", f(10, 15)],
    ["revolution_day", f(12, 17)],
    ...ISLAMIC,
  ],
  MA: [
    ["new_year", f(1, 1)],
    ["independence_manifesto", f(1, 11)],
    ["amazigh_new_year", f(1, 14)],
    ["labour_day", f(5, 1)],
    ["throne_day", f(7, 30)],
    ["oued_ed_dahab", f(8, 14)],
    ["revolution_day", f(8, 20)],
    ["youth_day", f(8, 21)],
    ["green_march", f(11, 6)],
    ["independence_day", f(11, 18)],
    ...ISLAMIC,
  ],
};

/** Names a property's address may carry instead of the ISO code. */
const ALIASES: Readonly<Record<string, string>> = {
  UK: "GB",
  EL: "GR",
  PORTUGAL: "PT",
  SPAIN: "ES",
  ESPAÑA: "ES",
  FRANCE: "FR",
  ITALY: "IT",
  ITALIA: "IT",
  GERMANY: "DE",
  DEUTSCHLAND: "DE",
  TUNISIA: "TN",
  TUNISIE: "TN",
  MOROCCO: "MA",
  MAROC: "MA",
  GREECE: "GR",
  "UNITED KINGDOM": "GB",
  "UNITED STATES": "US",
};

/** The two-letter code we hold holidays for, or null when we hold none. */
export function holidayCountry(country: string | null | undefined): string | null {
  const c = (country ?? "").trim().toUpperCase();
  const code = ALIASES[c] ?? c;
  return code in RULES ? code : null;
}

/** Western Easter Sunday (the anonymous Gregorian computation). */
export function easterSunday(year: number): LocalDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const k = c % 4;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return LocalDate.of(year, month, day);
}

/** Orthodox Easter Sunday: Meeus's Julian computation, moved to the Gregorian calendar. */
export function orthodoxEaster(year: number): LocalDate {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const g = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + g + 114) / 31);
  const day = ((d + g + 114) % 31) + 1;
  // 13 days between the two calendars from 1900 to 2099
  return LocalDate.of(year, month, day).plusDays(13);
}

function nthWeekday(year: number, month: number, weekday: number, nth: number): LocalDate {
  if (nth < 0) {
    const next = month === 12 ? LocalDate.of(year + 1, 1, 1) : LocalDate.of(year, month + 1, 1);
    let d = next.minusDays(1);
    while (d.dayOfWeek !== weekday) d = d.minusDays(1);
    return d;
  }
  let d = LocalDate.of(year, month, 1);
  while (d.dayOfWeek !== weekday) d = d.plusDays(1);
  return d.plusDays(7 * (nth - 1));
}

/** Islamic "month-day" → Gregorian dates, per Gregorian year; one pass over the year, then kept. */
const islamicYears = new Map<number, Map<string, LocalDate[]>>();

/** Gregorian dates in `year` that fall on a day of the Islamic (Umm al-Qura) year; one or two. */
function islamicDates(year: number, month: number, day: number): LocalDate[] {
  let byDay = islamicYears.get(year);
  if (!byDay) {
    byDay = new Map();
    const fmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
      timeZone: "UTC",
      month: "numeric",
      day: "numeric",
    });
    // a runtime without this calendar formats Gregorian dates instead: then we know nothing
    if (fmt.resolvedOptions().calendar === "islamic-umalqura")
      for (let d = LocalDate.of(year, 1, 1); d.year === year; d = d.plusDays(1)) {
        const parts = fmt.formatToParts(Date.UTC(d.year, d.month - 1, d.day));
        const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
        const key = `${String(part("month"))}-${String(part("day"))}`;
        byDay.set(key, [...(byDay.get(key) ?? []), d]);
      }
    islamicYears.set(year, byDay);
  }
  return byDay.get(`${String(month)}-${String(day)}`) ?? [];
}

function datesOf(rule: Rule, year: number): LocalDate[] {
  switch (rule.on) {
    case "fixed": {
      if (rule.from !== undefined && year < rule.from) return [];
      const d = LocalDate.of(year, rule.month, rule.day);
      const wd = d.dayOfWeek;
      if (rule.monday && wd === 7) return [d.plusDays(1)];
      if (rule.monday === "weekend" && wd === 6) return [d.plusDays(2)];
      return [d];
    }
    case "easter":
      return [easterSunday(year).plusDays(rule.plus)];
    case "orthodox":
      return [orthodoxEaster(year).plusDays(rule.plus)];
    case "nth":
      return [nthWeekday(year, rule.month, rule.weekday, rule.nth)];
    case "before": {
      let d = LocalDate.of(year, rule.month, rule.day).minusDays(1);
      while (d.dayOfWeek !== rule.weekday) d = d.minusDays(1);
      return [d];
    }
    case "islamic":
      return islamicDates(year, rule.month, rule.day);
  }
}

/** Every public holiday of a country between two dates, both included, in date order. */
export function publicHolidays(
  country: string | null | undefined,
  from: string,
  to: string,
): Holiday[] {
  const code = holidayCountry(country);
  if (!code) return [];
  const out: Holiday[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++)
    for (const [name, rule] of RULES[code]!)
      for (const d of datesOf(rule, y)) {
        const date = d.toString();
        if (date < from || date > to) continue;
        out.push(
          rule.on === "islamic" ? { date, code: name, approximate: true } : { date, code: name },
        );
      }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Why a night is wanted: the holiday behind it, and how strongly it pulls (basis points). */
export interface HolidayNight {
  code: string;
  /** The holiday itself, which may be a day or two after the night. */
  date: string;
  bps: number;
}

/** What a night before a day off, and the turn of the year, are worth before the host's own history speaks. */
const HOLIDAY_BPS = 800;
const LONG_WEEKEND_BPS = 1_200;
const EASTER_BPS = 1_500;
const NEW_YEARS_EVE_BPS = 4_000;
const NEW_YEAR_AROUND_BPS = 1_800;

/**
 * The nights holidays sell: the night before a day off, and every night of the weekend a
 * holiday stretches (a Thursday holiday also sells Friday and Saturday). New Year's Eve and
 * the nights around it are wanted in every country. Keyed by night; the strongest reason wins.
 */
export function holidayNights(
  country: string | null | undefined,
  from: string,
  to: string,
): Map<string, HolidayNight> {
  const out = new Map<string, HolidayNight>();
  const put = (date: LocalDate, h: HolidayNight) => {
    const key = date.toString();
    if (key < from || key > to) return;
    const had = out.get(key);
    if (!had || had.bps < h.bps) out.set(key, h);
  };
  const start = LocalDate.parse(from).minusDays(6).toString();
  const end = LocalDate.parse(to).plusDays(6).toString();
  for (const h of publicHolidays(country, start, end)) {
    const d = LocalDate.parse(h.date);
    const wd = d.dayOfWeek;
    const easter =
      h.code === "easter_sunday" || h.code === "easter_monday" || h.code === "good_friday";
    const night = (offset: number, bps: number) => {
      put(d.plusDays(offset), { code: h.code, date: h.date, bps: easter ? EASTER_BPS : bps });
    };
    night(-1, HOLIDAY_BPS);
    // the weekend it makes longer: Friday to Sunday nights for a Monday holiday, and so on
    if (wd === 1) for (const x of [-3, -2, -1]) night(x, LONG_WEEKEND_BPS);
    else if (wd === 2) for (const x of [-4, -3, -2, -1]) night(x, LONG_WEEKEND_BPS);
    else if (wd === 4) for (const x of [-1, 0, 1, 2]) night(x, LONG_WEEKEND_BPS);
    else if (wd === 5) for (const x of [-1, 0, 1]) night(x, LONG_WEEKEND_BPS);
  }
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    const eve = LocalDate.of(y, 12, 31);
    const nye = { code: "new_years_eve", date: eve.toString() };
    put(eve, { ...nye, bps: NEW_YEARS_EVE_BPS });
    for (const x of [-2, -1, 1]) put(eve.plusDays(x), { ...nye, bps: NEW_YEAR_AROUND_BPS });
  }
  return out;
}

/** A public holiday with the countries, among those asked for, that keep it on that day. */
export interface SharedHoliday extends Holiday {
  countries: string[];
}

/** The holidays above a calendar that shows places in several countries, in date order. */
export function sharedHolidays(
  countries: readonly (string | null)[],
  from: string,
  to: string,
): SharedHoliday[] {
  const known = [
    ...new Set(countries.map((c) => holidayCountry(c)).filter((c): c is string => c !== null)),
  ].sort(byText);
  const out = new Map<string, SharedHoliday>();
  for (const country of known)
    for (const h of publicHolidays(country, from, to)) {
      const key = `${h.date}|${h.code}`;
      const had = out.get(key);
      if (had) had.countries.push(country);
      else out.set(key, { ...h, countries: [country] });
    }
  return [...out.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || b.countries.length - a.countries.length,
  );
}
