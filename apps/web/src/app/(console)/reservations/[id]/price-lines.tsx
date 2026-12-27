import type { FolioView, ReservationDetail } from "@pms/db";
import { cn } from "@/components/ui";
import { exactMoney } from "@/lib/format";

type T = (key: string, values?: Record<string, string | number>) => string;
type Line = FolioView["lines"][number];

/** Charges without what was taken off again: a line and its reversal say nothing together. */
export function chargesThatCount(
  lines: readonly Pick<Line, "kind" | "description" | "amountMinor">[],
): Array<{ kind: string; description: string; amountMinor: number }> {
  const sums = new Map<string, { kind: string; description: string; amountMinor: number }>();
  for (const l of lines) {
    if (l.kind === "room") continue;
    const key = `${l.kind} ${l.description}`;
    const sum = sums.get(key);
    if (sum) sum.amountMinor += l.amountMinor;
    else sums.set(key, { kind: l.kind, description: l.description, amountMinor: l.amountMinor });
  }
  return [...sums.values()].filter((l) => l.amountMinor !== 0);
}

/**
 * What the stay costs, line by line, down to the number everything else on the card is measured
 * against: the price as it was booked, what was charged here since, and the bill.
 */
export function PriceLines({
  detail: d,
  nights,
  channel,
  direct,
  lines,
  billMinor,
  t,
  locale,
}: {
  detail: ReservationDetail;
  nights: number;
  channel: string;
  direct: boolean;
  lines: readonly Line[];
  /** What the guest is charged for here, all in all. */
  billMinor: number;
  t: T;
  locale: string;
}) {
  const cash = (minor: number) => exactMoney(minor, d.currency, locale);
  const f = d.financials;
  const nightly = d.rooms.length === 1 ? (d.rooms[0]?.days ?? []) : [];
  const price = nightly[0] ? Number(nightly[0].amountMinor) : null;
  const uniform = price !== null && nightly.every((x) => Number(x.amountMinor) === price);
  const charges = chargesThatCount(lines);
  const gone = d.status === "cancelled";
  const row = (
    key: string,
    label: string,
    minor: number,
    look?: "less" | "sum" | "bill",
    off = false,
  ) => (
    <div
      key={key}
      className={cn(
        "flex justify-between gap-4 border-b border-border/70 py-2.5 last:border-b-0",
        look === "less" && "text-muted",
        (look === "sum" || look === "bill") && "font-bold",
        off && "font-normal text-muted",
      )}
    >
      <dt className="min-w-0">{label}</dt>
      <dd className={cn("shrink-0 tabular-nums", off && "line-through")}>
        {cash(look === "less" ? -minor : minor)}
      </dd>
    </div>
  );
  return (
    <dl className="flex flex-col text-sm" data-testid="money">
      {row(
        "nights",
        uniform
          ? t("money.nightsTimes", { n: nights, price: cash(price) })
          : t("nights", { n: nights }),
        f.roomRevenueMinor,
        undefined,
        gone,
      )}
      {f.extrasMinor > 0 ? row("extras", t("extras"), f.extrasMinor, undefined, gone) : null}
      {f.taxesMinor > 0 ? row("taxes", t("taxes"), f.taxesMinor, undefined, gone) : null}
      {f.otaCommissionMinor > 0
        ? row("commission", t("money.commission", { channel }), f.otaCommissionMinor, "less", gone)
        : null}
      {f.withheldTaxesMinor > 0
        ? row("withheld", t("withheldTaxes", { channel }), f.withheldTaxesMinor, "less", gone)
        : null}
      {row(
        "total",
        direct ? t("money.total") : t("expectedPayout"),
        d.totalAmountMinor - f.withheldTaxesMinor - f.otaCommissionMinor,
        "sum",
        gone,
      )}
      {charges.map((c) => row(`${c.kind} ${c.description}`, c.description, c.amountMinor))}
      {charges.length > 0 || gone
        ? row(
            "bill",
            t(d.paymentCollect === "ota" ? "money.chargedHere" : "money.bill"),
            billMinor,
            "bill",
          )
        : null}
    </dl>
  );
}
