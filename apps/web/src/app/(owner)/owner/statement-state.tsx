import { getLocale, getTranslations } from "next-intl/server";
import type { StatementRow } from "@pms/db";
import { Chip } from "@/components/ui";
import { dateThere, dayMonth } from "@/lib/format";

/** What a statement pays out: less than its net due when a small amount waits for the next one. */
export const payableOf = (s: Pick<StatementRow, "totals">): number =>
  Number(s.totals.payable ?? s.totals.netDue ?? 0);

/** Where a statement stands, as its owner needs to know it: open question, paid, on its way, or nothing due. */
export async function StatementState({
  s,
}: {
  s: Pick<StatementRow, "totals" | "state" | "disputeState" | "sentAt" | "timezone">;
}) {
  const [t, locale] = await Promise.all([getTranslations("owner"), getLocale()]);
  if (s.disputeState === "open")
    return (
      <Chip color="warning" size="sm">
        {t("disputeOpen")}
      </Chip>
    );
  if (s.state === "paid")
    return (
      <Chip color="success" size="sm">
        {t("statePaid")}
      </Chip>
    );
  if (payableOf(s) <= 0) return <Chip size="sm">{t("nothingDue")}</Chip>;
  return (
    <Chip color="accent" size="sm">
      {s.sentAt
        ? t("stateSentOn", { date: dayMonth(dateThere(s.sentAt, s.timezone), locale) })
        : t("stateReady")}
    </Chip>
  );
}
