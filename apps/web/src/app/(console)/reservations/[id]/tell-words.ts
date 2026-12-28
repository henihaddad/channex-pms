import type { ChannelTalk } from "@pms/core";
import type { ChannelReportRow } from "@pms/db";
import { clock, dayInText, dayThere, moment } from "@/lib/format";

/** What `getTranslations("reservations.tell")` and a test can do. */
export type SayTell = (key: string, values?: Record<string, string | number>) => string;

export type Talk = ChannelTalk<ChannelReportRow>;

/** Which channel, about whom, on whose clock and in which language. */
export interface Telling {
  say: SayTell;
  channel: string;
  /** The guest. */
  name: string;
  timezone: string;
  /** The date where the property is. */
  today: string;
  locale: string;
}

/** What a channel knows, a sentence each. */
export interface Note {
  tone: "default" | "info" | "success" | "warning";
  text: string[];
}

const iso = (ms: number): string => new Date(ms).toISOString();
const at = (ms: number, w: Telling): string => moment(iso(ms), w.timezone, w.locale);

/** The last day on which something can still be said. */
export const lastDay = (until: number, w: Pick<Telling, "timezone" | "locale">): string =>
  dayInText(dayThere(new Date(until - 1), w.timezone), w.locale);

/** What stands between the channel and what it should know; null when it does know. */
function unheard(r: ChannelReportRow, w: Telling): Note | null {
  const { say, channel } = w;
  if (r.state === "waiting") {
    const next = r.tryAt ?? r.askedAt;
    const soon = dayThere(new Date(next), w.timezone) === w.today;
    const when = soon ? clock(iso(next), w.timezone, w.locale) : at(next, w);
    return { tone: "info", text: [say("waiting", { channel, when })] };
  }
  if (r.state === "refused")
    return {
      tone: "warning",
      text: [
        say("no", { channel, answer: r.answer ?? "" }),
        say(r.unsure ? "noDoubt" : "byHand", { channel }),
      ],
    };
  return r.state === "late" ? { tone: "warning", text: [say("silent", { channel })] } : null;
}

/** Nobody came: whether the channel knows, and the button that tells it. */
export function noShowNote(
  { last, why, until }: Talk["noShow"],
  w: Telling,
): { note: Note | null; button: "button" | "again" | null } {
  const { say, channel } = w;
  if (last?.state === "told") {
    const text = [
      say("known", { channel, when: at(last.toldAt!, w) }),
      say(last.waivedFees ? "knownFree" : "knownFee"),
      say("ends"),
    ];
    return { note: { tone: "success", text }, button: null };
  }
  if (last) return { note: unheard(last, w), button: why === null ? "again" : null };
  if (why === null)
    return {
      note: { tone: "warning", text: [say("notYet", { channel, day: lastDay(until, w) })] },
      button: "button",
    };
  if (why !== "late") return { note: null, button: null };
  return { note: { tone: "default", text: [say("tooLate", { channel })] }, button: null };
}

/** The card that came with the booking: what the channel does about it, and what can be asked of it. */
export function cardNote(
  c: NonNullable<Talk["card"]>,
  w: Telling,
): {
  note: Note | null;
  report: "card.button" | "card.either" | "again" | null;
  end: "card.end" | "again" | null;
} {
  const another = c.anotherCame ? "card.either" : "again";
  return {
    note: c.end ? endNote(c.end, w) : c.last ? askedNote(c, c.last, w) : null,
    report: c.whyNotReport !== null ? null : c.last ? another : "card.button",
    end: c.whyNotEnd !== null ? null : c.end ? "again" : "card.end",
  };
}

const endNote = (end: ChannelReportRow, w: Telling): Note | null =>
  end.state === "told"
    ? { tone: "success", text: [w.say("card.ending", { channel: w.channel })] }
    : unheard(end, w);

function askedNote(c: NonNullable<Talk["card"]>, last: ChannelReportRow, w: Telling): Note | null {
  if (last.state !== "told") return unheard(last, w);
  const { say, channel, name } = w;
  if (c.anotherCame)
    return { tone: "default", text: [say("card.came", { when: at(c.givenAt, w) })] };
  const until = at(last.otherCardBy ?? last.toldAt!, w);
  return c.whyNotEnd === "guests_turn"
    ? {
        tone: "info",
        text: [say("card.asked", { channel, name, when: at(last.toldAt!, w), until })],
      }
    : { tone: "warning", text: [say("card.none", { until })] };
}
