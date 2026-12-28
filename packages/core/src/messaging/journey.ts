import { firstAfter, localTime, type Hours } from "../shared/zone-time.js";
import { channelCapabilities } from "./capabilities.js";
import {
  isNotYet,
  momentOf,
  occasionOf,
  type JourneyStay,
  type Moment,
  type NotForThem,
  type NotYet,
} from "./moments.js";
import type { AutomationRule, AutomationTrigger } from "./types.js";

/**
 * What happens to one automatic message of one guest right now (spec 09 §9.5, AUTO-1 to AUTO-11).
 * The worker that sends, the page that shows a guest's journey and the trial run on real bookings
 * all ask here, so the page can never promise what the worker will not do.
 */

const MINUTE = 60_000;

/**
 * What a guest cannot do without: how to find the place, the door code, when to leave. It is never
 * dropped by a limit and never waits behind a question. The rest is friendliness, and so is an
 * offer of one more night, whenever it is made.
 */
const NEEDED: ReadonlySet<AutomationTrigger> = new Set([
  "booking_confirmed",
  "before_arrival",
  "access_window",
  "place_ready",
  "checked_in",
  "checkout_day",
  "booking_cancelled",
]);
export const isNeeded = (rule: Pick<AutomationRule, "trigger" | "conditions">): boolean =>
  NEEDED.has(rule.trigger) && !rule.conditions?.freeBefore && !rule.conditions?.freeAfter;

/** AUTO-2: friendly messages only. One a day, four a stay. */
export const FRIENDLY_A_DAY = 1;
export const FRIENDLY_A_STAY = 4;

/** A message that goes out later than it was meant to does not wake anybody. */
const LATE_MS = 30 * MINUTE;
const NIGHT: Hours = { from: "21:00", to: "08:00" };

/** How the conversation stands. */
export interface JourneyTalk {
  /** The guest waits for somebody's answer. */
  questionOpen: boolean;
  /** Friendly messages this guest already had: today, by the place's clock, and in this stay. */
  friendlyToday: number;
  friendlyInStay: number;
  /** Something went wrong in this stay: they reported it, or wrote that they are not happy. */
  hadProblem: boolean;
}

export interface StepInput {
  rule: AutomationRule;
  stay: JourneyStay;
  nowMs: number;
  talk: JourneyTalk;
  /** The place's kill switch (AUTO-6). */
  stopped: boolean;
  /** What the text needs and nobody has filled in for this guest. */
  missing: readonly string[];
  /** The nights beside the stay: is there a room for them? Asked only when the rule wants one. */
  free?: { before: boolean; after: boolean };
}

/** It goes out by itself as soon as this is settled. */
export type Holding = "stopped" | "question" | "missing" | "one_a_day";
/** It will not go out. */
export type Refusing =
  | NotForThem
  | "no_messages"
  | "before_on"
  | "too_late"
  | "not_free"
  | "had_problem"
  | "enough"
  | "nothing_to_pay";

export type Step =
  | { do: "wait"; atMs: number }
  | { do: "expect"; why: NotYet }
  | { do: "send" }
  | { do: "hold"; why: Holding; fields: readonly string[] }
  | { do: "never"; why: Refusing };

const never = (why: Refusing): Step => ({ do: "never", why });
const hold = (why: Holding, fields: readonly string[] = []): Step => ({ do: "hold", why, fields });

/** Does this message go to stays like this one at all? */
export function ruleApplies(
  rule: Pick<AutomationRule, "trigger" | "conditions">,
  stay: Pick<JourneyStay, "provider" | "propertyId" | "arrivalDate" | "departureDate" | "status">,
): boolean {
  const c = rule.conditions ?? {};
  if (c.providers?.length && !c.providers.includes(stay.provider)) return false;
  if (c.propertyIds?.length && !c.propertyIds.includes(stay.propertyId)) return false;
  const nights = Math.round(
    (Date.parse(stay.departureDate) - Date.parse(stay.arrivalDate)) / 86_400_000,
  );
  if (c.minNights !== undefined && nights < c.minNights) return false;
  if (c.maxNights !== undefined && nights > c.maxNights) return false;
  return (rule.trigger === "booking_cancelled") === (stay.status === "cancelled");
}

