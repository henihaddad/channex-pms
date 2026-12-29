import { getLocale, getTranslations } from "next-intl/server";
import type { TransactionRow } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Chip, cn } from "@/components/ui";
import { exactMoney, signed, written } from "@/lib/format";
import { wayText } from "@/server/transactions";

type Tone = "warning" | "accent" | "danger";

/** Only what is still open is worth a word: money that came in and a payout that arrived need none. */
const OPEN: Readonly<Record<string, { word: string; tone: Tone }>> = {
  "refund.refunding": { word: "refunding", tone: "accent" },
  "refund.failed": { word: "notBack", tone: "danger" },
  "expense.submitted": { word: "toApprove", tone: "warning" },
  "owner_payout.pending": { word: "pending", tone: "warning" },
  "owner_payout.awaiting_approval": { word: "pending", tone: "warning" },
  "owner_payout.in_transit": { word: "sending", tone: "accent" },
  "owner_payout.failed": { word: "failed", tone: "danger" },
};

/** "Friday 27 November"; a day of another year says which. */
const dayHead = (iso: string, today: string, locale: string): string =>
  written(
    new Date(`${iso}T00:00:00Z`),
    {
      ...{ weekday: "long", day: "numeric", month: "long" },
      ...(iso.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    },
    locale,
  );

/**
 * Money in and out as a bank shows it (spec 11 FIN-9): by day, who first, then what it was and
 * where, a signed amount, and a word only where something is still open.
 */
export async function Transactions({
  rows,
  today,
}: {
  rows: readonly TransactionRow[];
  today: string;
}) {
  const [t, locale] = await Promise.all([getTranslations("financials"), getLocale()]);
  if (rows.length === 0)
    return (
      <p className="text-sm text-muted" data-testid="transactions">
        {t("noTransactions")}
      </p>
    );
  const days: Array<{ date: string; rows: TransactionRow[] }> = [];
  for (const r of rows) {
    const last = days.at(-1);
    if (last?.date === r.date) last.rows.push(r);
    else days.push({ date: r.date, rows: [r] });
  }
  return (
    <div className="flex flex-col gap-5" data-testid="transactions">
      {days.map((d) => (
        <section key={d.date}>
          <h3 className="border-b border-border pb-1.5 font-sans text-xs font-semibold text-muted">
            {dayHead(d.date, today, locale)}
          </h3>
          <ul>
            {d.rows.map((r) => (
              <Movement key={r.id} r={r} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

async function Movement({ r }: { r: TransactionRow }) {
  const [t, locale] = await Promise.all([getTranslations("financials"), getLocale()]);
  const what =
    r.kind === "expense"
      ? t.has(`category.${r.category}`)
        ? t(`category.${r.category}`)
        : r.category
      : t(`tx.${r.kind}`);
  const open = OPEN[`${r.kind}.${r.state}`];
  const name = <bdi className="wrap-anywhere">{r.party ?? what}</bdi>;
  return (
    <li
      data-testid="transaction-row"
      data-kind={r.kind}
      className="flex items-start justify-between gap-4 border-b border-border py-2.5 last:border-b-0"
    >
      <div className="min-w-0 text-sm font-semibold text-foreground">
        {r.bookingId ? (
          <Link href={`/reservations/${r.bookingId}`} className="hover:underline">
            {name}
          </Link>
        ) : (
          name
        )}
        <p className="text-xs font-normal wrap-anywhere text-muted">
          <Dotted
            parts={[
              r.party && what,
              r.method && wayText(r.method, t),
              r.propertyTitle,
              r.reference && (
                <span key="code" className="whitespace-nowrap">
                  {r.reference}
                </span>
              ),
              r.note,
            ]}
          />
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <bdi
          dir="ltr"
          className={cn(
            "text-sm font-semibold tabular-nums",
            r.movedMinor > 0 && "text-success",
            r.movedMinor === 0 && "text-muted",
          )}
        >
          {signed(r.amountMinor, exactMoney(Math.abs(r.amountMinor), r.currency, locale), locale)}
        </bdi>
        {open ? (
          <Chip color={open.tone} size="sm">
            {t(`txState.${open.word}`)}
          </Chip>
        ) : null}
      </div>
    </li>
  );
}
