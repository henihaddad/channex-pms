import { chargesThatCount, nobodyCame, type Charge, type NamedAmount } from "@pms/core";
import type { FolioView, ReservationDetail } from "@pms/db";
import { cn } from "@/components/ui";
import { asWritten, exactMoney } from "@/lib/format";
import { listWords } from "@/lib/nights";
import { chargeWords } from "./charge-words";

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
  unusedMinor,
  t,
  locale,
}: {
  detail: ReservationDetail;
  nights: number;
  channel: string;
  lines: readonly Line[];
  /** What the guest is charged for here, all in all. */
  billMinor: number;
  /** What of the price nobody pays: the nights of guests who never came. */
  unusedMinor: number;
  t: T;
  locale: string;
}) {
  const cash = (minor: number) => exactMoney(minor, d.currency, locale);
  const f = d.financials;
  const nightly = d.rooms.length === 1 ? (d.rooms[0]?.days ?? []) : [];
  const price = nightly[0] ? Number(nightly[0].amountMinor) : null;
  const uniform = price !== null && nightly.every((x) => Number(x.amountMinor) === price);
  const charges = chargesThatCount(lines);
  const m = f.makeup;
  const services = chargesThatCount(
    m.services.map((x) => ({ kind: "service", description: x.name, amountMinor: x.amountMinor })),
  );
  const keptMinor = m.kept.reduce((a, x) => a + x.amountMinor, 0);
  const named = (xs: readonly NamedAmount[]) =>
    listWords(
      xs.map((x) => `${x.name} ${cash(x.amountMinor)}`),
      locale,
    );
  const words = (c: Charge) => {
    const what = chargeWords(c, t);
    return c.times > 1 ? `${what} × ${c.times}` : what;
  };
  // a channel that collects keeps its part first; otherwise the guest pays all of it here
  const collected = d.paymentCollect === "ota";
  // nobody comes any more: the price is what it would have been. A channel that collected it for a
  // guest who never came still pays it out, until it says otherwise.
  const gone =
    d.status === "cancelled" || (!collected && nobodyCame(d.rooms.map((r) => r.stayState)));
  const unused = gone ? 0 : unusedMinor;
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
        {m.taxes.map((x) => row(`tax ${x.name}`, x.name, x.amountMinor, undefined, gone))}
        {m.otherMinor !== 0 && !gone
          ? row("other", t("money.unexplained", { channel }), m.otherMinor)
          : null}
        {collected && f.otaCommissionMinor > 0
          ? row(
              "commission",
              t("money.commission", { channel }),
              f.otaCommissionMinor,
              "less",
              gone,
            )
          : null}
        {keptMinor > 0
          ? row("withheld", t("withheldTaxes", { channel }), keptMinor, "less", gone)
          : null}
        {row(
          "total",
          collected ? t("expectedPayout") : t("money.total"),
          d.totalAmountMinor - keptMinor - (collected ? f.otaCommissionMinor : 0),
          "sum",
          gone,
        )}
        {unused > 0 ? row("unused", t("money.unused"), unused, "less") : null}
        {charges.map((c) => row(`${c.kind} ${c.description}`, words(c), c.amountMinor))}
        {charges.length > 0 || unused > 0 || gone
          ? row("bill", t(collected ? "money.chargedHere" : "money.bill"), billMinor, "bill")
          : null}
      </dl>
      {gone ? null : (
        <TaxNotes
          within={m.within.length ? t("money.within", { list: named(m.within) }) : null}
          beside={m.beside.length ? t("money.beside", { list: named(m.beside), channel }) : null}
          paidThere={
            m.keptBeside.length
              ? t("money.paidThere", { list: named(m.keptBeside), channel })
              : null
          }
        />
      )}
      {d.terms.promotions.length > 0 && !gone ? (
        <p className="mt-1 text-xs text-muted" data-testid="promotions">
          {t("terms.promotions", { channel, list: listWords(d.terms.promotions, locale) })}
        </p>
      ) : null}
      {d.terms.paymentInstructions.length > 0 && !gone ? (
        <p className="mt-1 text-xs text-muted" data-testid="about-payment">
          {t("terms.aboutPayment", {
            channel,
            text: asWritten(locale, d.terms.paymentInstructions.join(" ")),
          })}
        </p>
      ) : null}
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

/** What is said about taxes that no line of the sum shows. */
function TaxNotes(notes: {
  within: string | null;
  beside: string | null;
  paidThere: string | null;
}) {
  const said = Object.entries(notes).filter((x): x is [string, string] => x[1] !== null);
  if (said.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-col gap-1 text-xs text-muted" data-testid="tax-notes">
      {said.map(([key, words]) => (
        <li key={key}>{words}</li>
      ))}
    </ul>
  );
}
