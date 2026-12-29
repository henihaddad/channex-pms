import { latinDigits } from "../shared/digits.js";
import { LANDING } from "./phrases.js";
import { padded } from "./notation.js";

/** A time of day in what a guest writes. */

const pad2 = (n: number): string => String(n).padStart(2, "0");
const at = (h: number, m: number): string | null =>
  h >= 0 && h <= 23 && m >= 0 && m <= 59 ? `${pad2(h)}:${pad2(m)}` : null;

const NOON_WORDS =
  "noon|midday|midi|mediodía|mediodia|meio-dia|meio dia|mezzogiorno|mittags?|الظهر|ظهرا";
const NOON = new RegExp(`(?<!\\p{L})(?:${NOON_WORDS})(?!\\p{L})`, "u");
const MIDNIGHT =
  /(?<!\p{L})(midnight|minuit|medianoche|meia-noite|meia noite|mezzanotte|mitternacht|middernacht|منتصف الليل)(?!\p{L})/u;
const AFTERNOON = /(?<!\p{L})(après-midi|apres-midi|après midi|apres midi)(?!\p{L})/gu;

/** "At eight in the evening", "8h du soir": which half of the day a small hour belongs to. */
const LATE_IN_THE_DAY =
  /(?<!\p{L})(in the (?:afternoon|evening)|at night|tonight|this evening|du soir|ce soir|de la (?:tarde|noche)|esta (?:tarde|noche)|da (?:tarde|noite)|esta noite|di sera|della sera|stasera|del pomeriggio|abends?|nachmittags?|'s avonds|’s avonds|vanavond|'s middags|’s middags|مساء|ليلا)(?!\p{L})/u;
const EARLY_IN_THE_DAY =
  /(?<!\p{L})(in the morning|du matin|de la (?:mañana|madrugada)|da (?:manhã|madrugada)|del mattino|di mattina|di notte|morgens|nachts|'s ochtends|’s ochtends|'s morgens|’s morgens|'s nachts|’s nachts|صباحا|فجرا)(?!\p{L})/u;

const CLOCK = /(?<![\d.,/-])(\d{1,2})\s?[:h.]\s?([0-5]\d)(?:\s*(am|pm|a\.m\.?|p\.m\.?))?(?![\d/])/u;
const HALF = /(?<![\d.,/-])(\d{1,2})\s*(am|pm|a\.m\.?|p\.m\.?)(?!\p{L})/u;
/** "13h", "13 uhr", "15 heures", "8 o'clock". */
const HOUR = /(?<![\d.,/-])(\d{1,2})\s*(?:h|uhr|uur|heures?|horas?|ore|o['’]?\s?clock)(?!\p{L})/u;
/** "a las 13", "alle 13", "às 13", "at 1", "om 13": not "at 2 nights" and not "at 100 euros". */
const BARE =
  /(?<!\p{L})(?:at|around|by|before|until|till|vers|à|avant|a las|sobre las|antes de las|às|as|pelas|antes das|alle|verso le|prima delle|um|gegen|vor|om|rond|voor|الساعة|الساعه)\s+(\d{1,2})(?![\d:.h%€/-]|\s*(?:%|€|\$|night|nuit|noche|noite|nott|nacht|nächt|person|people|adult|guest|day|tag|jour|dia|día|giorn|dag|euro|eur))/u;

/**
 * A time of day in a sentence: "13h", "1 pm", "13:30", "um 14 Uhr", "alle 15", "midnight". A bare
 * small hour is one of the afternoon: guests who ask to arrive "at 1" do not mean the night.
 */
export function readTime(sentence: string): string | null {
  const text = latinDigits(sentence.toLowerCase().normalize("NFKC"));
  const late = LATE_IN_THE_DAY.test(text);
  const early = !late && EARLY_IN_THE_DAY.test(text);
  const clock = CLOCK.exec(text);
  if (clock) {
    const pm = clock[3]?.startsWith("p") ?? late;
    const am = clock[3]?.startsWith("a") ?? false;
    const h = Number(clock[1]);
    return at(pm && h < 12 ? h + 12 : am && h === 12 ? 0 : h, Number(clock[2]));
  }
  const half = HALF.exec(text);
  if (half) {
    const h = Number(half[1]);
    return at(half[2]!.startsWith("p") ? (h < 12 ? h + 12 : h) : h === 12 ? 0 : h, 0);
  }
  if (NOON.test(text.replace(AFTERNOON, " "))) return "12:00";
  if (MIDNIGHT.test(text)) return "00:00";
  const bare = HOUR.exec(text) ?? BARE.exec(text);
  if (!bare) return null;
  const h = Number(bare[1]);
  return at(h < 12 && (late || (h >= 1 && h <= 7 && !early)) ? h + 12 : h, 0);
}

/** Before the hour, not at it: "before 3 pm", "avant 15h", "vor 15 Uhr"; but not "vor 3 Tagen". */
const AHEAD_OF = new RegExp(
  `(?<!\\p{L})(?:before|earlier than|prior to|avant|antes de(?: las| el)?|antes das|antes do|prima delle|prima di|vor|voor|قبل(?: الساعة| الساعه)?)\\s+(?:(\\d{1,2})|(?:${NOON_WORDS})(?!\\p{L}))`,
  "u",
);

function isAheadOf(sentence: string, time: string): boolean {
  const m = AHEAD_OF.exec(latinDigits(sentence.toLowerCase().normalize("NFKC")));
  if (!m) return false;
  return Number(m[1] ?? 12) % 12 === Number(time.slice(0, 2)) % 12;
}

/** Where a sentence that names two hours is cut: "we land at 21:15, so we should be there at 22:30". */
const JOINTS =
  /[,;–—]\s|\s-\s|\s(?:and|so|then|et|donc|puis|alors|y|e|entonces|luego|então|entao|quindi|poi|und|also|dann|en|dus|ثم)\s/u;

export interface HourSaid {
  time?: string;
  /** Of their plane or train. */
  landing?: true;
  /** They mean earlier than that. */
  before?: true;
}

/** The hour a sentence names, and what it is the hour of: the door's where both are named. */
export function hourSaid(sentence: string): HourSaid {
  const time = readTime(sentence);
  if (time === null) return {};
  if (LANDING.in(padded(sentence))) {
    const parts = sentence.split(JOINTS).map((part) => ({
      time: readTime(part),
      landing: LANDING.in(padded(part)),
    }));
    const door = parts.find((p) => p.time !== null && !p.landing);
    return door ? { time: door.time! } : { time, landing: true };
  }
  return isAheadOf(sentence, time) ? { time, before: true } : { time };
}
