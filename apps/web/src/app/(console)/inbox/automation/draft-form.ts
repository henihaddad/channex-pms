import {
  messageProblems,
  MOMENTS,
  type AutomationTrigger,
  type Hours,
  type MessageProblem,
  type RuleConditions,
} from "@pms/core";
import { fromWords, toWords, type FieldWords } from "@/lib/text-fields";
import type { DraftInput } from "@/server/automatic";

/** A message as its editor holds it: figures as typed, texts in words. */
export interface MessageForm {
  name: string;
  trigger: AutomationTrigger;
  days: string;
  time: string;
  quiet: Hours | null;
  /** By language, "Hi [First name]". */
  texts: Record<string, string>;
  main: string;
  /** Null for all of them, also the ones that come later. */
  places: string[] | null;
  /** None for all. */
  channels: string[];
  shortest: string;
  longest: string;
  skipLate: boolean;
  freeBefore: boolean;
  freeAfter: boolean;
}

const NIGHT: Hours = { from: "22:00", to: "08:00" };
/** The hours nobody of us answers, for a message that is about them. */
const AWAY: Hours = { from: "21:00", to: "08:00" };

const LATE_ONES: readonly AutomationTrigger[] = ["before_arrival"];
const BEFORE: readonly AutomationTrigger[] = ["before_arrival"];
const AFTER: readonly AutomationTrigger[] = [
  "before_arrival",
  "checked_in",
  "after_arrival",
  "mid_stay",
  "checkout_day",
];
/** Which of the finer choices make sense at this moment, or are set already. */
export const offered = (f: MessageForm) => ({
  skipLate: f.skipLate || LATE_ONES.includes(f.trigger),
  freeBefore: f.freeBefore || BEFORE.includes(f.trigger),
  freeAfter: f.freeAfter || AFTER.includes(f.trigger),
});

export const night = (trigger: AutomationTrigger): Hours =>
  trigger === "message_outside_hours" ? AWAY : NIGHT;

export function formOf(d: DraftInput, w: FieldWords): MessageForm {
  const spec = MOMENTS[d.trigger];
  const c = d.conditions;
  return {
    name: d.name,
    trigger: d.trigger,
    days: String(d.offsetDays ?? spec.days?.usual ?? ""),
    time: d.atLocalTime ?? spec.time ?? "",
    quiet: d.quietHours,
    texts: Object.fromEntries(Object.entries(d.texts).map(([l, text]) => [l, toWords(text, w)])),
    main: d.mainLocale,
    places: c.propertyIds?.length ? [...c.propertyIds] : null,
    channels: [...(c.providers ?? [])],
    shortest: c.minNights === undefined ? "" : String(c.minNights),
    longest: c.maxNights === undefined ? "" : String(c.maxNights),
    skipLate: c.skipLate ?? false,
    freeBefore: c.freeBefore ?? false,
    freeAfter: c.freeAfter ?? false,
  };
}

/** Another moment: its own days and hour, and nothing that only made sense at the old one. */
export function movedTo(f: MessageForm, trigger: AutomationTrigger): MessageForm {
  const spec = MOMENTS[trigger];
  const next = { ...f, trigger, skipLate: false, freeBefore: false, freeAfter: false };
  const fits = offered(next);
  return {
    ...next,
    days: String(spec.days?.usual ?? ""),
    time: spec.time ?? "",
    quiet:
      trigger === "message_outside_hours"
        ? AWAY
        : f.trigger === "message_outside_hours"
          ? null
          : f.quiet,
    skipLate: f.skipLate && fits.skipLate,
    freeBefore: f.freeBefore && fits.freeBefore,
    freeAfter: f.freeAfter && fits.freeAfter,
  };
}

const whole = (typed: string): number | null => {
  const text = typed.trim();
  return /^\d{1,3}$/.test(text) ? Number(text) : null;
};
/** A stay of no nights is no stay: nothing typed, or nothing that can be. */
const nights = (typed: string): number | undefined => {
  const n = whole(typed);
  return n && n <= 365 ? n : undefined;
};

export function draftOf(f: MessageForm, w: FieldWords): DraftInput {
  const spec = MOMENTS[f.trigger];
  const minNights = nights(f.shortest);
  const maxNights = nights(f.longest);
  const conditions: RuleConditions = {
    ...(f.places?.length ? { propertyIds: f.places } : {}),
    ...(f.channels.length > 0 ? { providers: f.channels } : {}),
    ...(minNights ? { minNights } : {}),
    ...(maxNights ? { maxNights } : {}),
    ...(f.skipLate ? { skipLate: true } : {}),
    ...(f.freeBefore ? { freeBefore: true } : {}),
    ...(f.freeAfter ? { freeAfter: true } : {}),
  };
  const days = whole(f.days);
  return {
    name: f.name,
    trigger: f.trigger,
    // more than any moment allows would not even be read: it is the form that says so
    offsetDays: spec.days === null || days === null ? null : Math.min(days, 90),
    atLocalTime: spec.time === null || f.time === "" ? null : f.time,
    conditions,
    texts: Object.fromEntries(Object.entries(f.texts).map(([l, text]) => [l, fromWords(text, w)])),
    mainLocale: f.main,
    quietHours: f.quiet,
  };
}

/** What has to be put right before it can be kept: the rules of the message, and what was typed. */
export function problemsOf(f: MessageForm, w: FieldWords): MessageProblem[] {
  const d = draftOf(f, w);
  const { offsetDays, atLocalTime, quietHours, ...rest } = d;
  const found = messageProblems({
    ...rest,
    ...(offsetDays === null ? {} : { offsetDays }),
    ...(atLocalTime === null ? {} : { atLocalTime }),
    ...(quietHours ? { quietHours } : {}),
  });
  const spec = MOMENTS[f.trigger].days;
  const typed = whole(f.days);
  const wrongDays = spec !== null && (typed === null || typed < spec.min || typed > spec.max);
  if (wrongDays && !found.some((p) => p.what === "days")) found.push({ what: "days" });
  return found;
}
