import { getLocale, getTranslations } from "next-intl/server";
import { reportLanguage, reportWords } from "@pms/core";
import Link from "@/components/link";
import { Chip, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { day, dotted } from "@/lib/format";
import type { MailedReport } from "@/server/report-mails";
import { resumeMailAction, stopMailAction } from "./reports.actions";

/** The reports that go out by themselves: what, to whom, how often, and when next. */
export async function Mails({
  mails,
  named = true,
}: {
  mails: readonly MailedReport[];
  /** False on the report's own page: its name is the title there. */
  named?: boolean;
}) {
  const [t, locale] = await Promise.all([getTranslations("reports"), getLocale()]);
  const { reports, allProperties } = reportWords(reportLanguage(locale));
  return (
    <ul className="flex flex-col divide-y divide-border/70" data-testid="mails">
      {mails.map((m) => {
        const name = m.name || reports[m.key].name;
        const to = m.recipients.join(", ");
        return (
          <li
            key={m.id}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            data-testid="mail-row"
          >
            <div className="min-w-0 flex-[1_1_16rem] text-sm">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-foreground">
                {named ? (
                  <Link href={`/reports/${m.key}#email`} className="hover:underline">
                    {name}
                  </Link>
                ) : (
                  t(`mail.${m.cadence}`)
                )}
                {m.enabled ? null : (
                  <Chip size="sm" color="warning">
                    {t("mail.stopped")}
                  </Chip>
                )}
              </p>
              <p className="wrap-anywhere text-muted">
                {dotted(
                  locale,
                  named && t(`mail.${m.cadence}`),
                  m.property ?? allProperties,
                  t(m.format === "xlsx" ? "excel" : m.format),
                )}
              </p>
              <p className="wrap-anywhere text-muted">
                <bdi>{to}</bdi>
              </p>
              <p className="text-muted">
                {m.enabled
                  ? t("mail.next", { day: day(m.next.toString(), locale) })
                  : t("mail.stoppedWhy")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {m.enabled ? null : (
                <form action={resumeMailAction}>
                  <input type="hidden" name="id" value={m.id} />
                  <SubmitButton variant="secondary" size="sm">
                    {t("mail.resume")}
                  </SubmitButton>
                </form>
              )}
              <form action={stopMailAction}>
                <input type="hidden" name="id" value={m.id} />
                <ConfirmSubmit
                  variant="ghost"
                  title={t("mail.removeTitle")}
                  body={t("mail.removeBody", { name, list: to })}
                  confirmLabel={t("mail.removeConfirm")}
                  cancelLabel={t("mail.keep")}
                  testId="stop-mail"
                >
                  {t("mail.remove")}
                </ConfirmSubmit>
              </form>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
