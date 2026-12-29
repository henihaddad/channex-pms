import { getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { listPayouts } from "../owners.actions";
import { PayoutLine } from "../payout-line";

export async function generateMetadata() {
  const t = await getTranslations("owners");
  return { title: t("payouts") };
}

/** Payouts (PAY-1..3): state per statement, four-eyes queue, provider reasons on failure. */
export default async function PayoutsPage() {
  const t = await getTranslations("owners");
  const { payouts: rows, me } = await guard(() => listPayouts());
  return (
    <div className="space-y-4">
      <PageHeader title={t("payouts")} />
      <Card>
        {rows.length === 0 ? (
          <EmptyState
            title={t("noPayouts")}
            description={t("noPayoutsHint")}
            action={
              <LinkButton href="/owners/statements" size="sm">
                {t("openStatements")}
              </LinkButton>
            }
          />
        ) : null}
        {rows.map((p) => (
          <PayoutLine key={p.id} payout={p} me={me} withOwner />
        ))}
      </Card>
    </div>
  );
}
