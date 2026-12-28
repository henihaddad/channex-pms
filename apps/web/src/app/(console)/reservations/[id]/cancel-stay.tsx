import type { ReactNode } from "react";
import type { CancellationPreview } from "@pms/jobs";
import { ConfirmSubmit } from "@/components/ui";
import type { CancellationTerms } from "@/server/money";
import { cancelDirectBookingAction } from "../reservations.actions";

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * Cancels a booking that was made here. The dialog names the sums before anything happens: the
 * fee of this home's own policy, and what goes back to the guest or is still owed with it and
 * without it (Nielsen #5; persona: reservations, owner-operator).
 */
export function CancelStay({
  terms,
  hidden,
  cur,
  words,
  t,
}: {
  terms: CancellationTerms;
  hidden: ReactNode;
  cur: (minor: number) => string;
  words: Record<"title" | "body" | "confirm" | "keep" | "pending" | "named", string>;
  t: Say;
}) {
  const after = (x: CancellationPreview) =>
    x.backMinor > 0
      ? t("back", { amount: cur(x.backMinor) })
      : x.dueMinor > 0
        ? t("owes", { amount: cur(x.dueMinor) })
        : t("even");
  const { charged, waived } = terms;
  const option = (value: "policy" | "none", label: string, x: CancellationPreview) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-control border border-border px-3 py-2.5 text-foreground has-checked:border-accent has-checked:bg-selected">
      <input
        type="radio"
        name="fee"
        value={value}
        defaultChecked={value === "policy"}
        className="mt-1 accent-accent"
        data-testid={`fee-${value}`}
      />
      <span>
        <span className="block font-semibold">{label}</span>
        <span className="inline-block text-muted first-letter:uppercase">{after(x)}</span>
      </span>
    </label>
  );
  return (
    <form action={cancelDirectBookingAction}>
      {hidden}
      <ConfirmSubmit
        size="md"
        className="w-full"
        title={words.title}
        body={
          <div className="flex flex-col gap-3">
            <p>{words.body}</p>
            <p className="text-foreground" data-testid="cancel-paid">
              {t("paid", { amount: cur(charged.paidMinor) })}{" "}
              {waived ? "" : `${t("noFee")} ${after(charged)}.`}
            </p>
            {waived ? (
              <fieldset className="flex flex-col gap-2" data-testid="cancel-fee">
                <legend className="sr-only">{t("choose")}</legend>
                {option("policy", t("withFee", { fee: cur(charged.feeMinor) }), charged)}
                {option("none", t("withoutFee"), waived)}
              </fieldset>
            ) : null}
            {charged.backMinor > 0 || (waived?.backMinor ?? 0) > 0 ? <p>{t("next")}</p> : null}
          </div>
        }
        confirmLabel={words.confirm}
        cancelLabel={words.keep}
        pendingLabel={words.pending}
        aria-label={words.named}
        testId="cancel-reservation"
      >
        {words.confirm}
      </ConfirmSubmit>
    </form>
  );
}
