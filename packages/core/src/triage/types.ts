import type { GuideSectionKind } from "../guides/types.js";
import type { ProblemKind, RequestKind } from "./phrases.js";
import type { Thing } from "./things.js";

/**
 * What a guest's message is about (spec 09 §9.2a), read by rules in the guest's own language so
 * the inbox can sort, draft and suggest without any model.
 *
 * Persona: whoever answers guests (spec 02 `guest_relations`, `property_manager`), who opens the
 * inbox to find the one message that cannot wait.
 */

/** The guide's sections, minus the phone numbers: an emergency is a problem, not a question. */
export type GuideAsk = Exclude<GuideSectionKind, "emergency">;

export type AskKind =
  | GuideAsk
  | RequestKind
  | "arrival_time"
  /** "What time is check-in?", "By when do we have to leave?", "What is the address?" */
  | "hours_in"
  | "hours_out"
  | "address"
  | "problem";

/** What the guest wants to hear of a thing, beside that it is there. */
export type Want = "price" | "hour" | "distance" | "how";

export interface Ask {
  kind: AskKind;
  /** The guest's own sentence, so a person can check the reading at a glance. */
  quote: string;
  /** "HH:MM", when the guest named a time. */
  time?: string;
  /** The time is that of their plane or train: they are at the door later. */
  landing?: true;
  /** "Before three": the hour is the end of what they mean, not the hour they come. */
  before?: true;
  /** The things they name, when only these are asked about: the iron, not all the appliances. */
  things?: Thing[];
  /** What the answer has to say of them. */
  wants?: Want[];
  /** Nothing is asked but whether it is there. */
  exists?: true;
  /** Only the code is asked for, not the way to the door. */
  code?: true;
  /** What is wrong, for a `problem`. */
  problem?: ProblemKind;
}

export type Mood = "pleased" | "neutral" | "upset";

/** How long it can wait: `now` keeps someone outside or in the dark, `today` spoils the stay. */
export type Urgency = "now" | "today" | "normal";

export interface Triage {
  /** The language the guest writes in, or `null` when the words do not settle it. */
  language: string | null;
  /** Everything asked since the last answer, most pressing first. */
  asks: readonly Ask[];
  mood: Mood;
  urgency: Urgency;
  /** A photo or a document came along: no word list reads those, so a person has to look. */
  files: boolean;
  /** False only when every sentence is manners: a thank-you never sits in the queue. */
  answerNeeded: boolean;
}

/**
 * The part of a triage that is stored beside the thread: what was asked, never the guest's words
 * (bodies are sealed, spec 09 §9.8). `v` lets a better word list read old threads again.
 */
export interface StoredTriage {
  v: number;
  language: string | null;
  asks: ReadonlyArray<Pick<Ask, "kind" | "time" | "problem">>;
  mood: Mood;
  urgency: Urgency;
}

/** How a message's words came about, kept with it so the thread can say so (spec 09 §9.3). */
export interface MessageAssist {
  /** `guide`: the manager's own words and facts, `model`: written by the connected model. */
  by: "guide" | "model";
  /** What it answered, so the thread can show "answered from the guide: parking". */
  asks?: readonly string[];
  /** Sent without a person pressing send, under the property's own setting. */
  automatic?: boolean;
  /** The language the sender typed in when the guest got a translation. */
  translatedFrom?: string;
}
