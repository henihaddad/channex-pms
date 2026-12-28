import { cache } from "react";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { payoutReason, periodName } from "@pms/jobs";
import { Dots } from "@/components/dots";
import {
  EveryLine,
  onScreen,
  StatementItems,
  StatementNotes,
  StatementStays,
  StatementSum,
  StatementTalk,
  Who,
} from "@/components/statement-view";
import {
  Alert,
  buttonClasses,
  Card,
  Chip,
  Input,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  Table,
  TBody,
  Td,
  Tr,
} from "@/components/ui";
import { capital, money as fmtMoney, nightsBetween } from "@/lib/format";
import { guard } from "@/server/guard";
// the totals table matches the owner portal to the character (the portal prints the same figure)
import { money } from "@/server/owners";
import {
  approvePayoutAction,
  approveStatementAction,
  initiatePayoutAction,
  loadStatement,
  reopenStatementAction,
  resolveDisputeAction,
  sendStatementAction,
  takeBackStatementLineAction,
} from "../../owners.actions";
import { WriteLine } from "./write-line";

const TOTAL_KEYS = [
  "grossRevenue",
  "otaCommission",
  "withheldTax",
  "revenueBasis",
  "managementFee",
  "feeVat",
  "cleaning",
  "expenses",
  "ownerStays",
  "adjustments",
  "openingBalance",
  "holdBackReleased",
  "holdBackRetained",
  "netDue",
  "payable",
] as const;

const STATE_TONE: Record<string, "warning" | "info" | "success" | "default"> = {
  draft: "warning",
  approved: "info",
  sent: "success",
  paid: "success",
};

/** One load per request: the title and the page read the same statement. */
const statementFor = cache((id: string) => guard(() => loadStatement({ id })));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [v, t, locale] = await Promise.all([
    statementFor(id),
    getTranslations("owners"),
    getLocale(),
  ]);
  return {
    title: v
      ? `${v.statement.propertyTitle} · ${periodName(v.statement.periodFrom, v.statement.periodTo, locale)}`
      : t("statement"),
  };
}

/**
 * One owner statement (spec 17 §17.2, STMT-5, design board "Owner statement"): every stay with its
 * nights in the period and the channel's fee, everything else, the totals down to the owner's share,
 * and approve → send → pay. It is drawn from the same reading as the owner's page and the PDF
 * (STMT-11). Underneath it is still the per-night ledger; every line and the comparison with last
 * period stay one click away.
 */
