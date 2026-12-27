import type { DerivedOption } from "@pms/core";
import { money, signedPercent } from "@/lib/format";

/** "−10%", "+€15": how far a derived plan sits from its parent. */
export function derivedChange(o: DerivedOption, currency: string, locale: string): string {
  const down = o.direction === "decrease";
  return o.kind === "percent"
    ? signedPercent(down ? -o.value : o.value, locale)
    : `${down ? "−" : "+"}${money(o.value, currency, locale)}`;
}

/** "−10% derived", "+€15 derived": how a derived plan sits relative to its parent. */
export function derivedLabel(
  o: DerivedOption,
  currency: string,
  t: (key: "derived", values: { change: string }) => string,
  locale: string,
): string {
  return t("derived", { change: derivedChange(o, currency, locale) });
}
