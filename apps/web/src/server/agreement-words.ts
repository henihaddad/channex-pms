import { getLocale, getTranslations } from "next-intl/server";
import type { AgreementRow } from "@pms/db";
import { money, percentBps } from "@/lib/format";

type Terms = Pick<
  AgreementRow,
  | "model"
  | "commissionBasis"
  | "deductibles"
  | "cleaningFees"
  | "ownerStays"
  | "ownerStayAllowanceNights"
  | "payout"
  | "vat"
  | "currency"
>;

/**
 * What was agreed with an owner, as sentences (spec 17 §17.1): for the manager, or for the owner, who
 * reads the same terms from the other side. What is usual, or nothing, is left out.
 */
export async function agreementInWords(a: Terms, reader: "manager" | "owner"): Promise<string[]> {
  const t = await getTranslations(reader === "owner" ? "owner.terms" : "owners.agreement.terms");
  const tc = await getTranslations("financials.category");
  const locale = await getLocale();
  const amount = (minor: number) => money(minor, a.currency, locale);
  const pct = (bps: number) => percentBps(bps, locale);
  const m = a.model;
  const basis = a.commissionBasis;
  const earns =
    m.kind === "commission_pct"
      ? t("commission", { pct: pct(m.rateBps), basis })
      : m.kind === "tiered"
        ? t("tiered", {
            below: pct(m.tiers[0]?.rateBps ?? 0),
            upto: amount(m.tiers[0]?.uptoMinor ?? 0),
            above: pct(m.tiers.at(-1)?.rateBps ?? 0),
            basis,
          })
        : t(m.kind === "fixed_fee" ? "fixed" : "rent", { amount: amount(m.amountMinor) });
  const costs = new Intl.ListFormat(locale === "en" ? "en-GB" : locale);
  const named = (kind: "marked_up" | "absorbed") =>
    Object.entries(a.deductibles).flatMap(([c, r]) =>
      r.kind !== kind ? [] : [r.kind === "marked_up" ? `${tc(c)} (${pct(r.markupBps)})` : tc(c)],
    );
  const [marked, absorbed] = [named("marked_up"), named("absorbed")];
  const free = a.ownerStayAllowanceNights;
  return [
    earns,
    a.vat.onFee && m.kind !== "guaranteed_rent" ? t("vat", { pct: pct(a.vat.rateBps) }) : null,
    t("cleaning", {
      kind: a.cleaningFees.kind,
      pct: a.cleaningFees.kind === "split" ? pct(a.cleaningFees.ownerBps) : "",
    }),
    marked.length > 0 ? t("marked", { costs: costs.format(marked) }) : null,
    absorbed.length > 0 ? t("absorbed", { costs: costs.format(absorbed) }) : null,
    a.ownerStays.kind === "free"
      ? free === null
        ? t("staysFree")
        : t("staysFreeN", { n: free })
      : free
        ? t("staysAfter", { n: free, amount: amount(a.ownerStays.nightlyMinor) })
        : t("staysPaid", { amount: amount(a.ownerStays.nightlyMinor) }),
    t("paid", {
      frequency: a.payout.frequency,
      day: a.payout.dayOfMonth,
      least: a.payout.minimumMinor > 0 ? "yes" : "no",
      minimum: amount(a.payout.minimumMinor),
    }),
    a.payout.holdBackBps > 0 ? t("held", { pct: pct(a.payout.holdBackBps) }) : null,
  ].filter((x): x is string => x !== null);
}
