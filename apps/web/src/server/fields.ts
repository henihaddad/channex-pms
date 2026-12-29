import { getTranslations } from "next-intl/server";
import { decimalToMinor, percentToBps } from "@/lib/amounts";
import { Refusal } from "./errors";
import type { ActorCtx } from "./with-permission";

/** What was typed. A form sends every line break as two characters; one is kept. */
export const textOf = (fd: FormData, name: string): string =>
  String(fd.get(name) ?? "")
    .replaceAll("\r\n", "\n")
    .trim();

/**
 * The amounts and percentages of a posted form (spec 14 §14.8). An empty one is null; one that can't
 * be read is refused in the words of whoever typed it and never taken for empty: "8o" as the lowest
 * price must not mean "no lowest price".
 */
export async function fieldsOf(ctx: Pick<ActorCtx, "locale">, fd: FormData) {
  const t = await getTranslations({ locale: ctx.locale, namespace: "fields" });
  const text = (name: string) => textOf(fd, name);

  /** In minor units of the currency. */
  const amount = (name: string, currency: string): number | null => {
    const minor = decimalToMinor(text(name), currency);
    if (minor === undefined)
      throw new Refusal(422, "amount_unreadable", t("notAnAmount", { text: text(name), currency }));
    return minor;
  };
  /** In basis points. */
  const percent = (name: string): number | null => {
    const bps = percentToBps(text(name));
    if (bps === undefined)
      throw new Refusal(422, "percent_unreadable", t("notAPercentage", { text: text(name) }));
    return bps;
  };
  const needed = (figure: number | null): number => {
    if (figure === null) throw new Refusal(422, "figure_missing", t("missing"));
    return figure;
  };

  return {
    text,
    amount,
    percent,
    /** An amount or a percentage that has to be there. */
    amountIn: (name: string, currency: string) => needed(amount(name, currency)),
    percentIn: (name: string) => needed(percent(name)),
    /** The lowest and the highest price of a form (its fields `floor` and `ceiling`). */
    limits: (currency: string) => {
      const floorMinor = amount("floor", currency);
      const ceilingMinor = amount("ceiling", currency);
      if (floorMinor !== null && ceilingMinor !== null && floorMinor > ceilingMinor)
        throw new Refusal(422, "limits_crossed", t("limitsCrossed"));
      return { floorMinor, ceilingMinor };
    },
  };
}
