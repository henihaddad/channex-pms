import type { ReactNode } from "react";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { periodName } from "@pms/jobs";
import { Alert, Card, Chip, ConfirmSubmit, DataTable, PageHeader, cn } from "@/components/ui";
import { amounts } from "@/components/finance";
import { capital, money } from "@/lib/format";
import { guard } from "@/server/guard";
import { approveStatementsAction, listStatements, sendStatementsAction } from "../owners.actions";

export async function generateMetadata() {
  const t = await getTranslations("owners");
  return { title: t("statements") };
}

const STATES = ["draft", "approved", "sent", "paid"] as const;
const STATE_TONE: Record<string, "warning" | "info" | "success" | "default"> = {
  draft: "warning",
  approved: "info",
  sent: "success",
  paid: "success",
};
/** As many as one press approves or sends, so that it stays a matter of seconds. */
const AT_ONCE = 100;

type Row = Awaited<ReturnType<typeof listStatements>>["rows"][number];

/** Statement list (STMT-5): drafts to review, approved waiting to send, sent awaiting payout. */
export default async function StatementsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("owners");
  const locale = await getLocale();
  const state = STATES.find((s) => s === sp.state) ?? null;
  const { rows, sentAfterDays } = await guard(() => listStatements({ state }));
  const chip = (value: string | null, label: string) => (
    <Link
      key={value ?? "all"}
      href={value ? `/owners/statements?state=${value}` : "/owners/statements"}
      aria-current={state === value ? "page" : undefined}
      className={cn(
        "inline-flex h-9 items-center rounded-full border px-3.5 text-sm font-semibold transition-colors pointer-coarse:h-11",
        state === value
          ? "border-foreground bg-foreground text-background"
          : "border-border bg-surface text-foreground hover:bg-default",
      )}
    >
      {label}
    </Link>
  );
  const sum = (key: string, s: Row) => money(Number(s.totals[key] ?? 0), s.currency, locale);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("statements")} description={t("several.lead")} />
      <Outcome sent={Number(sp.sent) || 0} failed={Number(sp.failed) || 0} />
      <nav className="flex flex-wrap gap-2" aria-label={t("filter")}>
        {chip(null, t("anyState"))}
        {STATES.map((s) => chip(s, t(`statementState.${s}`)))}
      </nav>
      <NextStep rows={rows} sentAfterDays={sentAfterDays} />
      <Card>
        <DataTable
          stack
          rowTestId="statement-row"
          columns={[
            t("period"),
            t("owner"),
            t("property"),
            { label: t("accommodation"), align: "end" },
            { label: t("totals.netDue"), align: "end" },
            t("statement"),
          ]}
          empty={t("noStatements")}
          rows={rows.map((s) => [
            <Link
              key="period"
              className="font-semibold hover:underline"
              href={`/owners/statements/${s.id}`}
            >
              {capital(periodName(s.periodFrom, s.periodTo, locale), locale)}
            </Link>,
            <bdi key="owner">{s.ownerName}</bdi>,
            <bdi key="home">{s.propertyTitle}</bdi>,
            sum("grossRevenue", s),
            sum("netDue", s),
            <span key="state" className="inline-flex flex-wrap gap-1">
              <Chip color={STATE_TONE[s.state] ?? "default"} size="sm">
                {t(`statementState.${s.state}`)}
              </Chip>
              {s.disputeState === "open" ? (
                <Chip color="danger" size="sm">
                  {t("disputed")}
                </Chip>
              ) : null}
              {s.anomalies.length ? (
                <Chip color="warning" size="sm">
                  {t("flags", { n: s.anomalies.length })}
                </Chip>
              ) : null}
            </span>,
          ])}
        />
      </Card>
    </div>
  );
}

/** What the last "send all" came to. */
async function Outcome({ sent, failed }: { sent: number; failed: number }) {
  const t = await getTranslations("owners.several");
  if (!sent && !failed) return null;
  return (
    <Alert tone={failed ? "warning" : "success"} data-testid="statements-sent">
      {sent ? <p>{t("sentOut", { n: sent })}</p> : null}
      {failed ? <p>{t("notSent", { n: failed })}</p> : null}
    </Alert>
  );
}

/** Month end in two presses: approve the drafts nothing is odd about, then send them. */
async function NextStep({ rows, sentAfterDays }: { rows: Row[]; sentAfterDays: number | null }) {
  const t = await getTranslations("owners.several");
  const locale = await getLocale();
  const drafts = rows.filter((s) => s.state === "draft");
  const clear = drafts.filter((s) => s.anomalies.length === 0).slice(0, AT_ONCE);
  const approved = rows.filter((s) => s.state === "approved").slice(0, AT_ONCE);
  if (drafts.length === 0 && approved.length === 0) return null;
  const forOwners = (list: Row[]) =>
    amounts(
      list.map((s) => ({ currency: s.currency, minor: Number(s.totals.netDue ?? 0) })),
      list[0]?.currency ?? "EUR",
      locale,
    );
  const bySelf =
    sentAfterDays === null
      ? t("whenYouSend")
      : t("bySelf", { days: String(sentAfterDays), n: sentAfterDays });
  return (
    <Card>
      <ul className="flex flex-col divide-y divide-border" data-testid="statements-next">
        {drafts.length ? (
          <Step
            title={t("drafts", { n: drafts.length })}
            hint={
              clear.length === 0
                ? t("allFlagged", { n: drafts.length })
                : clear.length === drafts.length
                  ? t("noneFlagged")
                  : t("someFlagged", { n: drafts.length - clear.length })
            }
          >
            {clear.length ? (
              <May do="statement:approve">
                <form action={approveStatementsAction}>
                  <Ids of={clear} />
                  <ConfirmSubmit
                    variant="secondary"
                    testId="approve-several"
                    title={t("approveTitle", { n: clear.length })}
                    body={`${t("approveBody", { n: clear.length, amount: `\u2068${forOwners(clear)}\u2069` })} ${bySelf}`}
                    confirmLabel={t("approve", { n: clear.length })}
                    cancelLabel={t("notYet")}
                  >
                    {t("approve", { n: clear.length })}
                  </ConfirmSubmit>
                </form>
              </May>
            ) : null}
          </Step>
        ) : null}
        {approved.length ? (
          <Step title={t("approved", { n: approved.length })} hint={bySelf}>
            <May do="statement:send">
              <form action={sendStatementsAction}>
                <Ids of={approved} />
                <ConfirmSubmit
                  variant="primary"
                  testId="send-several"
                  title={t("sendTitle", { n: approved.length })}
                  body={t("sendBody")}
                  confirmLabel={t("send", { n: approved.length })}
                  cancelLabel={t("notYet")}
                  pendingLabel={t("sending")}
                >
                  {t("send", { n: approved.length })}
                </ConfirmSubmit>
              </form>
            </May>
          </Step>
        ) : null}
      </ul>
    </Card>
  );
}

function Step({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-64 text-sm">
        <p className="font-semibold">{title}</p>
        <p className="text-muted">{hint}</p>
      </div>
      {children}
    </li>
  );
}

function Ids({ of }: { of: Row[] }) {
  return of.map((s) => <input key={s.id} type="hidden" name="id" value={s.id} />);
}
