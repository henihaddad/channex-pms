import type { GuestView } from "@/server/guests";
import type { T } from "../words";

/** What every part of a guest's page is drawn from. */
export interface GuestPart {
  v: GuestView;
  t: T;
  locale: string;
  /** "14 Nov", and the year when it is another one; of a moment, on the portfolio's calendar. */
  on: (iso: string) => string;
}

export const sameWords = (t: T) => ({
  same: t("same.same"),
  different: t("same.different"),
  undo: t("same.undo"),
  saying: t("same.saying"),
});

export const barWords = (t: T) => ({
  label: t("bar.why"),
  hint: t("bar.whyHint"),
  go: t("bar.go"),
  going: t("bar.going"),
});
