import { getLocale, getTranslations } from "next-intl/server";
import type { PayoutRow } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { SensitiveForm } from "@/components/password-again";
import { Chip, SubmitButton } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { payoutReason } from "@/lib/payout-reason";
import { approvePayoutAction } from "./owners.actions";

const TONE = { paid: "success", in_transit: "info", failed: "danger" } as const;

/** One payout, on the payouts page and beside its statement: how much, how, and what stands in its way (PAY-2). */
export async function PayoutLine({
  payout: p,
  me,
  withOwner = false,
}: {
  payout: PayoutRow;
  /** Who is looking: whoever started a payout cannot be its second person (PAY-1). */
  me: string;
  withOwner?: boolean;
}) {
  const [t, tf, locale] = await Promise.all([
    getTranslations("owners"),
    getTranslations("financials.method"),
    getLocale(),
  ]);
  const method = tf.has(p.method as "card") ? tf(p.method as "card") : p.method;
  const reference = p.reference ?? p.providerRef;
  const waits = p.state === "awaiting_approval";
  const mayApprove = p.initiatedBy !== me;
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-t border-border py-2.5 text-sm first:border-t-0 first:pt-0 last:pb-0"
      data-testid="payout-row"
      data-state={p.state}
    >
      <div className="min-w-0 flex-1 basis-48">
        {withOwner ? (
          <Link
            className="font-semibold text-foreground hover:underline"
            href={`/owners/statements/${p.statementId}`}
          >
            <bdi>{p.ownerName}</bdi>
          </Link>
        ) : null}
        <p className={withOwner ? "text-muted" : undefined}>
          <Dotted
            parts={[
              <bdi key="amount" dir="ltr" className="tabular-nums">
                {exactMoney(p.amountMinor, p.currency, locale)}
              </bdi>,
              method,
              reference ? (
                <span key="reference" className="wrap-anywhere">
                  {reference}
                </span>
              ) : null,
            ]}
          />
        </p>
        {p.failureReason ? (
          <p className="mt-0.5 text-danger">{payoutReason(p.failureReason, t)}</p>
        ) : null}
        {waits && !mayApprove ? <p className="mt-0.5">{t("approvedByAnother")}</p> : null}
      </div>
      {waits && mayApprove ? (
        <SensitiveForm action={approvePayoutAction} className="shrink-0">
          <input type="hidden" name="id" value={p.id} />
          <SubmitButton variant="secondary" size="sm" testId="approve-payout">
            {t("approvePayout")}
          </SubmitButton>
        </SensitiveForm>
      ) : (
        <Chip color={TONE[p.state as keyof typeof TONE] ?? "warning"} size="sm">
          {t.has(`payoutStates.${p.state}` as "payoutStates.paid")
            ? t(`payoutStates.${p.state}` as "payoutStates.paid")
            : p.state}
        </Chip>
      )}
    </div>
  );
}
