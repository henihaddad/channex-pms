import type { GuideSection, GuideSectionKind, PropertyGuide } from "../guides/types.js";
import { sectionSensitive, sectionWritten } from "../guides/service.js";
import { tonguesOf, type Tongue } from "../triage/notation.js";
import { speaksOf, THINGS, thingsNamed, type Thing } from "../triage/things.js";
import type { Want } from "../triage/types.js";
import { tells } from "../triage/wants.js";

/**
 * "Is there an iron?" is answered by the sentence about the iron, not by everything the host wrote
 * about the appliances (spec 09 §9.2b). What is quoted are always the host's own words, whole
 * sentences, in the order they were written.
 */

/** Longer than this is a page of the guide, not an answer. */
const LONGEST = 320;

const sentencesOf = (body: string): string[] =>
  body
    .split(/(?<=[.!?؟])\s+|\n+/u)
    .map((s) => s.replace(/^[-–•*·]\s+/u, "").trim())
    .filter((s) => s !== "");

/**
 * The sentences that speak of a thing, each with what follows until the next one: "The washing
 * machine is in the bathroom. Use programme 3." stays together.
 */
function aboutIt(sentences: readonly string[], thing: Thing, tongues: readonly Tongue[]): number[] {
  const picked: number[] = [];
  let length = 0;
  let going = false;
  for (const [i, s] of sentences.entries()) {
    if (speaksOf(thing, s, tongues)) going = true;
    else if (going && thingsNamed(s, tongues).length > 0) going = false;
    if (!going) continue;
    if (picked.length > 0 && length + s.length > LONGEST) break;
    picked.push(i);
    length += s.length;
  }
  return picked;
}

export interface Quote {
  /** The host's sentences; empty when none speaks of it. */
  text: string;
  /** Where they stand, the section most of them are from first. */
  from: GuideSectionKind[];
  /** Of what was asked, nothing in the guide speaks of these. */
  missing: Thing[];
  /** What was asked about them and is not said: no price, no hour. */
  unsaid: Want[];
  /** Said only in a part that is held back until shortly before the arrival. */
  locked: boolean;
}

/** What the guide says about these things, looked for where each of them would be written. */
export function quoteAbout(
  guide: PropertyGuide | null,
  things: readonly Thing[],
  wants: readonly Want[],
  open: boolean,
): Quote {
  const tongues = tonguesOf(guide?.locale.slice(0, 2) ?? null);
  const picked = new Map<GuideSection, Set<number>>();
  const missing: Thing[] = [];
  let locked = false;
  for (const thing of things) {
    let found = false;
    for (const kind of THINGS[thing].in) {
      const section = guide?.sections.find((s) => s.kind === kind && sectionWritten(s));
      if (!section) continue;
      const at = aboutIt(sentencesOf(section.body), thing, tongues);
      if (at.length === 0) continue;
      if (sectionSensitive(section) && !open) {
        locked = true;
        continue;
      }
      picked.set(section, new Set([...(picked.get(section) ?? []), ...at]));
      found = true;
      break;
    }
    if (!found) missing.push(thing);
  }
  const parts = [...picked].map(([section, at]) =>
    sentencesOf(section.body)
      .filter((_, i) => at.has(i))
      .join(" "),
  );
  const text = parts.join("\n\n");
  return {
    text,
    from: [...picked.keys()].map((s) => s.kind),
    missing,
    unsaid: text === "" ? [...wants] : wants.filter((w) => !tells(w, text)),
    locked: locked && missing.length > 0,
  };
}

/** "Hairdryer" on a line of its own: a list says that it is there, and is no sentence. */
export const isListed = (text: string): boolean =>
  !/[.!?؟]/u.test(text) && text.split(/\s+/u).length <= 6;
