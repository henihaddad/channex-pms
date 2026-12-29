import type { News } from "./news.js";
import type { NoticeFacts, NoticeKind } from "./types.js";

/**
 * News about something a person has a notice of already and has not looked at yet (spec 09 §9.11):
 * the second one takes the place of the first, so a list never tells a story in pieces.
 */

export interface Unseen {
  id: string;
  kind: NoticeKind;
  subjectId: string;
  facts: NoticeFacts;
  /** It was on a phone, in a mail or on a page they were using: they may know it. */
  reached: boolean;
}

export interface Followed {
  /** What to tell now; null when, all in all, nothing happened. */
  tell: News | null;
  /** Unseen notices this one takes the place of. */
  instead: string[];
}

/** Kinds that speak of the same thing: only the last word counts. */
const SAME: ReadonlyArray<ReadonlySet<NoticeKind>> = [
  new Set(["message_new", "message_waiting"]),
  new Set(["request_new", "request_ending"]),
  new Set(["card_refused"]),
  // both say that nobody has it
  new Set(["changeover_open", "clean_declined"]),
  new Set(["clean_given", "clean_changed", "clean_gone"]),
  new Set(["repair_given"]),
  new Set(["problem_reported", "repair_done"]),
];

const sameTime = (a: NoticeFacts["clean"], b: NoticeFacts["clean"]): boolean =>
  a !== undefined && b !== undefined && a.date === b.date && a.from === b.from && a.to === b.to;

export function follow(n: News, unseen: readonly Unseen[]): Followed {
  const family = SAME.find((f) => f.has(n.kind));
  const before = family
    ? unseen.filter((u) => u.subjectId === n.subjectId && family.has(u.kind))
    : [];
  const instead = before.map((u) => u.id);
  const as = (kind: NoticeKind): Unseen | undefined => before.find((u) => u.kind === kind);
  const given = as("clean_given");
  if (n.kind === "clean_changed") {
    // they do not know yet that it is theirs: that is still the news, with the hours of now
    if (given) {
      const { wasClean: _, ...facts } = n.facts;
      return { tell: { ...n, kind: "clean_given", facts }, instead };
    }
    const changed = as("clean_changed");
    if (changed?.facts.wasClean && !changed.reached) {
      // moved and moved again: from the hours they know to the hours of now
      return sameTime(changed.facts.wasClean, n.facts.clean)
        ? { tell: null, instead }
        : {
            tell: { ...n, facts: { ...n.facts, wasClean: changed.facts.wasClean } },
            instead,
          };
    }
  }
  // given and taken back before anybody heard of it
  if (n.kind === "clean_gone" && given && !given.reached) return { tell: null, instead };
  return { tell: n, instead };
}
