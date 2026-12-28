import type { Combinable } from "@pms/db";
import type { CombineResult } from "@pms/jobs";
import { listWords, nightsWords, stretches } from "@/lib/nights";
import { placeName } from "@/lib/place-name";
import type { CombineInput } from "@/server/combined";

type Say = (key: string, values?: Record<string, string | number>) => string;

export interface CombineWords {
  /** Why it cannot be, and which part is to blame. */
  problem: string | null;
  at: string | null;
  /** What happens, one sentence each. */
  lines: string[];
  /** Stays that turn out to share a bed; null when there are none. */
  clashes: {
    title: string;
    /** "Ana S. and Tom K.: Fri 2 Jan", the first few. */
    rows: string[];
    more: string | null;
    /** What to do, or whether these are the same rooms at all when there are many. */
    next: string;
  } | null;
}

export const nameOf = (p: Pick<Combinable, "title" | "propertyTitle">): string =>
  placeName({ propertyTitle: p.propertyTitle, roomTypeTitle: p.title });

/** At most this many stretches of nights by date, and double bookings by name; the rest is a number. */
const BY_DATE = 3;
/** From here on it is likelier that the listings are different rooms than that nobody noticed. */
const DOUBTFUL = 4;

function nightsText(nights: readonly string[], t: Say, locale: string): string {
  const runs = stretches(nights);
  const shown = runs.slice(0, BY_DATE);
  const words = shown.map((n) => nightsWords(n, locale));
  const left = runs
    .slice(BY_DATE)
    .reduce((sum, n) => sum + (Date.parse(n.to) - Date.parse(n.from)) / 86_400_000 + 1, 0);
  return left === 0
    ? listWords(words, locale)
    : t("effects.andMore", { nights: words.join(", "), n: left });
}

/** What a link does, or would do, in sentences (spec 06 §6.2a). */
export function combineWords(
  r: CombineResult,
  i: CombineInput,
  places: ReadonlyMap<string, Combinable>,
  names: ReadonlyMap<string, string>,
  t: Say,
  locale: string,
): CombineWords {
  const asked = [i.wholeId, ...i.parts.map((p) => p.partId)].map((id) => places.get(id));
  // rooms of one guesthouse go by their own names: everybody knows which house they are in
  const oneHouse = new Set(asked.map((p) => p?.propertyId)).size === 1;
  const name = (p: Pick<Combinable, "title" | "propertyTitle" | "propertyId">) =>
    oneHouse && p.propertyId === asked[0]?.propertyId ? p.title : nameOf(p);
  const say = (id: string) => {
    const p = places.get(id);
    return p ? name(p) : "";
  };
  const whole = say(i.wholeId);
  if (!r.ok)
    return {
      problem: t(`problem.${r.problem}`, { place: say(r.partId), whole }),
      at: r.partId,
      lines: [],
      clashes: null,
    };
  const parts = i.parts.flatMap((p) => {
    const place = places.get(p.partId);
    return place ? [{ ...place, units: p.units }] : [];
  });
  const counted = parts.some((p) => p.count > 1);
  const list = listWords(
    parts.map((p) =>
      p.count > 1
        ? t("effects.countedPart", { units: p.units, count: p.count, place: name(p) })
        : name(p),
    ),
    locale,
  );
  const lines = r.changes.flatMap((c) =>
    (["closes", "fewer", "opens", "more"] as const)
      .filter((k) => c[k].length > 0)
      .map((k) => t(`effects.${k}`, { place: name(c), nights: nightsText(c[k], t, locale) })),
  );
  return {
    problem: null,
    at: null,
    lines: [
      ...(parts.length === 0
        ? []
        : [
            `${t(`effects.${counted ? "counted" : parts.length === 1 ? "one" : "several"}`, { whole, parts: list })} ${t("effects.everywhere")}`,
          ]),
      ...(lines.length > 0 ? lines : [t("effects.quiet")]),
    ],
    clashes:
      r.clashes.length === 0
        ? null
        : {
            title: t("effects.clashTitle", { n: r.clashes.length }),
            rows: r.clashes.slice(0, BY_DATE).map((c) =>
              t("clash.row", {
                names: listWords(
                  [...new Set(c.stays.map((s) => names.get(s.bookingId) ?? ""))],
                  locale,
                ),
                nights: nightsText(c.nights, t, locale),
              }),
            ),
            more:
              r.clashes.length > BY_DATE
                ? t("effects.clashMore", { n: r.clashes.length - BY_DATE })
                : null,
            next:
              r.clashes.length >= DOUBTFUL
                ? t("effects.doubt")
                : t("effects.clashAfter", { n: r.clashes.length }),
          },
  };
}
