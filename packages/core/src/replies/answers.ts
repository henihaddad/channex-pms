import { guideSectionSpec, sectionSensitive, sectionWritten } from "../guides/service.js";
import type { GuideSection, GuideSectionKind, PropertyGuide } from "../guides/types.js";
import type { DoorCode } from "../operations/way-in.js";
import type { StayStands } from "../reservations/front-office.js";
import { afterMidnight } from "../reservations/told.js";
import type { ProblemKind } from "../triage/phrases.js";
import type { Ask, AskKind, GuideAsk, Triage } from "../triage/types.js";
import { sectionText } from "./service.js";
import type { ReplyPhrases } from "./types.js";

/**
 * Answers to what a guest asked (spec 09 §9.2a), with the facts beside them: who sleeps in the
 * room the night before, when the next guest arrives, whether the extra night is free and what it
 * costs. Each answer is one press and becomes one paragraph of the reply, in the guest's language.
 *
 * Persona: `guest_services` and `property_manager`, who today look each of these up in another tab.
 */

/** Yes-or-no questions with the same answer for every guest of a property. */
export const HOUSE_ASKS = ["pets", "breakfast", "children", "luggage"] as const;
export type HouseAsk = (typeof HOUSE_ASKS)[number];
export type HouseAnswers = Partial<Record<HouseAsk, "yes" | "no">>;
export const isHouseAsk = (k: string): k is HouseAsk =>
  (HOUSE_ASKS as readonly string[]).includes(k);

/** What the calendar and the booking know. Everything here is a fact, never a guess. */
export interface StayFacts {
  arrivalDate: string;
  departureDate: string;
  /** This guest's hours: agreed with them, or the house times. */
  checkIn: string;
  checkOut: string;
  house: { checkIn: string; checkOut: string };
  /** When they come, as far as anybody has said ("HH:MM"). */
  expected?: string | null;
  /** The night before arrival in their room: empty, someone who leaves that morning, blocked, or no room yet. */
  before: { state: "free" | "leaving" | "blocked" | "unknown"; leavesAt?: string };
  /** The day they leave: nobody arrives, someone does, the room is blocked, or no room yet. */
  after: { state: "free" | "arriving" | "blocked" | "unknown"; arrivesAt?: string };
  /** The night after their last one: free and its price, or taken. */
  /** `preparation`: nobody is in the room, but the host keeps that night free before the next stay. */
  extraNight: {
    free: boolean;
    priceMinor: number | null;
    reason?: "taken" | "closed" | "preparation";
  } | null;
  guests: number;
  /** People the room sleeps, when the room type says so. */
  sleeps: number | null;
  /** `no_show` and `cancelled`: the stay is off, and nothing of the place is told any more. */
  phase: StayStands;
  /** The channel's name when the stay was sold there, `null` for a direct booking. */
  channel: string | null;
}

/** Minutes between a guest leaving and the room being ready: a clean and the way there. */
export const TURNAROUND_MINUTES = 150;

/** Phrases the caller writes in the guest's language; core holds no copy. */
export type AnswerPhrase =
  | "early_yes"
  | "early_from"
  | "early_no"
  | "arrival_ok"
  | "late_yes"
  | "late_no_arrival"
  | "late_no"
  | "night_yes_direct"
  | "night_yes_channel"
  | "night_no"
  | "guest_yes"
  | "guest_no"
  | "dates_channel"
  | "dates_direct"
  | "cancel_channel"
  | "pets_yes"
  | "pets_no"
  | "breakfast_yes"
  | "breakfast_no"
  | "children_yes"
  | "children_no"
  | "luggage_yes"
  | "luggage_no"
  | "invoice_details"
  | "lost_look"
  | "problem_now"
  | "problem_seen"
  | "problem_try"
  | "your_code"
  | "code_again"
  | "way_later"
  | "hours_in"
  | "hours_out"
  | "address_is"
  | "will_answer";