export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations("owners");
  const [locale, messages] = await Promise.all([getLocale(), getMessages()]);
  const v = await statementFor(id);
  if (!v) notFound();
  const st = v.statement;
  const prev = v.previous;
  const view = onScreen(st, locale);
  const { paper, words, money: fmt } = view;
  const tot = (k: string) => Number(st.totals[k] ?? 0);
  const days = nightsBetween(st.periodFrom, st.periodTo);
  const nights = paper.stays.reduce((a, s) => a + s.count, 0);
  const fee = tot("managementFee") + tot("feeVat");
  const model = v.agreement?.model;
  const managerPct = model?.kind === "commission_pct" ? model.rateBps / 100 : null;
  const split =
    managerPct !== null && v.agreement
      ? t("splitPct", {
          owner: 100 - managerPct,
          manager: managerPct,
          basis: t(`splitBasis.${v.agreement.commissionBasis}`),
        })
      : null;
  const firstName = st.ownerName.split(/\s+/)[0] ?? st.ownerName;
  const gone = st.state === "sent" || st.state === "paid";
  const ofFee = (key: string) => key === "managementFee" || key === "feeVat";
  const feeLabel = paper.sum.find((s) => s.key === "managementFee")?.label ?? t("manager");
  const payoutChip = (state: string) => (
    <Chip
      color={state === "paid" ? "success" : state === "failed" ? "danger" : "warning"}
      size="sm"
    >
      {t.has(`payoutStates.${state}`) ? t(`payoutStates.${state}`) : state}
    </Chip>
  );
  const takeBack = (line: string) => (
    <May do="statement:generate">
      <form action={takeBackStatementLineAction}>
        <input type="hidden" name="id" value={line} />
        <SubmitButton variant="ghost" size="sm" className="-ms-3" testId="take-back-line">
          {t("lineTakeBack")}
        </SubmitButton>
      </form>
    </May>
  );

  return (
    <div className="flex flex-col gap-6" data-testid="statement-detail" data-state={st.state}>
      <PageHeader
        crumb={[
          { href: "/owners", label: t("title") },
          { href: `/owners/${st.ownerId}`, label: st.ownerName },
          { label: capital(paper.period, locale) },
        ]}
        title={t("ownerStatement")}
      />

      {!gone && paper.flags.length ? (
        <Alert tone="warning" title={t("reviewFlags")}>
          <ul className="list-disc ps-5" data-testid="anomalies">
            {paper.flags.map((f) => (
              <li key={f.text}>{f.text}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {st.disputeState !== "none" && v.conversation.length > 0 ? (
        <Card
          title={t("asked", { name: firstName })}
          contentClassName="flex flex-col gap-4"
          data-testid="statement-asked"
        >
          <StatementTalk
            said={v.conversation.map((m) => ({ ...m, mine: !m.mine }))}
            you={t("team")}
            other={firstName}
            timeZone={st.timezone}
            locale={locale}
            testId="statement-conversation"
          />
          <div className="flex flex-wrap items-center gap-2">
            <LinkButton
              href={`/inbox?view=all&thread=${st.disputeThreadId ?? ""}`}
              variant={v.conversation.at(-1)?.mine ? "primary" : "secondary"}
              size="sm"
            >
              {t("openThread")}
            </LinkButton>
            {st.disputeState === "open" ? (
              <May do="statement:approve">
                <form action={resolveDisputeAction}>
                  <input type="hidden" name="id" value={st.id} />
                  <SubmitButton variant="secondary" size="sm" testId="resolve-dispute">
                    {t("markResolved")}
                  </SubmitButton>
                </form>
              </May>
            ) : (
              <span className="text-sm text-success-soft-foreground">{t("settled")}</span>
            )}
          </div>
        </Card>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)]">
        <Card
          title={`${st.propertyTitle} · ${paper.period}`}
          description={
            <Dots
              parts={[
                st.ownerName,
                split,
                nights <= days
                  ? t("occupancy", {
                      n: nights,
                      days,
                      pct: Math.round((nights * 100) / Math.max(1, days)),
                    })
                  : t("nightsBooked", { n: nights }),
              ]}
            />
          }
          actions={
            <span className="flex items-center gap-2">
              {st.disputeState === "open" ? (
                <Chip color="danger" size="sm">
                  {t("disputed")}
                </Chip>
              ) : null}
              <Chip
                color={STATE_TONE[st.state] ?? "default"}
                size="sm"
                data-testid="statement-state"
              >
                {t(`statementState.${st.state}`)}
              </Chip>
            </span>
          }
          contentClassName="flex flex-col gap-4"
        >
          <h3 className="text-sm font-semibold text-foreground">{words.paper.stays}</h3>
          <StatementStays
            view={view}
            name={(s) => (
              <Link key="r" href={`/reservations/${s.bookingId}`} className="hover:underline">
                <Who stay={s} />
              </Link>
            )}
          />
          <h3 className="text-sm font-semibold text-foreground">{words.paper.other}</h3>
          <StatementItems
            view={view}
            empty={t("noOtherLines")}
            more={(item) => (
              <>
                {item.originStatementId ? (
                  <Link
                    className="text-xs text-accent hover:underline"
                    href={`/owners/statements/${item.originStatementId}`}
                  >
                    {t("origin")}
                  </Link>
                ) : null}
                {item.writtenId && st.state === "draft" ? takeBack(item.writtenId) : null}
              </>
            )}
          />
          {st.state === "approved" ? null : (
            <May do="statement:generate">
              <NextIntlClientProvider locale={locale} messages={{ owners: messages.owners }}>
                <WriteLine
                  key={st.lines.length + v.waiting.length}
                  statementId={st.id}
                  currency={st.currency}
                  next={gone}
                />
              </NextIntlClientProvider>
            </May>
          )}
          <StatementNotes view={view} />
          <EveryLine
            view={view}
            title={t("everyLine", { n: st.lines.length })}
            testId="statement-lines"
            name={(l) =>
              l.bookingId ? (
                <Link className="hover:underline" href={`/reservations/${l.bookingId}`}>
                  {l.what}
                </Link>
              ) : (
                l.what
              )
            }
          />
        </Card>

        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("totalsTitle")}>
            <StatementSum
              testId="statement-summary"
              money={fmt}
              rows={paper.sum.filter((s) => !ofFee(s.key))}
            >
              <dt className="border-t border-border pt-2.5 font-semibold">{t("lines.net")}</dt>
              <dd className="border-t border-border pt-2.5 text-end font-semibold tabular-nums">
                {fmt(tot("netDue") + fee)}
              </dd>
              <dt className="text-muted">
                {managerPct !== null ? t("managerPct", { pct: managerPct }) : feeLabel}
                {tot("feeVat") ? ` ${t("inclVat")}` : ""}
              </dt>
              <dd className="text-end tabular-nums">{fmt(fee)}</dd>
              <dt className="border-t-2 border-foreground pt-3 font-display text-lg font-bold">
                {managerPct !== null ? t("ownerPct", { pct: 100 - managerPct }) : t("ownerShare")}
              </dt>
              <dd className="border-t-2 border-foreground pt-3 text-end font-display text-lg font-bold tabular-nums">
                {fmt(paper.dueMinor)}
              </dd>
            </StatementSum>
            <p className="mt-3 text-xs text-muted">{t("roundingNote")}</p>

            <div className="mt-4 flex flex-col gap-2">
              {st.state === "draft" ? (
                <May do="statement:approve">
                  <form action={approveStatementAction}>
                    <input type="hidden" name="id" value={st.id} />
                    <SubmitButton size="lg" fullWidth testId="approve-statement">
                      {t("approveStatement")}
                    </SubmitButton>
                  </form>
                </May>
              ) : null}
              {st.state === "approved" ? (
                <May do="statement:send">
                  <form action={sendStatementAction}>
                    <input type="hidden" name="id" value={st.id} />
                    <SubmitButton size="lg" fullWidth testId="send-statement">
                      {t("sendTo", { name: firstName })}
                    </SubmitButton>
                  </form>
                </May>
              ) : null}
              {st.state === "approved" ? (
                <May do="statement:approve">
                  <form action={reopenStatementAction} className="flex justify-center">
                    <input type="hidden" name="id" value={st.id} />
                    <SubmitButton variant="ghost" size="sm" testId="reopen-statement">
                      {t("reopen")}
                    </SubmitButton>
                  </form>
                </May>
              ) : null}
              {paper.payableMinor <= 0 ? (
                <p className="text-sm" data-testid="nothing-to-pay">
                  {t(paper.carriedMinor < 0 ? "nothingToPayOwed" : "nothingToPay", {
                    amount: fmt(Math.abs(paper.carriedMinor)),
                  })}
                </p>
              ) : st.state === "sent" && st.payouts.every((p) => p.state === "failed") ? (
                <May do="payout:execute">
                  <form action={initiatePayoutAction} className="flex flex-col gap-2">
                    <input type="hidden" name="statementId" value={st.id} />
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        name="method"
                        defaultValue="manual"
                        size="sm"
                        aria-label={t("method")}
                      >
                        <option value="manual">{t("manualTransfer")}</option>
                        <option value="provider">{v.payoutProvider}</option>
                      </Select>
                      <Input name="reference" placeholder={t("bankReference")} />
                    </div>
                    <SubmitButton size="lg" fullWidth testId="initiate-payout">
                      {t("recordPayout")} {fmt(paper.payableMinor)}
                    </SubmitButton>
                    <span className="text-xs text-muted">
                      {t("fourEyesAbove", { amount: fmt(v.fourEyesThreshold) })}
                    </span>
                  </form>
                </May>
              ) : null}
              {st.pdfRef ? (
                <a
                  className={buttonClasses("secondary", "lg", "w-full")}
                  href={st.pdfRef}
                  download={`statement-${st.periodFrom.slice(0, 7)}.pdf`}
                  data-testid="pdf-link"
                >
                  {t("downloadPdf")}
                </a>
              ) : (
                <p className="text-center text-xs text-muted">{t("pdfOnSend")}</p>
              )}
            </div>
          </Card>

          {v.waiting.length > 0 ? (
            <Card title={t("linesWaiting")}>
              <ul className="flex flex-col gap-3 text-sm" data-testid="lines-waiting">
                {v.waiting.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-3">
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                      <bdi>{l.text}</bdi>
                      {takeBack(l.id)}
                    </span>
                    <span className="tabular-nums">
                      {fmtMoney(l.amountMinor, l.currency, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card title={t("payouts")}>
            {st.payouts.length === 0 ? (
              <p className="text-sm text-muted">{t("noPayouts")}</p>
            ) : null}
            {st.payouts.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 border-t border-border py-2 text-sm first:border-0 first:pt-0"
                data-testid="payout-row"
                data-state={p.state}
              >
                <span>
                  {fmtMoney(p.amountMinor, p.currency, locale)} · {p.method}
                  {p.providerRef ? ` · ${p.providerRef}` : ""}
                  {p.failureReason ? (
                    <span className="text-danger"> · {payoutReason(p.failureReason, locale)}</span>
                  ) : null}
                </span>
                {p.state === "awaiting_approval" ? (
                  <May do="payout:execute" otherwise={payoutChip(p.state)}>
                    <form action={approvePayoutAction}>
                      <input type="hidden" name="id" value={p.id} />
                      <SubmitButton variant="secondary" testId="approve-payout" size="sm">
                        {t("approvePayout")}
                      </SubmitButton>
                    </form>
                  </May>
                ) : (
                  payoutChip(p.state)
                )}
              </div>
            ))}
          </Card>

          <Card title={t("previousStatements")}>
            {v.history.length === 0 ? (
              <p className="text-sm text-muted">{t("noPrevious")}</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {v.history.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-2">
                    <Link href={`/owners/statements/${h.id}`} className="hover:underline">
                      {periodName(h.periodFrom, h.periodTo, locale)}
                    </Link>
                    <span className="flex items-center gap-2 tabular-nums">
                      {fmtMoney(Number(h.totals.netDue ?? 0), h.currency, locale)}
                      <Chip color={STATE_TONE[h.state] ?? "default"} size="sm">
                        {t(`statementState.${h.state}`)}
                      </Chip>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <details className="mt-3">
              <summary className="cursor-pointer text-sm text-muted select-none hover:text-foreground">
                {prev
                  ? t("compareWith", { period: periodName(prev.periodFrom, prev.periodTo, locale) })
                  : t("allTotals")}
              </summary>
              <Table data-testid="statement-totals" dense className="mt-2 text-xs">
                <TBody>
                  {TOTAL_KEYS.map((k) => (
                    <Tr key={k} className={k === "netDue" ? "font-semibold" : ""}>
                      <Td>{t(`totals.${k}`)}</Td>
                      <Td className="text-end tabular-nums" data-total={k}>
                        {money(Number(st.totals[k] ?? 0), st.currency)}
                      </Td>
                      <Td className="text-end text-muted tabular-nums">
                        {prev ? money(Number(prev.totals[k] ?? 0), st.currency) : ""}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </details>
          </Card>
        </div>
      </div>
    </div>
  );
}
