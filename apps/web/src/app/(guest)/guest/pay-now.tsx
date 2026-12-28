import { SubmitButton } from "@/components/ui";
import { day } from "@/lib/format";
import { money2 } from "../../(book)/book/labels";
import { payNowAction } from "./guest.actions";

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * What is still open can be paid at once (spec 10 §10.4c), and a guest who pays in parts sees when
 * the next one is asked for, so that no message about money comes as a surprise.
 */
export function PayNow({
  openMinor,
  ahead,
  currency,
  locale,
  t,
}: {
  openMinor: number;
  ahead: ReadonlyArray<{ dueOn: string; amountMinor: number }>;
  currency: string;
  locale: string;
  t: Say;
}) {
  const cur = (minor: number) => money2(minor, currency, locale);
  return (
    <div className="mt-1 flex flex-col gap-3">
      {ahead.length > 0 ? (
        <div className="rounded-xl bg-default p-3 text-[13px]" data-testid="payments-ahead">
          <p className="font-semibold">{t("paymentsAhead")}</p>
          <ul className="mt-1 flex flex-col gap-1 text-muted">
            {ahead.map((i) => (
              <li
                key={`${i.dueOn}:${String(i.amountMinor)}`}
                className="flex justify-between gap-3"
              >
                <span>{day(i.dueOn, locale)}</span>
                <span className="tabular-nums">{cur(i.amountMinor)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <form action={payNowAction}>
        <SubmitButton size="md" pendingLabel={t("openingPayment")} testId="pay-now">
          {t("payNow", { amount: cur(openMinor) })}
        </SubmitButton>
      </form>
    </div>
  );
}
