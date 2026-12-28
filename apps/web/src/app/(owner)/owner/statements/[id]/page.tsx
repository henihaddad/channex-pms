import { cache } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { periodName } from "@pms/jobs";
import Link from "@/components/link";
import { PrintButton } from "@/components/print-button";
import {
  EveryLine,
  onScreen,
  StatementItems,
  StatementNotes,
  StatementStays,
  StatementSum,
  StatementTalk,
} from "@/components/statement-view";
import {
  buttonClasses,
  Card,
  Chip,
  Label,
  PageTitle,
  SubmitButton,
  Textarea,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { capital, dateThere, dayMonth } from "@/lib/format";
import { disputeStatementAction, loadPortalStatement } from "../../portal.actions";

/** One read per request: the title and the page share it, so the audited read is logged once. */
const statement = cache((id: string) => guard(() => loadPortalStatement({ id })));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t, locale] = await Promise.all([params, getTranslations("owner"), getLocale()]);
  const st = await statement(id).catch(() => null);
  return {
    title: st
      ? t("statementTitle", {
          period: periodName(st.periodFrom, st.periodTo, locale),
          property: st.propertyTitle,
        })
      : t("nav.statements"),
  };
}

/**
 * "Why is my March payment lower?" answered line by line, without a phone call (spec 17 §17.7;
 * persona: the owner). The amount first, then how it adds up, the stays, everything else, and what
 * was agreed: the same reading as the PDF (STMT-11), and it prints as it stands.
 */
export default async function OwnerStatement({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [t, locale] = await Promise.all([getTranslations("owner"), getLocale()]);
  const st = await statement(id);
  if (!st) notFound();
  const view = onScreen(st, locale);
  const { paper, words: w, money: fmt } = view;
  const at = st.state === "paid" ? st.paidAt : st.sentAt;
  const when = at && dateThere(at, st.timezone);
  return (
    <div className="flex flex-col gap-5" data-testid="owner-statement-detail">
      <div>
        <Link
          href="/owner/statements"
          className="text-sm font-medium text-muted hover:text-foreground print:hidden"
        >
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ‹
          </span>{" "}
          {t("nav.statements")}
        </Link>
        <PageTitle className="mt-1">{capital(paper.period, locale)}</PageTitle>
        <p className="mt-1 text-muted">
          <bdi>{st.propertyTitle}</bdi>
        </p>
      </div>

      <Card contentClassName="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <p className="text-sm text-muted">
            {paper.dueMinor > 0 ? t("dueToYou") : t("nothingDue")}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <strong
              className="font-display text-[34px] leading-none font-extrabold tracking-tight tabular-nums"
              data-testid="owner-net-due"
            >
              {fmt(paper.dueMinor)}
            </strong>
            {/* the line above says that nothing is due; "ready" would promise a transfer */}
            {st.state !== "paid" && paper.payableMinor <= 0 ? (
              when ? (
                <Chip size="sm">{t("sentOn", { date: dayMonth(when, locale) })}</Chip>
              ) : null
            ) : (
              <Chip color={st.state === "paid" ? "success" : "accent"} size="sm">
                {when
                  ? t(st.state === "paid" ? "statePaidOn" : "stateSentOn", {
                      date: dayMonth(when, locale),
                    })
                  : t(st.state === "paid" ? "statePaid" : "stateReady")}
              </Chip>
            )}
          </p>
          {paper.payableMinor <= 0 && paper.carriedMinor !== 0 ? (
            <p className="mt-2 text-sm text-muted" data-testid="owner-carried">
              {t(paper.carriedMinor < 0 ? "carriedOwed" : "carried")}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton label={t("print")} variant="secondary" />
          {st.pdfRef ? (
            <a
              className={buttonClasses("secondary", "sm")}
              href={st.pdfRef}
              download={`statement-${st.periodFrom.slice(0, 7)}.pdf`}
              data-testid="owner-pdf"
            >
              {t("download")}
            </a>
          ) : null}
        </div>
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
        <div className="flex flex-col gap-5 lg:col-start-2 lg:row-start-1">
          <Card title={w.paper.howTitle}>
            <StatementSum rows={paper.sum} money={fmt}>
              <dt className="border-t-2 border-foreground pt-3 font-semibold">{t("dueToYou")}</dt>
              <dd className="border-t-2 border-foreground pt-3 text-end font-semibold tabular-nums">
                {fmt(paper.dueMinor)}
              </dd>
            </StatementSum>
          </Card>
          <Card contentClassName="flex flex-col gap-4">
            <StatementNotes view={view} />
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-5 lg:col-start-1 lg:row-start-1">
          <Card title={w.paper.stays}>
            <StatementStays view={view} />
          </Card>
          <Card title={w.paper.other} contentClassName="flex flex-col gap-4">
            <StatementItems
              view={view}
              empty={t("noOtherLines")}
              more={(item) =>
                item.kind === "expense" &&
                item.expenseId &&
                st.receipts.includes(item.expenseId) ? (
                  <a
                    href={`/owner/receipts/${item.expenseId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm font-semibold text-accent hover:underline print:hidden"
                    data-testid="line-receipt"
                  >
                    {t("receipt")}
                  </a>
                ) : null
              }
            />
            <div className="print:hidden">
              <EveryLine
                view={view}
                title={t("everyLine", { n: paper.every.length })}
                testId="owner-lines"
              />
            </div>
          </Card>
          <Card
            className="print:hidden"
            title={t("dispute")}
            contentClassName="flex flex-col gap-4"
          >
            <StatementTalk
              said={st.conversation}
              you={t("you")}
              other={t("yourManager")}
              timeZone={st.timezone}
              locale={locale}
              testId="owner-conversation"
            />
            {st.disputeState === "open" && st.conversation.at(-1)?.mine !== false ? (
              <p className="text-sm font-medium" data-testid="dispute-open">
                {t("disputeOpenText")}
              </p>
            ) : st.disputeState === "resolved" ? (
              <p className="text-sm text-success-soft-foreground">{t("disputeResolved")}</p>
            ) : null}
            <form
              key={st.conversation.length}
              action={disputeStatementAction}
              className="flex flex-col gap-3"
            >
              <input type="hidden" name="id" value={st.id} />
              {st.conversation.length === 0 ? (
                <p className="text-sm text-muted" id="dispute-hint">
                  {t("disputeHint")}
                </p>
              ) : null}
              <div>
                <Label htmlFor="dispute-reason">
                  {t(st.conversation.length === 0 ? "disputeReason" : "disputeMore")}
                </Label>
                <Textarea
                  id="dispute-reason"
                  name="reason"
                  rows={3}
                  required
                  aria-describedby={st.conversation.length === 0 ? "dispute-hint" : undefined}
                  data-testid="dispute-reason"
                />
              </div>
              <div>
                <SubmitButton
                  variant="secondary"
                  testId="send-dispute"
                  pendingLabel={t("sendingDispute")}
                >
                  {t("sendDispute")}
                </SubmitButton>
              </div>
            </form>
          </Card>
        </div>
      </div>
    </div>
  );
}
