import type { AlertRow } from "@pms/db";
import type { ChannelKey } from "@pms/core";
import { channelNameOf } from "@/lib/channels";
import { money, percent } from "@/lib/format";
import { listWords, nightsWords, stretches } from "@/lib/nights";

/** What `getTranslations("alertsPage")` can do. */
type Say = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

/**
 * An alert in the reader's language (spec 11 §11.4). It leaves the listing's name to the row it
 * stands in. An alert raised before its facts were kept says the English it was stored with.
 */
export function alertWords(
  a: Pick<AlertRow, "type" | "facts" | "title" | "detail">,
  say: Say,
  locale: string,
): { title: string; detail: string } {
  if (Object.keys(a.facts).length === 0 || !say.has(`text.${a.type}.title`))
    return { title: a.title, detail: a.detail };
  const v = valuesOf(a.facts, locale);
  return {
    title: say(`text.${a.type}.title`, v),
    detail: say(`text.${a.type}.detail`, v).trim(),
  };
}

function valuesOf(facts: AlertRow["facts"], locale: string): Record<string, string | number> {
  const v: Record<string, string | number> = {};
  for (const [k, x] of Object.entries(facts)) if (!Array.isArray(x)) v[k] = x;
  const pct = (x: unknown) => percent(Number(x), { ratio: false, locale });
  const nights = facts.nights;
  if (Array.isArray(nights))
    Object.assign(v, {
      n: nights.length,
      nights: listWords(
        stretches(nights).map((r) => nightsWords(r, locale)),
        locale,
      ),
    });
  if (typeof facts.channel === "string") v.channel = channelNameOf(facts.channel as ChannelKey);
  if ("pct" in facts) v.pct = pct(facts.pct);
  if ("cancelled" in facts) v.usual = pct(facts.usual);
  if ("statementMinor" in facts) {
    const amount = (x: unknown) => money(Number(x), String(facts.currency), locale);
    v.statement = amount(facts.statementMinor);
    v.report = amount(facts.reportMinor);
    v.period = new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${String(facts.period)}-01T00:00:00Z`));
  }
  return v;
}
