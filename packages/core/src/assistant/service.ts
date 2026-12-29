import type { HouseAnswers, StayFacts } from "../replies/answers.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { changedFigures, strayFigures } from "./figures.js";
import { Mask, type Known } from "./mask.js";
import {
  draftRequest,
  plainAnswer,
  rewriteRequest,
  splitDraft,
  translateRequest,
} from "./prompts.js";
import type {
  AssistantFailure,
  AssistantPort,
  AssistantRequest,
  DraftFacts,
  Rewrite,
  WritingStyle,
} from "./types.js";

/** What a person gets to read, change and send, or why there is nothing. */
export type Written =
  | {
      ok: true;
      text: string;
      /** What the facts did not settle, in the reader's own language. */
      open: string[];
      /** Numbers and details to look at twice: not in the facts, or not the same as before. */
      check: string[];
    }
  | { ok: false; why: AssistantFailure };

/** "pt" → "Portuguese": a model reads a name better than a code. */
export function languageInEnglish(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The stay as plain sentences: what a colleague would be told, with nobody named (spec 09 §9.3a). */
export function stayLines(
  stay: StayFacts,
  o: { today: string; currency: string; house: HouseAnswers },
): string[] {
  const nights = LocalDate.parse(stay.arrivalDate).daysUntil(LocalDate.parse(stay.departureDate));
  const phase: Record<StayFacts["phase"], string> = {
    ahead: "The guest has not arrived yet.",
    today: "The guest arrives today.",
    in_house: "The guest is staying in the house now.",
    over: "The stay is over.",
    no_show: "The guest did not come, and the stay was closed.",
    cancelled: "This booking was cancelled.",
  };
  const price = (minor: number): string => Money.of(minor, o.currency).toString();
  const own = stay.checkIn !== stay.house.checkIn || stay.checkOut !== stay.house.checkOut;
  const ahead = stay.phase === "ahead" || stay.phase === "today";
  return [
    `Today is ${o.today}. ${phase[stay.phase]}`,
    `Stay: ${stay.arrivalDate} to ${stay.departureDate}, ${String(nights)} ${nights === 1 ? "night" : "nights"}, ${String(stay.guests)} ${stay.guests === 1 ? "guest" : "guests"}.`,
    `Check-in from ${stay.checkIn}, check-out until ${stay.checkOut}${own ? ", agreed with this guest" : ""}.`,
    ...(ahead && stay.before.state === "leaving" && stay.before.leavesAt
      ? [
          `On arrival day another guest leaves the room at ${stay.before.leavesAt}; it is cleaned after that.`,
        ]
      : []),
    ...(ahead && stay.before.state === "free" ? ["Nobody is in the room the night before."] : []),
    ...(stay.after.state === "arriving" && stay.after.arrivesAt
      ? [`On departure day the next guest arrives at ${stay.after.arrivesAt}.`]
      : []),
    ...(stay.extraNight
      ? [
          stay.extraNight.free
            ? `One more night after ${stay.departureDate} is free${stay.extraNight.priceMinor === null ? "" : ` and costs ${price(stay.extraNight.priceMinor)}`}.`
            : `One more night after ${stay.departureDate} is not available.`,
        ]
      : []),
    ...(stay.sleeps === null ? [] : [`The room sleeps ${String(stay.sleeps)}.`]),
    ...(stay.channel
      ? [`Booked on ${stay.channel}: changes and cancellations are made there.`]
      : ["Booked directly with the host."]),
    ...Object.entries(o.house).map(([ask, yes]) => `${ask.replace(/_/gu, " ")}: ${yes}.`),
  ];
}

async function ask(
  port: AssistantPort,
  request: AssistantRequest,
): Promise<{ ok: true; text: string } | { ok: false; why: AssistantFailure }> {
  const a = await port.write(request);
  if (a.ok && a.text.trim() === "") return { ok: false, why: "incomplete" };
  return a;
}

/** A reply to what the guest asked, from the facts and nothing else. */
export async function writeDraft(
  port: AssistantPort,
  model: string,
  facts: DraftFacts,
  o: {
    known: Known;
    language: string;
    /** False when nothing the guest wrote gave their language away: then the model reads it. */
    sure?: boolean;
    staffLanguage: string;
    style: WritingStyle;
  },
): Promise<Written> {
  const mask = new Mask(o.known);
  const hide = (s: string): string => mask.hide(s);
  const hidden: DraftFacts = {
    guest: facts.guest.map(hide),
    unseen: facts.unseen,
    guestName: facts.guestName === null ? null : hide(facts.guestName),
    before: facts.before === null ? null : hide(facts.before),
    decided: facts.decided.map(hide),
    guide: facts.guide.map((g) => ({ kind: g.kind, text: hide(g.text) })),
    stay: facts.stay.map(hide),
    propertyName: facts.propertyName,
  };
  const style = { ...o.style, instructions: o.style.instructions && hide(o.style.instructions) };
  const request = draftRequest(hidden, {
    language: languageInEnglish(o.language),
    ...(o.sure === undefined ? {} : { sure: o.sure }),
    staffLanguage: languageInEnglish(o.staffLanguage),
    style,
  });
  const a = await ask(port, { model, ...request });
  if (!a.ok) return a;
  const { text, open } = splitDraft(a.text);
  if (text === "") return { ok: false, why: "incomplete" };
  return {
    ok: true,
    text: mask.restore(text),
    open: open.map((l) => mask.restore(l)),
    check: strayFigures(text, [
      ...hidden.guest,
      ...hidden.decided,
      ...hidden.stay,
      ...hidden.guide.map((g) => g.text),
      hidden.before ?? "",
      hidden.propertyName,
    ]),
  };
}

/** One change to words somebody wrote; every number has to survive it. */
export async function rewriteText(
  port: AssistantPort,
  model: string,
  text: string,
  how: Rewrite,
  o: { known: Known; style: WritingStyle },
): Promise<Written> {
  const mask = new Mask(o.known);
  const hidden = mask.hide(text);
  const style = {
    ...o.style,
    instructions: o.style.instructions && mask.hide(o.style.instructions),
  };
  return checked(mask, hidden, await ask(port, { model, ...rewriteRequest(hidden, how, style) }));
}

export async function translateText(
  port: AssistantPort,
  model: string,
  text: string,
  to: string,
  o: { known: Known },
): Promise<Written> {
  const mask = new Mask(o.known);
  const hidden = mask.hide(text);
  const request = translateRequest(hidden, languageInEnglish(to));
  return checked(mask, hidden, await ask(port, { model, ...request }));
}

function checked(
  mask: Mask,
  hidden: string,
  a: { ok: true; text: string } | { ok: false; why: AssistantFailure },
): Written {
  if (!a.ok) return a;
  const text = plainAnswer(a.text);
  if (text === "") return { ok: false, why: "incomplete" };
  return {
    ok: true,
    text: mask.restore(text),
    open: [],
    check: [...mask.lost(hidden, text), ...changedFigures(hidden, text)],
  };
}