/** When it may go: now, or the first considerate minute after now. */
function awake(i: StepInput, plannedMs: number): number {
  const { rule, stay, nowMs } = i;
  // somebody who arrives today or is already there needs the door code at any hour
  const pressing = isNeeded(rule) && localTime(nowMs, stay.timezone).date >= stay.arrivalDate;
  if (pressing) return nowMs;
  const quiet = (ms: number): number =>
    rule.quietHours ? firstAfter(ms, rule.quietHours, stay.timezone) : ms;
  // waiting for one of the two can end inside the other
  let at = nowMs;
  for (let round = 0; round < 4; round++) {
    const next = quiet(at);
    const later = next - plannedMs > LATE_MS ? firstAfter(next, NIGHT, stay.timezone) : next;
    if (later === at) return at;
    at = later;
  }
  // together they leave no hour of the day: the ones the host chose count
  return quiet(nowMs);
}

/** A reminder to pay whose amount is the only thing it lacks: this guest has paid. */
export const nothingToPay = (missing: readonly string[]): boolean =>
  missing.length === 1 && missing[0] === "booking.balance";

export function messageStep(i: StepInput): Step {
  const { rule, stay, nowMs, talk } = i;
  // their channel hands us bookings but no conversations
  if (!channelCapabilities(stay.provider).messaging) return never("no_messages");
  const moment = momentOf(rule, stay);
  if (typeof moment === "string")
    return isNotYet(moment) ? { do: "expect", why: moment } : never(moment);
  if (before(rule, moment.atMs)) return never("before_on");
  if (nowMs > moment.untilMs) return never("too_late");
  if (nowMs < moment.atMs) return { do: "wait", atMs: moment.atMs };
  if (i.stopped) return hold("stopped");
  const { freeBefore, freeAfter } = rule.conditions ?? {};
  if (i.free && ((freeBefore && !i.free.before) || (freeAfter && !i.free.after)))
    return never("not_free");
  if (!isNeeded(rule)) {
    if (talk.hadProblem) return never("had_problem");
    if (talk.friendlyInStay >= FRIENDLY_A_STAY) return never("enough");
    if (talk.questionOpen) return hold("question");
    if (talk.friendlyToday >= FRIENDLY_A_DAY) return hold("one_a_day");
  }
  if (nothingToPay(i.missing)) return never("nothing_to_pay");
  if (i.missing.length > 0) return hold("missing", i.missing);
  const at = awake(i, moment.atMs);
  return at > nowMs ? { do: "wait", atMs: at } : { do: "send" };
}

const before = (rule: AutomationRule, ms: number): boolean =>
  rule.since ? ms < Date.parse(rule.since) : false;

/** Its moment, if that is now: the cheap question the worker asks for every stay first. */
export function dueMoment(rule: AutomationRule, stay: JourneyStay, nowMs: number): Moment | null {
  const moment = momentOf(rule, stay);
  if (typeof moment === "string" || before(rule, moment.atMs)) return null;
  return nowMs >= moment.atMs && nowMs <= moment.untilMs ? moment : null;
}

/** AUTO-4: one message per guest and occasion, however often anybody looks. */
export function runKey(rule: Pick<AutomationRule, "id" | "trigger">, stay: JourneyStay): string {
  const occasion = occasionOf(rule.trigger, stay);
  return [rule.id, stay.bookingId, rule.trigger, ...(occasion ? [occasion] : [])].join(":");
}

/** Why a message did not go out, as it is kept with the run: `missing:guide.parking`, `late:question`. */
export interface RunReason {
  why: string;
  /** It waited for this, and then it was too late. */
  late: boolean;
  fields: string[];
}

export const writeReason = (why: string, fields: readonly string[] = [], late = false): string =>
  `${late ? "late:" : ""}${why}${fields.length > 0 ? `:${fields.join(",")}` : ""}`;

export function readReason(text: string | null): RunReason | null {
  if (!text) return null;
  const parts = text.split(":");
  const late = parts[0] === "late" && parts.length > 1;
  if (late) parts.shift();
  return { why: parts[0]!, late, fields: (parts[1] ?? "").split(",").filter(Boolean) };
}
