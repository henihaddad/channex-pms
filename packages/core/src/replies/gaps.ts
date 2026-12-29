import type { GuideSectionKind } from "../guides/types.js";
import { THINGS, type Thing } from "../triage/things.js";
import type { Want } from "../triage/types.js";
import { isHouseAsk, type AnswerCard, type HouseAsk } from "./answers.js";

/**
 * What nobody has written down, and guests ask about (spec 09 §9.2c): each of them is one line
 * that somebody writes once, and the next guest gets the answer at once.
 *
 * Persona: the `property_manager`, who would write it down if they knew what.
 */
export type Gap =
  /** In the guide: a thing it does not name, something it does not say of it, or a whole part. */
  | { at: "guide"; section: GuideSectionKind; thing: Thing | null; want: Want | null }
  /** A yes or a no, once for every guest. */
  | { at: "house"; ask: HouseAsk }
  | { at: "address" }
  /** The guide says it, and in none of the languages of the guest. */
  | { at: "translation"; language: string }
  /** Somebody lets the guests in, and nobody has said who, and where they wait. */
  | { at: "way_in" };

/** Which of these cards wait for a line that nobody has written, and which line. */
export function gapsIn(cards: readonly AnswerCard[]): Gap[] {
  const found = new Map<string, Gap>();
  for (const gap of cards.flatMap(gapsOf)) found.set(gapKey(gap), gap);
  return [...found.values()];
}

/** The same line is missing. */
export function gapKey(g: Gap): string {
  switch (g.at) {
    case "guide":
      return [g.at, g.section, g.thing ?? "", g.want ?? ""].join(":");
    case "house":
      return `${g.at}:${g.ask}`;
    case "translation":
      return `${g.at}:${g.language}`;
    default:
      return g.at;
  }
}

function gapsOf({ ask, fact, params }: AnswerCard): Gap[] {
  switch (fact) {
    case "no_address":
      return [{ at: "address" }];
    case "let_in":
      return [{ at: "way_in" }];
    case "house_unknown":
      return isHouseAsk(ask.kind) ? [{ at: "house", ask: ask.kind }] : [];
    case "not_in_guide":
    case "guide_partly": {
      const { section, things = [], wants = [] } = params;
      if (!section) return [];
      const line = (thing: Thing | null, want: Want | null): Gap => ({
        at: "guide",
        section: thing === null ? section : THINGS[thing].in[0],
        thing,
        want,
      });
      // "pets are welcome" is known, and what one costs is not: the dog itself is nothing to write
      const known = isHouseAsk(ask.kind) && wants.length > 0;
      const about = known ? things[0] : ask.things?.find((t) => !things.includes(t));
      const lines = [
        ...(known ? [] : things.map((t) => line(t, null))),
        ...wants.map((w) => line(about ?? null, w)),
      ];
      return lines.length > 0 ? lines : [line(null, null)];
    }
    default:
      return [];
  }
}
