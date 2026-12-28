import type { DerivedOption } from "@pms/core";
import { money, percentBps, signed } from "@/lib/format";

/** "−10%" or "+€15": what a derived plan does to its parent's price (percent in basis points). */
export const derivedChange = (
  o: { kind: string; direction: string; value: number },
  currency: string,
  locale: string,
): string =>
  signed(
    o.direction === "decrease" ? "−" : "+",
    o.kind === "percent" ? percentBps(o.value, locale) : money(o.value, currency, locale),
    locale,
  );

/** "−10% derived", "+€15 derived": how a derived plan sits relative to its parent. */
export function derivedLabel(
  o: DerivedOption,
  currency: string,
  t: (key: "derived", values: { change: string }) => string,
  locale: string,
): string {
  return t("derived", { change: derivedChange(o, currency, locale) });
}
