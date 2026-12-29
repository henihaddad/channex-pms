import { LocalDate } from "../shared/local-date.js";
import { byText } from "../shared/order.js";
import type { CalendarEntry, CalendarProblem, CalendarRead, EntryKind } from "./types.js";

/** A calendar of stays with more events than this is not a calendar of stays. */
const MAX_EVENTS = 2000;
const MAX_SUMMARY = 120;
/** An event that ends this late takes the night too: some sites write "until 23:59". */
const NIGHT_BEGINS = 23 * 60;

/**
 * Reads the calendar of another site (RFC 5545, and what sites really send). Only whole
 * calendars count: a file that stops in the middle could be missing the stay that matters.
 */
export function readCalendar(
  text: string,
  /** The listing's time zone, today there, and whether this site tells guests from closed nights. */
  at: { timeZone: string; today: string; tellsApart: boolean | null },
): { ok: true; calendar: CalendarRead } | { ok: false; problem: CalendarProblem } {
  const body = text.replace(/^\uFEFF/, "").trim();
  if (!/^BEGIN:VCALENDAR/i.test(body)) return { ok: false, problem: "not_calendar" };
  if (!/END:VCALENDAR$/i.test(body)) return { ok: false, problem: "cut_off" };
  // a long line continues on the next one, which then starts with a blank
  const lines = body
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");

  const left = { ours: 0, repeating: 0, withoutNight: 0, unreadable: 0, tooMany: 0 };
  const toWall = wallClock(at.timeZone);
  const lastDay = `${String(Number(at.today.slice(0, 4)) + 6)}-01-01`;
  const seen = new Set<string>();
  const found: Array<CalendarEntry & { said: "stay" | "closed" | "nothing" }> = [];
  let name: string | null = null;
  let event: Map<string, Property> | null = null;
  /** Parts inside an event (reminders) have dates of their own. */
  let inside = 0;
  let events = 0;

  for (const line of lines) {
    const p = property(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      if (event) inside++;
      else if (p.value.toUpperCase() === "VEVENT") event = new Map();
      continue;
    }
    if (p.name === "END") {
      if (inside > 0) inside--;
      else if (event) {
        if (++events > MAX_EVENTS) left.tooMany++;
        else read(event);
        event = null;
      }
      continue;
    }
    if (event) {
      if (inside === 0 && !event.has(p.name)) event.set(p.name, p);
    } else if (p.name === "X-WR-CALNAME" && !name) name = plain(p.value) || null;
  }

  function read(e: Map<string, Property>): void {
    // cancelled, or marked as free time: the site itself says that nobody is there
    if (e.get("STATUS")?.value.toUpperCase() === "CANCELLED") return;
    if (e.get("TRANSP")?.value.toUpperCase() === "TRANSPARENT") return;
    const nights = nightsOf(e, toWall);
    if (nights === "unreadable") return void left.unreadable++;
    if (nights === "none") return void left.withoutNight++;
    if (nights.to <= at.today || nights.from >= lastDay) return;
    const uid = e.get("UID")?.value ?? "";
    if (/@otabridge$/i.test(uid)) return void left.ours++;
    if (e.has("RRULE") || e.has("RDATE")) left.repeating++;
    const summary = plain(e.get("SUMMARY")?.value ?? "");
    // the same event twice; without an id, two stays of the same nights are two stays
    if (uid) {
      const key = `${uid}|${nights.from}|${nights.to}`;
      if (seen.has(key)) return;
      seen.add(key);
    }
    found.push({
      from: nights.from,
      to: nights.to > lastDay ? lastDay : nights.to,
      kind: "stay",
      summary,
      said: whatItSays(summary),
    });
  }

  // "not available" means closed only on a site that has another word for a guest
  const tellsApart = at.tellsApart ?? found.some((e) => e.said === "stay");
  const kindOf = (said: "stay" | "closed" | "nothing"): EntryKind =>
    said === "stay" ? "stay" : said === "closed" && tellsApart ? "closed" : "taken";
  return {
    ok: true,
    calendar: {
      name,
      left,
      entries: found
        .map(({ said, ...e }) => ({ ...e, kind: kindOf(said) }))
        .sort((a, b) => byText(a.from, b.from) || byText(a.to, b.to)),
    },
  };
}

interface Property {
  name: string;
  params: string;
  value: string;
}

/** `NAME;PARAM="a:b":value`: the value starts at the first colon outside quotes. */
function property(line: string): Property | null {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) {
      const [name = "", ...params] = line.slice(0, i).split(";");
      return {
        name: name.trim().toUpperCase(),
        params: params.join(";").toUpperCase(),
        value: line.slice(i + 1).trim(),
      };
    }
  }
  return null;
}

