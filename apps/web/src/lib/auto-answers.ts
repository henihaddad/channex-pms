import type { Doubt, Reason } from "@pms/core";
import type { AutoAnswerHere } from "@/server/auto-answers";
import { dayMonth, listed } from "./format";

/** The words of automatic answers (spec 09 §9.2b), for every page that speaks of them. */

/** A translator of the `replies` words. */
type Say = (key: string, values?: Record<string, string | number>) => string;

/** What a reason is about: what nobody has written down, the words nobody knew, or the question. */
function about(t: Say, r: Reason, unsure: readonly Doubt[], locale: string): string {
  if (r.why === "unsure") {
    const words = [...new Set(unsure.flatMap((d) => d.words))];
    return words.slice(0, 3).join(", ") || (unsure[0]?.quote.slice(0, 80) ?? "");
  }
  const missing = [
    ...(r.things ?? []).map((k) => t(`things.${k}`)),
    ...(r.wants ?? []).map((k) => t(`wants.${k}`)),
  ];
  return listed(missing.length > 0 ? missing : (r.asks ?? []).map((k) => t(`asks.${k}`)), locale);
}

/** Why a person answers, in one sentence: "It is written nowhere: iron." */
export function whyWords(
  t: Say,
  reason: Reason,
  locale: string,
  unsure: readonly Doubt[] = [],
): string {
  const what = about(t, reason, unsure, locale);
  return t(`why.${reason.why}`, { named: what === "" ? "no" : "yes", what });
}

/** The line over the reply box, and what one press on it does. */
export interface AutoLine {
  text: string;
  press: "stop" | "resume" | "by_itself" | null;
}
export function autoLine(
  t: Say,
  now: AutoAnswerHere,
  at: {
    /** The reply box holds exactly what goes out. */
    here: boolean;
    /** Somebody is at it, here or elsewhere. */
    writing: boolean;
  },
  locale: string,
): AutoLine {
  switch (now.state) {
    case "goes": {
      if (at.writing) return { text: t("auto.paused"), press: "stop" };
      const when = {
        later: now.day ? "yes" : "no",
        day: now.day ? dayMonth(now.day, locale) : "",
        time: now.time,
      };
      const which = at.here ? "here" : "other";
      return { text: t(now.soon ? `auto.${which}Soon` : `auto.${which}`, when), press: "stop" };
    }
    case "stopped":
      return {
        text: t("auto.stopped", { named: now.by ? "yes" : "no", name: now.by ?? "" }),
        press: "resume",
      };
    case "left": {
      const [first] = now.reasons;
      return {
        text: [t("auto.left"), first && whyWords(t, first, locale, now.unsure)]
          .filter(Boolean)
          .join(" "),
        press: first?.why === "by_hand" ? "by_itself" : null,
      };
    }
  }
}
