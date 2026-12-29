/**
 * A model of the organization's own choosing (spec 09 §9.3a, Q12). Off until somebody connects one
 * with their own key and accepts what is sent; the inbox answers from the calendar and the guide
 * without it.
 *
 * Persona: whoever answers guests (spec 02 `guest_relations`), in a language they do not speak or
 * with a question no guide covers.
 */

/** `claude` is the Claude API; `compatible` is a model on the operator's own server (self-hosted only). */
export const ASSISTANT_PROVIDERS = ["claude", "compatible"] as const;
export type AssistantProvider = (typeof ASSISTANT_PROVIDERS)[number];

export const ASSISTANT_FEATURES = ["draft", "rewrite", "translate"] as const;
/** What it may be asked to do. Each can be switched off. */
export type AssistantFeature = (typeof ASSISTANT_FEATURES)[number];

export const ASSISTANT_TONES = ["friendly", "neutral", "formal"] as const;
export type AssistantTone = (typeof ASSISTANT_TONES)[number];

export const REWRITES = ["friendlier", "shorter", "formal", "correct"] as const;
export type Rewrite = (typeof REWRITES)[number];

export interface AssistantModel {
  id: string;
  name: string;
}

/** Why there is no text. The screen has a sentence for each; none of them is an error page. */
export type AssistantFailure =
  /** The key was refused. */
  | "bad_key"
  /** The key works but may not use this model, or the account has no credit. */
  | "no_access"
  | "no_model"
  /** Too many requests, or the provider is overloaded: try again. */
  | "busy"
  | "unreachable"
  /** The model declined to write it. */
  | "refused"
  /** The answer was cut off or came back empty. */
  | "incomplete"
  | "rejected";

export type AssistantAnswer = { ok: true; text: string } | { ok: false; why: AssistantFailure };

export interface AssistantRequest {
  model: string;
  /** What to do and how. Written by us and the organization, never by a guest. */
  system: string;
  /** What to do it with. Anything a guest wrote is in here, marked as quoted. */
  text: string;
}

/** The port. An adapter turns every provider error into an `AssistantFailure`; it never throws one. */
export interface AssistantPort {
  models(): Promise<{ ok: true; models: AssistantModel[] } | { ok: false; why: AssistantFailure }>;
  write(request: AssistantRequest): Promise<AssistantAnswer>;
}

/** What a draft is made from. Every text in it has been through the mask first. */
export interface DraftFacts {
  /** What the guest wrote since the last answer. */
  guest: readonly string[];
  /** A photo or a file came with it, which the model is not shown (MSG-30). */
  unseen: boolean;
  /** How to greet them; null when the booking has no name fit for a greeting. */
  guestName: string | null;
  /** The host's last message, so a follow-up makes sense. */
  before: string | null;
  /** Answers a person or the calendar already settled, in the guest's language. */
  decided: readonly string[];
  /** The published guide, section by section. */
  guide: ReadonlyArray<{ kind: string; text: string }>;
  /** Plain facts about the stay and the house: hours, nights, party. No person attached. */
  stay: readonly string[];
  propertyName: string;
}

export interface WritingStyle {
  tone: AssistantTone;
  /** The organization's own words on how it writes, if any. */
  instructions: string | null;
}
