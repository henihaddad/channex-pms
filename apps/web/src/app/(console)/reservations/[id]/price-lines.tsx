import { chargesThatCount, type Charge } from "@pms/core";
import type { FolioView, ReservationDetail } from "@pms/db";
import { cn } from "@/components/ui";
import { exactMoney } from "@/lib/format";

type T = (key: string, values?: Record<string, string | number>) => string;
type Line = FolioView["lines"][number];

/**
 * What the stay costs, line by line, down to the number everything else on the card is measured
 * against: the price as it was booked, what was charged here since, and the bill.
 */
export function PriceLines({
  detail: d,
  nights,
  channel,
  lines,
  billMinor,
  t,
  locale,
}: {
  detail: ReservationDetail;
  nights: number;
  channel: string;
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
  const services = chargesThatCount(
    f.services.map((x) => ({ kind: "service", description: x.name, amountMinor: x.amountMinor })),
  );
  const words = (c: Charge) => (c.times > 1 ? `${c.description} × ${c.times}` : c.description);
  const gone = d.status === "cancelled";
  // a channel that collects keeps its part first; otherwise the guest pays all of it here
  const collected = d.paymentCollect === "ota";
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
    <div>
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
        {services.map((x) =>
          row(`service ${x.description}`, words(x), x.amountMinor, undefined, gone),
        )}
        {f.taxesMinor > 0 ? row("taxes", t("taxes"), f.taxesMinor, undefined, gone) : null}
        {collected && f.otaCommissionMinor > 0
          ? row(
              "commission",
              t("money.commission", { channel }),
              f.otaCommissionMinor,
              "less",
              gone,
            )
          : null}
        {f.withheldTaxesMinor > 0
          ? row("withheld", t("withheldTaxes", { channel }), f.withheldTaxesMinor, "less", gone)
          : null}
        {row(
          "total",
          collected ? t("expectedPayout") : t("money.total"),
          d.totalAmountMinor - f.withheldTaxesMinor - (collected ? f.otaCommissionMinor : 0),
          "sum",
          gone,
        )}
        {charges.map((c) => row(`${c.kind} ${c.description}`, words(c), c.amountMinor))}
        {charges.length > 0 || gone
          ? row("bill", t(collected ? "money.chargedHere" : "money.bill"), billMinor, "bill")
          : null}
      </dl>
      {!collected && !gone && f.otaCommissionMinor > 0 ? (
        <p className="mt-1 text-xs text-muted" data-testid="commission">
          {t("money.commissionNote", {
            channel,
            amount: cash(f.otaCommissionMinor),
            left: cash(billMinor - f.otaCommissionMinor),
          })}
        </p>
      ) : null}
    </div>
  );
}
