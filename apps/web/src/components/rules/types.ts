import type { BookingRules } from "@pms/core";
import type { RulesEffect } from "@pms/jobs";

/** Wire types of the booking rules page (spec 06 §6.4), shared by the server and the browser. */

export interface RulePlace {
  propertyId: string;
  name: string;
  city: string | null;
  photoUrl: string | null;
  currency: string;
  rules: BookingRules;
  /** Rooms of its largest type: keeping one for direct guests takes at least two. */
  rooms: number;
  /** The day it is there, and the first and last night a guest can book right now. */
  today: string;
  first: string;
  last: string | null;
  /** The last night of its calendar. */
  horizonEnd: string | null;
}

export interface RulesOverview {
  places: RulePlace[];
  can: { change: boolean };
}

export interface RulesChange {
  propertyId: string;
  rules: BookingRules;
}

/** What each place had is what an undo saves again. */
export type RulesAnswer = { ok: true; places: number; before: RulesChange[] } | { ok: false };

export type { RulesEffect };
