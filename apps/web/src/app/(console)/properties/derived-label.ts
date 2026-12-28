import type { DerivedOption } from "@pms/core";
import { money, share, signed } from "@/lib/format";

/** "−10%", "+€15": how far a derived plan's price is from the one it follows. */
export const derivedChange = (o: DerivedOption, currency: string, locale: string): string =>
  signed(
    o.direction === "decrease" ? -1 : 1,
    o.kind === "percent" ? share(o.value, locale) : money(o.value, currency, locale),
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