/** Text as people read it: escapes undone, one line, not longer than a line. */
function plain(value: string): string {
  const text = value
    .replace(/\\[nN]/g, " ")
    .replace(/\\([\\;,])/g, "$1")
    // control and direction characters have no business in a one-line title
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...text];
  return letters.length > MAX_SUMMARY ? `${letters.slice(0, MAX_SUMMARY - 1).join("")}…` : text;
}

interface Wall {
  day: string;
  /** Minutes since midnight, null for a date without a time. */
  minutes: number | null;
}

/** The day and time on the wall at the listing when an instant happens. */
function wallClock(timeZone: string): (instant: Date) => Wall {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (instant) => {
    const p: Record<string, string> = {};
    for (const { type, value } of format.formatToParts(instant)) p[type] = value;
    return {
      day: `${p.year!}-${p.month!}-${p.day!}`,
      minutes: Number(p.hour) * 60 + Number(p.minute),
    };
  };
}

const plus = (day: string, days: number): string => LocalDate.parse(day).plusDays(days).toString();
/** 30 February is not a day, and some sites write one. */
function isDay(day: string): boolean {
  try {
    return LocalDate.parse(day).toString() === day;
  } catch {
    return false;
  }
}

/** `20261107`, `20261107T150000`, `20261107T150000Z`; also with the dashes some sites leave in. */
function moment(p: Property | undefined, toWall: (instant: Date) => Wall): Wall | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2})?(?:\.\d+)?(Z)?)?$/i.exec(
    p?.value ?? "",
  );
  if (!m) return null;
  const day = `${m[1]!}-${m[2]!}-${m[3]!}`;
  if (!isDay(day)) return null;
  if (m[4] === undefined) return { day, minutes: null };
  const [hours, minutes] = [Number(m[4]), Number(m[5])];
  if (hours > 23 || minutes > 59) return null;
  // a time with a zone of its own is the time on the wall there, which is what the host sees
  const utc = m[7] !== undefined || /TZID="?(ETC\/)?(UTC|GMT)"?(;|$)/.test(p?.params ?? "");
  return utc
    ? toWall(new Date(`${day}T${m[4]}:${m[5]!}:00Z`))
    : { day, minutes: hours * 60 + minutes };
}

/** `P3D`, `P1W`, `PT20H`, in minutes. */
function minutesOf(duration: string): number | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/i.exec(duration);
  if (!m) return null;
  const [w, d, h, min] = m.slice(1).map((x) => Number(x ?? 0));
  return ((w! * 7 + d!) * 24 + h!) * 60 + min!;
}

function nightsOf(
  e: Map<string, Property>,
  toWall: (instant: Date) => Wall,
): { from: string; to: string } | "none" | "unreadable" {
  const start = moment(e.get("DTSTART"), toWall);
  if (!start) return "unreadable";
  let end = moment(e.get("DTEND"), toWall);
  if (!end) {
    const stated = e.has("DTEND") ? null : e.get("DURATION")?.value;
    if (stated === null) return "unreadable";
    const minutes = stated === undefined ? 0 : minutesOf(stated);
    if (minutes === null) return "unreadable";
    if (start.minutes === null)
      end = { day: plus(start.day, Math.max(1, Math.ceil(minutes / 1440))), minutes: null };
    else {
      const total = start.minutes + minutes;
      end = { day: plus(start.day, Math.floor(total / 1440)), minutes: total % 1440 };
    }
  }
  if (end.day < start.day) return "unreadable";
  // dates without times: the end is the morning after; the same day twice means that one day
  if (end.minutes === null)
    return { from: start.day, to: end.day === start.day ? plus(start.day, 1) : end.day };
  const to = end.minutes >= NIGHT_BEGINS ? plus(end.day, 1) : end.day;
  return to > start.day ? { from: start.day, to } : "none";
}

/** Words that mean "nobody can book this", in the languages sites write them in. */
const CLOSED_WORDS = [
  "not available",
  "unavailable",
  "closed",
  "blocked",
  "no disponible",
  "cerrado",
  "bloqueado",
  "bloqueada",
  "indisponible",
  "ferme",
  "bloque",
  "nao disponivel",
  "indisponivel",
  "fechado",
  "nicht verfugbar",
  "blockiert",
  "geschlossen",
  "gesperrt",
  "non disponibile",
  "chiuso",
  "bloccato",
  "niet beschikbaar",
  "geblokkeerd",
  "غير متاح",
  "مغلق",
];
/** Words of calendars that only ever share "free" and "busy". */
const SILENT_WORDS = ["busy", "ocupado", "ocupada", "occupe", "beschaftigt", "occupato", "bezet"];

function whatItSays(summary: string): "stay" | "closed" | "nothing" {
  const words = summary
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (words === "" || SILENT_WORDS.includes(words)) return "nothing";
  // whole words: "Blocked" is one, the guest "Blockedel" is not
  const said = ` ${words} `;
  return CLOSED_WORDS.some((w) => said.includes(` ${w} `)) ? "closed" : "stay";
}
