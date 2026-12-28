import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Chip } from "@/components/ui";
import { dotted, longDay, signedMoney } from "@/lib/format";
import type { TransactionRow } from "./financials.actions";

type Tone = "warning" | "info" | "default" | "danger";

/** What is worth a word about a row; a payment that came in and a payout that went out need none. */
const NOTES: Record<string, { label: string; tone: Tone }> = {
  "payment.held": { label: "held", tone: "info" },
  "payment.released": { label: "released", tone: "default" },
  "payment.failed": { label: "refused", tone: "danger" },
  // a refund on its way, and one the card processor refused, are not money given back yet
  "refund.refunding": { label: "refunding", tone: "info" },
  "refund.failed": { label: "refused", tone: "danger" },
  "expense.submitted": { label: "toApprove", tone: "warning" },
  "owner_payout.pending": { label: "pending", tone: "warning" },
  "owner_payout.awaiting_approval": { label: "pending", tone: "warning" },
  "owner_payout.in_transit": { label: "sending", tone: "info" },
  "owner_payout.failed": { label: "failed", tone: "danger" },
};

/**
 * Money in and out as a bank shows it (spec 11 §11.5b): by day, who first, then what and where, a
 * signed amount, and a word only where something is still open.
 */
export async function Transactions({
  rows,
  year,
  testId = "transactions",
}: {
  rows: TransactionRow[];
  /** The year it is now: a day in another one says so. */
  year: string;
  testId?: string;
}) {
  const [t, locale] = await Promise.all([getTranslations("financials"), getLocale()]);
  if (rows.length === 0)
    return (
      <p className="text-sm text-muted" data-testid={testId}>
        {t("noTransactions")}
      </p>
    );
  const word = (group: "method" | "category", key: string) =>
    t.has(`${group}.${key}`) ? t(`${group}.${key}`) : key;
  const what = (r: TransactionRow): string =>
    r.kind === "expense"
      ? word("category", r.method)
      : r.kind === "owner_payout"
        ? t("tx.payout")
        : t(`tx.${r.kind}`, { method: word("method", r.method) });
  const days: Array<{ date: string; rows: TransactionRow[] }> = [];
  for (const r of rows) {
    const last = days.at(-1);
    if (last?.date === r.date) last.rows.push(r);
    else days.push({ date: r.date, rows: [r] });
  }
  return (
    <div className="flex flex-col gap-5" data-testid={testId}>
      {days.map((d) => (
        <section key={d.date} className="flex flex-col">
          <h3 className="border-b border-border pb-1.5 text-xs font-semibold text-muted">
            {longDay(d.date, locale)}
            {d.date.startsWith(year) ? null : ` ${d.date.slice(0, 4)}`}
          </h3>
          <ul>
            {d.rows.map((r) => {
              const note = NOTES[`${r.kind}.${r.state}`];
              const name = r.party ?? what(r);
              return (
                <li
                  key={r.id}
                  data-testid="transaction-row"
                  data-kind={r.kind}
                  className="flex items-start justify-between gap-4 border-b border-border py-2.5 last:border-b-0"
                >
                  <div className="min-w-0">
                    {r.bookingId ? (
                      <Link
                        href={`/reservations/${r.bookingId}#money`}
                        className="text-sm font-semibold text-foreground hover:underline"
                      >
                        <bdi>{name}</bdi>
                      </Link>
                    ) : (
                      <bdi className="text-sm font-semibold text-foreground">{name}</bdi>
                    )}
                    <p className="text-xs wrap-anywhere text-muted">
                      {dotted(locale, r.party && what(r), r.propertyTitle)}
                      {r.reference ? (
                        <>
                          {" · "}
                          {/* a booking code stays in one piece; what an expense was for may wrap */}
                          <bdi className={/\s/.test(r.reference) ? undefined : "whitespace-nowrap"}>
                            {r.reference}
                          </bdi>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-sm font-semibold tabular-nums">
                      {signedMoney(r.amountMinor, r.currency, locale)}
                    </span>
                    {note ? (
                      <Chip color={note.tone} size="sm">
                        {t(`txState.${note.label}`)}
                      </Chip>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