export interface PhraseParams {
  time?: string;
  /** A night or a day, "YYYY-MM-DD". */
  date?: string;
  priceMinor?: number;
  n?: number;
  channel?: string;
  /** What opens the doors of this guest. */
  codes?: readonly DoorCode[];
  address?: string;
}

/** Why an answer is possible or not, for the person deciding; the caller has the words. */
export type AnswerFact =
  | "room_free_before"
  | "leaving_that_morning"
  | "blocked_before"
  | "blocked_after"
  | "no_room_yet"
  | "within_hours"
  | "already_agreed"
  | "stay_started"
  | "stay_over"
  | "stay_no_show"
  | "stay_cancelled"
  | "nobody_arrives"
  | "arriving_that_day"
  | "night_free"
  | "night_taken"
  | "night_closed"
  | "night_preparation"
  | "sleeps"
  | "too_many"
  | "sleeps_unknown"
  | "house_answer"
  | "house_unknown"
  | "in_guide"
  | "in_guide_locked"
  | "not_in_guide"
  | "door_code"
  | "let_in"
  | "way_in_early"
  | "code_not_set"
  | "hours_in"
  | "hours_out"
  | "the_address"
  | "no_address"
  | "changed_on_channel"
  | "changed_here"
  | "needs_you"
  | "needs_details"
  | "problem"
  | "problem_guide";

export interface AnswerOption {
  key: "yes" | "earliest" | "no" | "guide" | "reply";
  /** Chosen for the draft before anyone presses anything. */
  recommended: boolean;
  phrase?: AnswerPhrase;
  params?: PhraseParams;
  /** The manager's own words; a phrase beside them introduces them. */
  text?: string;
  /** Where those words stand. */
  quotes?: ReadonlyArray<"guide" | "way_in">;
  /** Hours to put on the booking once the reply goes out. */
  agree?: { checkIn?: string; checkOut?: string };
  /** When the guest says they come, which nobody knew: noted beside the hours (spec 05 BK-12). */
  expect?: string;
  /** An answer that holds for every guest of this property. */
  remember?: { ask: HouseAsk; answer: "yes" | "no" };
}

export interface AnswerCard {
  ask: Ask;
  /** `ready`: answered from what we know. `choose`: a person decides. `look`: it takes more than words. */
  state: "ready" | "choose" | "look";
  fact: AnswerFact;
  params: PhraseParams;
  options: AnswerOption[];
  /** True when no decision is involved: the only kind of card that may be sent without a person. */
  automatic: boolean;
}

/** The way in, as far as this guest may be told of it by now (spec 08 §8.4a, GUIDE-2). */
export type WayInFact =
  /**
   * The codes of their doors, none where somebody lets them in, and what the host says beside.
   * `covered`: whoever reads along may not see them, so no answer is written with them.
   */
  | { state: "open"; codes: readonly DoorCode[]; note: string | null; covered?: boolean }
  /** It is too early for it. */
  | { state: "early" }
  /** It is time, and the door does not know their code. */
  | { state: "not_set" };

export interface AnswerInput {
  asks: readonly Ask[];
  stay: StayFacts | null;
  guide: PropertyGuide | null;
  /** Whether held-back sections (the Wi-Fi password, the way in) may be told yet (GUIDE-2). */
  accessOpen: boolean;
  /** Null where nobody has said how guests get in, and for whoever has no stay. */
  wayIn: WayInFact | null;
  /** Of the place, in one line as the guest reads it; null while nobody has written it down. */
  address: string | null;
  house: HouseAnswers;
  phrases: ReplyPhrases;
}

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (m: number): string => {
  // a quarter of an hour is as exact as a promise about cleaning gets
  const r = Math.min(23 * 60 + 45, Math.ceil(Math.max(0, m) / 15) * 15);
  return `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
};

const card = (
  ask: Ask,
  state: AnswerCard["state"],
  fact: AnswerFact,
  options: AnswerOption[],
  params: PhraseParams = {},
  automatic = false,
): AnswerCard => ({ ask, state, fact, params, options, automatic });

/** An earlier arrival: is the room empty the night before, and if not, when can it be ready? */
function earlyArrival(ask: Ask, s: StayFacts): AnswerCard {
  if (s.phase === "in_house") return card(ask, "look", "stay_started", []);
  if (s.phase === "over") return card(ask, "look", "stay_over", []);
  const wanted = ask.time ?? null;
  const comes = wanted !== null && !ask.landing && wanted !== s.expected ? { expect: wanted } : {};
  // "we will be there at half past midnight" is long after check-in opens, not before
  const night = wanted !== null && ask.kind === "arrival_time" && afterMidnight(wanted);
  // "can we come at 16:00?" is within the house hours: nothing to decide
  if (wanted !== null && (night || minutes(wanted) >= minutes(s.checkIn)))
    return card(
      ask,
      "ready",
      s.checkIn === s.house.checkIn ? "within_hours" : "already_agreed",
      [
        {
          key: "reply",
          recommended: true,
          phrase: "arrival_ok",
          params: { time: s.checkIn },
          ...comes,
        },
      ],
      { time: s.checkIn },
      // somebody may have to be up for a guest who comes in the night: a person reads that one
      !night,
    );
  const no: AnswerOption = {
    key: "no",
    recommended: false,
    phrase: "early_no",
    params: { time: s.checkIn },
  };
  const yes = (time: string, recommended: boolean, phrase: AnswerPhrase = "early_yes") =>
    ({
      key: phrase === "early_from" ? "earliest" : "yes",
      recommended,
      phrase,
      params: { time },
      agree: { checkIn: time },
      ...(time === wanted ? comes : {}),
    }) satisfies AnswerOption;
  if (s.before.state === "free") {
    // nobody named an hour: offer noon, or the house time when that is earlier
    const time = wanted ?? hhmm(Math.min(12 * 60, minutes(s.checkIn)));
    return card(ask, "choose", "room_free_before", [yes(time, true), no], { time });
  }
  if (s.before.state !== "leaving")
    return card(
      ask,
      "choose",
      s.before.state === "blocked" ? "blocked_before" : "no_room_yet",
      [yes(wanted ?? hhmm(Math.min(12 * 60, minutes(s.checkIn))), false), no],
      wanted ? { time: wanted } : {},
    );
  const ready = hhmm(minutes(s.before.leavesAt ?? s.house.checkOut) + TURNAROUND_MINUTES);
  const params = { time: s.before.leavesAt ?? s.house.checkOut };
  if (wanted !== null && minutes(wanted) >= minutes(ready))
    return card(ask, "choose", "leaving_that_morning", [yes(wanted, true), no], params);
  // too early for the clean: the honest offer is the first hour that works, if there is one
  if (minutes(ready) < minutes(s.checkIn))
    return card(
      ask,
      "choose",
      "leaving_that_morning",
      [yes(ready, true, "early_from"), no],
      params,
    );
  return card(
    ask,
    "choose",
    "leaving_that_morning",
    [{ ...no, recommended: true }, ...(wanted ? [yes(wanted, false)] : [])],
    params,
  );
}

/** A later departure: does anyone arrive that day, and how long does the clean leave? */
function lateDeparture(ask: Ask, s: StayFacts): AnswerCard {
  if (s.phase === "over") return card(ask, "look", "stay_over", []);
  const wanted = ask.time ?? null;
  const reply = (time: string): AnswerOption => ({
    key: "reply",
    recommended: true,
    phrase: "late_yes",
    params: { time },
  });
  if (wanted !== null && minutes(wanted) <= minutes(s.checkOut))
    return card(
      ask,
      "ready",
      s.checkOut === s.house.checkOut ? "within_hours" : "already_agreed",
      [reply(s.checkOut)],
      { time: s.checkOut },
      true,
    );
  const yes = (time: string, recommended: boolean): AnswerOption => ({
    key: "yes",
    recommended,
    phrase: "late_yes",
    params: { time },
    agree: { checkOut: time },
  });
  const free = wanted ?? hhmm(Math.max(13 * 60, minutes(s.checkOut) + 120));
  if (s.after.state === "arriving") {
    const latest = minutes(s.after.arrivesAt ?? s.house.checkIn) - TURNAROUND_MINUTES;
    const fits = minutes(free) <= latest;
    const no: AnswerOption = {
      key: "no",
      recommended: !fits,
      phrase: "late_no_arrival",
      params: { time: s.checkOut },
    };
    const params = { time: s.after.arrivesAt ?? s.house.checkIn };
    return card(
      ask,
      "choose",
      "arriving_that_day",
      fits ? [yes(free, true), no] : [no, yes(free, false)],
      params,
    );
  }
  const no: AnswerOption = {
    key: "no",
    recommended: false,
    phrase: "late_no",
    params: { time: s.checkOut },
  };
  return card(
    ask,
    "choose",
    s.after.state === "free"
      ? "nobody_arrives"
      : s.after.state === "blocked"
        ? "blocked_after"
        : "no_room_yet",
    [yes(free, s.after.state === "free"), no],
    s.after.state === "free" ? { time: free } : {},
  );
}

/** "What time is check-in?", "By when do we leave?": the hours of this stay, agreed ones included. */
function stayHour(ask: Ask, s: StayFacts, end: "hours_in" | "hours_out"): AnswerCard {
  if (s.phase === "over") return card(ask, "look", "stay_over", []);
  if (end === "hours_in" && s.phase === "in_house") return card(ask, "look", "stay_started", []);
  const [time, usual] =
    end === "hours_in" ? [s.checkIn, s.house.checkIn] : [s.checkOut, s.house.checkOut];
  return card(
    ask,
    "ready",
    time === usual ? end : "already_agreed",
    [{ key: "reply", recommended: true, phrase: end, params: { time } }],
    { time },
    true,
  );
}

/** Whoever is coming to stay is told where to. */
function whereItIs(ask: Ask, address: string | null): AnswerCard {
  if (address === null) return card(ask, "look", "no_address", [seen()]);
  return card(
    ask,
    "ready",
    "the_address",
    [{ key: "reply", recommended: true, phrase: "address_is", params: { address } }],
    {},
    true,
  );
}

function extraNight(ask: Ask, s: StayFacts): AnswerCard {
  if (s.phase === "over" || !s.extraNight) return card(ask, "look", "needs_you", [seen()]);
  const date = s.departureDate;
  const no: AnswerOption = { key: "no", recommended: false, phrase: "night_no", params: { date } };
  const price = s.extraNight.priceMinor !== null ? { priceMinor: s.extraNight.priceMinor } : {};
  const yes: AnswerOption =
    s.channel === null
      ? {
          key: "yes",
          // without a price there is nothing honest to promise yet
          recommended: s.extraNight.priceMinor !== null,
          phrase: "night_yes_direct",
          params: { date, ...price },
        }
      : {
          key: "yes",
          recommended: true,
          phrase: "night_yes_channel",
          params: { date, channel: s.channel },
        };
  if (!s.extraNight.free) {
    const kept = s.extraNight.reason === "preparation";
    return card(
      ask,
      "choose",
      kept
        ? "night_preparation"
        : s.extraNight.reason === "closed"
          ? "night_closed"
          : "night_taken",
      // the host may give up their own free night; a night with a guest in it is not theirs to give
      [{ ...no, recommended: true }, ...(kept ? [{ ...yes, recommended: false }] : [])],
      { date },
    );
  }
  return card(ask, "choose", "night_free", [yes, no], { date, ...price });
}

function extraGuest(ask: Ask, s: StayFacts): AnswerCard {
  if (s.sleeps === null)
    return card(ask, "choose", "sleeps_unknown", [
      { key: "yes", recommended: false, phrase: "guest_yes", params: { n: s.guests + 1 } },
      { key: "no", recommended: false, phrase: "guest_no", params: { n: s.guests } },
    ]);
  const fits = s.guests + 1 <= s.sleeps;
  const params = { n: s.sleeps };
  const yes: AnswerOption = { key: "yes", recommended: fits, phrase: "guest_yes", params };
  const no: AnswerOption = { key: "no", recommended: !fits, phrase: "guest_no", params };
  return card(ask, "choose", fits ? "sleeps" : "too_many", fits ? [yes, no] : [no], params);
}

const seen = (): AnswerOption => ({ key: "reply", recommended: false, phrase: "will_answer" });

function houseAnswer(ask: Ask, kind: HouseAsk, house: HouseAnswers): AnswerCard {
  const known = house[kind];
  const option = (answer: "yes" | "no"): AnswerOption => ({
    key: answer,
    recommended: known === answer,
    phrase: `${kind}_${answer}`,
    remember: { ask: kind, answer },
  });
  return card(
    ask,
    known ? "ready" : "choose",
    known ? "house_answer" : "house_unknown",
    known === "no" ? [option("no"), option("yes")] : [option("yes"), option("no")],
    {},
    known !== undefined,
  );
}

const written = (kind: GuideAsk, input: AnswerInput): GuideSection | undefined =>
  (input.guide?.sections ?? []).find(
    (s: GuideSection) => s.kind === (kind as GuideSectionKind) && sectionWritten(s),
  );

function fromGuide(ask: Ask, kind: GuideAsk, input: AnswerInput): AnswerCard {
  const section = written(kind, input);
  if (!section || guideSectionSpec(kind) === null)
    return card(ask, "look", "not_in_guide", [seen()]);
  const locked = sectionSensitive(section) && !input.accessOpen;
  return card(
    ask,
    locked ? "choose" : "ready",
    locked ? "in_guide_locked" : "in_guide",
    [
      {
        key: "guide",
        recommended: !locked,
        text: sectionText(section, input.phrases),
        quotes: ["guide"],
      },
    ],
    {},
    !locked,
  );
}

/** What the host says of the way in: beside the code, then in the guide's part about the arrival. */
function saidOfTheWayIn(
  note: string | null,
  input: AnswerInput,
): Pick<AnswerOption, "text" | "quotes"> {
  const section = written("arrival", input);
  const tell = section !== undefined && (!sectionSensitive(section) || input.accessOpen);
  const said = [
    ...(note?.trim() ? [{ from: "way_in" as const, text: note.trim() }] : []),
    ...(tell ? [{ from: "guide" as const, text: sectionText(section, input.phrases) }] : []),
  ];
  return said.length === 0
    ? {}
    : { text: said.map((s) => s.text).join("\n\n"), quotes: said.map((s) => s.from) };
}

/**
 * "How do we get in?", "What was the code again?": the codes of this guest's doors with what the
 * host says beside them, from the hour they may know them. Before that, what the guide says openly
 * of the way there, or that they will hear in time.
 */
function howToGetIn(ask: Ask, input: AnswerInput): AnswerCard {
  const way = input.wayIn;
  if (way === null) return fromGuide(ask, "arrival", input);
  if (way.state === "not_set") return card(ask, "look", "code_not_set", [seen()]);
  if (way.state === "early") {
    const there = fromGuide(ask, "arrival", input);
    if (there.automatic) return there;
    return card(ask, "choose", "way_in_early", [
      { key: "reply", recommended: true, phrase: "way_later" },
      ...there.options.filter((o) => o.key === "guide"),
    ]);
  }
  const { codes } = way;
  if (way.covered)
    return card(ask, "look", codes.length === 0 ? "let_in" : "door_code", [seen()], { codes });
  const said = saidOfTheWayIn(way.note, input);
  if (codes.length === 0 && said.text === undefined) return card(ask, "look", "let_in", [seen()]);
  return card(
    ask,
    "ready",
    codes.length === 0 ? "let_in" : "door_code",
    [
      {
        key: "guide",
        recommended: true,
        ...(codes.length === 0 ? {} : { phrase: "your_code", params: { codes } }),
        ...said,
      },
    ],
    codes.length === 0 ? {} : { codes },
    true,
  );
}

/** Somebody stands outside: a person writes to them first, with their code at hand. */
function outside(ask: Ask, input: AnswerInput, way: WayInFact): AnswerCard {
  const come: AnswerOption = { key: "reply", recommended: true, phrase: "problem_now" };
  if (way.state !== "open") return card(ask, "look", "code_not_set", [come]);
  const { codes } = way;
  if (way.covered)
    return card(ask, "look", codes.length === 0 ? "let_in" : "door_code", [come], { codes });
  const said = saidOfTheWayIn(way.note, input);
  if (codes.length > 0)
    return card(
      ask,
      "look",
      "door_code",
      [
        come,
        { key: "guide", recommended: false, phrase: "code_again", params: { codes }, ...said },
      ],
      { codes },
    );
  return card(ask, "look", "let_in", [
    come,
    ...(said.text === undefined
      ? []
      : [{ key: "guide" as const, recommended: false, phrase: "problem_try" as const, ...said }]),
  ]);
}

/** The part of the guide that may already hold the fix for what a guest reports. */
const SELF_HELP: Partial<Record<ProblemKind, GuideAsk>> = {
  hot_water: "heating",
  heating: "heating",
  internet: "wifi",
  locked_out: "arrival",
};

/**
 * Something is wrong: say that somebody is coming, or first what the guide says to try. A boiler
 * reset is worth a minute; a guest in front of a locked door hears from a person first.
 */
function somethingWrong(ask: Ask, input: AnswerInput): AnswerCard {
  const lockedOut = ask.problem === "locked_out";
  if (lockedOut && input.wayIn !== null && input.wayIn.state !== "early")
    return outside(ask, input, input.wayIn);
  const kind = ask.problem ? SELF_HELP[ask.problem] : undefined;
  const section = (input.guide?.sections ?? []).find(
    (s: GuideSection) => s.kind === kind && s.body.trim() !== "",
  );
  const help = section !== undefined && (!sectionSensitive(section) || input.accessOpen);
  const come: AnswerOption = {
    key: "reply",
    recommended: !help || lockedOut,
    phrase:
      lockedOut || ask.problem === "power" || ask.problem === "water"
        ? "problem_now"
        : "problem_seen",
  };
  if (!help) return card(ask, "look", "problem", [come]);
  const first: AnswerOption = {
    key: "guide",
    recommended: !lockedOut,
    phrase: "problem_try",
    text: sectionText(section, input.phrases),
    quotes: ["guide"],
  };
  return card(ask, "look", "problem_guide", lockedOut ? [come, first] : [first, come]);
}

const GUIDE_KINDS: ReadonlySet<AskKind> = new Set<AskKind>([
  "wifi",
  "arrival",
  "departure",
  "parking",
  "house_rules",
  "amenities",
  "heating",
  "local_tips",
]);

/** What only somebody who is coming to stay is told, or agrees with the host. */
const FOR_THE_STAY: ReadonlySet<AskKind> = new Set<AskKind>([
  ...GUIDE_KINDS,
  "early_checkin",
  "arrival_time",
  "late_checkout",
  "extra_night",
  "hours_in",
  "hours_out",
  "address",
]);

/** Why a stay is off, when it is. */
const OFF: Partial<Record<StayFacts["phase"], AnswerFact>> = {
  no_show: "stay_no_show",
  cancelled: "stay_cancelled",
};

/** One card per thing the guest asked, in the order of the triage: what cannot wait stands first. */
export function answerAsks(input: AnswerInput): AnswerCard[] {
  const s = input.stay;
  // "how much would that be?" beside "can we stay a night longer?": the night's answer has the price
  const priced = s?.extraNight?.free === true && s.extraNight.priceMinor !== null;
  const asks = input.asks.filter(
    (a) => a.kind !== "price" || !priced || !input.asks.some((o) => o.kind === "extra_night"),
  );
  const off = s === null ? undefined : OFF[s.phase];
  return asks.map((ask): AnswerCard => {
    const kind = ask.kind;
    // a booking that is off opens no door: the person reading knows it before they write
    if (off !== undefined && FOR_THE_STAY.has(kind)) return card(ask, "look", off, [seen()]);
    if (off !== undefined && ask.problem === "locked_out")
      return card(ask, "look", off, [{ key: "reply", recommended: true, phrase: "problem_now" }]);
    if (kind === "problem") return somethingWrong(ask, input);
    if (isHouseAsk(kind)) return houseAnswer(ask, kind, input.house);
    if (kind === "arrival") return howToGetIn(ask, input);
    if (GUIDE_KINDS.has(kind)) return fromGuide(ask, kind as GuideAsk, input);
    if (kind === "invoice")
      return card(ask, "ready", "needs_details", [
        { key: "reply", recommended: true, phrase: "invoice_details" },
      ]);
    if (kind === "lost_item")
      return card(ask, "look", "needs_you", [
        { key: "reply", recommended: true, phrase: "lost_look" },
      ]);
    if (s === null) return card(ask, "look", "needs_you", [seen()]);
    switch (kind) {
      case "early_checkin":
      case "arrival_time":
        return earlyArrival(ask, s);
      case "late_checkout":
        return lateDeparture(ask, s);
      case "hours_in":
      case "hours_out":
        return stayHour(ask, s, kind);
      case "address":
        return whereItIs(ask, input.address);
      case "extra_night":
        return extraNight(ask, s);
      case "extra_guest":
        return extraGuest(ask, s);
      case "change_dates":
        return s.channel === null
          ? card(ask, "look", "changed_here", [
              { key: "reply", recommended: true, phrase: "dates_direct" },
            ])
          : card(
              ask,
              "look",
              "changed_on_channel",
              [
                {
                  key: "reply",
                  recommended: true,
                  phrase: "dates_channel",
                  params: { channel: s.channel },
                },
              ],
              { channel: s.channel },
            );
      case "cancel":
        return s.channel === null
          ? card(ask, "look", "needs_you", [seen()])
          : card(
              ask,
              "look",
              "changed_on_channel",
              [
                {
                  key: "reply",
                  recommended: false,
                  phrase: "cancel_channel",
                  params: { channel: s.channel },
                },
              ],
              { channel: s.channel },
            );
      default:
        // money, a discount, other dates: a person decides, and can say they have seen it
        return card(ask, "look", "needs_you", [seen()]);
    }
  });
}

/**
 * Whether a reply made of these cards may go out without a person (spec 09 §9.2a): everything
 * asked is answered by the guide, the house hours or an answer the manager already gave, the
 * guest is not upset, nothing is broken, and they sent no photo that says what no word does. One
 * doubt is enough to leave it to a person.
 */
export function mayAnswerAlone(
  cards: readonly AnswerCard[],
  t: Pick<Triage, "mood" | "urgency" | "files">,
): boolean {
  return (
    cards.length > 0 &&
    cards.length <= 3 &&
    !t.files &&
    t.mood !== "upset" &&
    t.urgency === "normal" &&
    cards.every((c) => c.automatic && c.state === "ready" && c.options.some((o) => o.recommended))
  );
}

/**
 * The reply made of the chosen answers: a greeting, a paragraph each, a closing. Nothing chosen,
 * nothing written. After bad news or a question, "let me know if you need anything else" would
 * sound like nobody had listened, so it is left out.
 */
export function composeAnswers(
  paragraphs: readonly string[],
  glue: { greeting: string; closing: string },
  o: { problem?: boolean } = {},
): string {
  const said = [...new Set(paragraphs.map((p) => p.trim()).filter((p) => p !== ""))];
  if (said.length === 0) return "";
  const last = said[said.length - 1] ?? "";
  const close = !o.problem && !/[?؟]$/.test(last) && glue.closing !== "";
  return [glue.greeting, ...said, ...(close ? [glue.closing] : [])].join("\n\n");
}
