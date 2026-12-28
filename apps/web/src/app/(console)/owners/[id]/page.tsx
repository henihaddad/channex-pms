import { cache } from "react";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { periodName } from "@pms/jobs";
import { Dots } from "@/components/dots";
import {
  Card,
  Chip,
  DateInput,
  Field,
  Input,
  PageHeader,
  Select,
  SubmitButton,
} from "@/components/ui";
import { agreementInWords } from "@/server/agreement-words";
import { guard } from "@/server/guard";
import { capital, fromTo, longDate, money } from "@/lib/format";
import {
  addDocumentAction,
  generateStatementAction,
  grantPortalAction,
  loadOwner,
  setPayoutDetailsAction,
  type OwnerDetail,
} from "../owners.actions";
import { AgreementForm } from "./agreement-form";

/** One load per request: the title and the page read the same owner. */
const ownerFor = cache((id: string) => guard(() => loadOwner({ id })));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [v, t] = await Promise.all([ownerFor(id), getTranslations("owners")]);
  return { title: v?.owner.name ?? t("owner") };
}

/** A language named in itself ("Français"); the code when the runtime does not know it. */
const languageName = (code: string): string => {
  try {
    return capital(new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code, code);
  } catch {
    return code;
  }
};

/** The first day of the month `n` months from now. */
const monthFromNow = (n: number): string => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
};

type Agreement = OwnerDetail["agreements"][number];
const STATE_TONE: Record<string, "warning" | "info" | "success" | "default"> = {
  draft: "warning",
  approved: "info",
  sent: "success",
  paid: "success",
};

/** Each agreement once, its versions from the newest to the oldest. */
const byAgreement = (all: readonly Agreement[]): Agreement[][] => {
  const groups = new Map<string, Agreement[]>();
  for (const a of all) groups.set(a.agreementKey, [a, ...(groups.get(a.agreementKey) ?? [])]);
  return [...groups.values()].map((g) => [...g].sort((a, b) => b.version - a.version));
};

/**
 * One owner (spec 17 §17.1), for the portfolio manager who answers to them (spec 02): their
 * statements, what was agreed and since when, how to reach and pay them, and their papers.
 */
export default async function OwnerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [v, t, locale, messages] = await Promise.all([
    ownerFor(id),
    getTranslations("owners"),
    getLocale(),
    getMessages(),
  ]);
  if (!v) notFound();
  const agreements = byAgreement(v.agreements);
  return (
    <div className="flex flex-col gap-5" data-testid="owner-detail">
      <PageHeader
        title={v.owner.name}
        tabs={false}
        crumb={[{ href: "/owners", label: t("title") }, { label: v.owner.name }]}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("statements")} contentClassName="flex flex-col">
            {v.statements.length === 0 ? (
              <p className="text-sm text-muted">{t("noStatements")}</p>
            ) : null}
            <ul className="divide-y divide-border">
              {v.statements.slice(0, 12).map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/owners/statements/${s.id}`}
                    className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-default"
                    data-testid="owner-statement"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">
                        {capital(periodName(s.periodFrom, s.periodTo, locale), locale)}
                      </span>
                      <span className="block truncate text-sm text-muted">
                        <bdi>{s.propertyTitle}</bdi>
                      </span>
                    </span>
                    <span className="flex flex-col-reverse items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                      <span className="flex gap-1.5">
                        {s.disputeState === "open" ? (
                          <Chip color="danger" size="sm">
                            {t("disputed")}
                          </Chip>
                        ) : null}
                        <Chip color={STATE_TONE[s.state] ?? "default"} size="sm">
                          {t(`statementState.${s.state}`)}
                        </Chip>
                      </span>
                      <span className="min-w-20 text-end tabular-nums">
                        {money(Number(s.totals.netDue ?? 0), s.currency, locale)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          <Card title={t("agreements")} contentClassName="flex flex-col gap-4">
            {agreements.length === 0 ? (
              <p className="text-sm text-muted">{t("noAgreements")}</p>
            ) : null}
            {agreements.map(([now, ...before]) =>
              now ? <AgreementCard key={now.agreementKey} now={now} before={before} /> : null,
            )}
          </Card>
        </div>
        <Contact v={v} />
      </div>
      <May do="agreement:manage">
        <details
          open={agreements.length === 0}
          className="rounded-card border border-border bg-surface"
          data-testid="agreement-new"
        >
          <summary className="cursor-pointer px-5 py-4 font-display text-lg font-semibold select-none">
            {agreements.length === 0 ? t("agreement.first") : t("newAgreement")}
          </summary>
          <div className="border-t border-border p-5">
            <NextIntlClientProvider
              locale={locale}
              messages={{ owners: messages.owners, financials: messages.financials }}
            >
              {/* a saved agreement opens the form anew */}
              <AgreementForm
                key={v.agreements.length}
                ownerId={v.owner.id}
                homes={v.properties}
                units={v.units}
                agreements={agreements.flatMap(([now]) => (now ? [now] : []))}
                thisMonth={monthFromNow(0)}
                nextMonth={monthFromNow(1)}
              />
            </NextIntlClientProvider>
          </div>
        </details>
      </May>
    </div>
  );
}

/** What was agreed about one listing, in sentences, and the statement of a month under it. */
async function AgreementCard({ now, before }: { now: Agreement; before: Agreement[] }) {
  const t = await getTranslations("owners");
  const locale = await getLocale();
  const since = (a: Agreement) =>
    fromTo(
      longDate(a.effectiveFrom, locale),
      a.effectiveTo ? longDate(a.effectiveTo, locale) : t("openEnded"),
      locale,
    );
  return (
    <section className="rounded-xl border border-border p-4 text-sm" data-testid="agreement-row">
      <h3 className="font-semibold">
        <bdi>{now.propertyTitle}</bdi>
      </h3>
      <p className="text-muted">
        <Dots parts={[since(now), before.length > 0 && t("version", { n: now.version })]} />
      </p>
      <ul className="mt-2 flex flex-col gap-0.5">
        {await agreementInWords(now, "manager").then((all) =>
          all.map((line) => <li key={line}>{line}</li>),
        )}
      </ul>
      <May do="statement:generate">
        <form action={generateStatementAction} className="mt-3 flex flex-wrap items-center gap-2">
          <input type="hidden" name="agreementKey" value={now.agreementKey} />
          <Input
            type="month"
            name="periodMonth"
            defaultValue={monthFromNow(-1).slice(0, 7)}
            aria-label={t("period")}
            data-testid="period-month"
            className="w-44"
          />
          <SubmitButton variant="secondary" testId="generate-statement" size="sm">
            {t("generateStatement")}
          </SubmitButton>
        </form>
      </May>
      {before.length > 0 ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-muted">{t("agreement.before")}</summary>
          {before.map((a) => (
            <Earlier key={a.id} a={a} since={since(a)} />
          ))}
        </details>
      ) : null}
    </section>
  );
}

async function Earlier({ a, since }: { a: Agreement; since: string }) {
  const lines = await agreementInWords(a, "manager");
  return (
    <div className="mt-2 border-s-2 border-border ps-3">
      <p className="text-muted">{since}</p>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** How to reach and pay the owner, whether they can sign in, and the papers they sent. */
async function Contact({ v }: { v: OwnerDetail }) {
  const t = await getTranslations("owners");
  const locale = await getLocale();
  const o = v.owner;
  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-end">{value}</dd>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card title={t("agreement.contact")} contentClassName="flex flex-col gap-4 text-sm">
        <dl className="flex flex-col gap-2">
          {row(
            t("email"),
            o.email ? (
              <a href={`mailto:${o.email}`} className="hover:underline">
                <bdi>{o.email}</bdi>
              </a>
            ) : (
              <span className="text-warning-soft-foreground">{t("agreement.noEmail")}</span>
            ),
          )}
          {o.phone
            ? row(
                t("phone"),
                <a href={`tel:${o.phone}`} className="hover:underline">
                  <bdi>{o.phone}</bdi>
                </a>,
              )
            : null}
          {row(t("locale"), languageName(o.locale))}
          {row(t("type"), t(`ownerType.${o.type}`))}
          {row(
            t("payoutDestination"),
            <bdi data-testid="payout-masked" className="tabular-nums">
              {o.payoutDetailsMasked ?? "—"}
            </bdi>,
          )}
        </dl>
        <May do="owner:update">
          <details open={!o.payoutDetailsMasked}>
            <summary className="cursor-pointer font-semibold select-none">
              {o.payoutDetailsMasked ? t("agreement.newAccount") : t("agreement.addAccount")}
            </summary>
            <form action={setPayoutDetailsAction} className="mt-3 flex flex-col gap-3">
              <input type="hidden" name="ownerId" value={o.id} />
              <Field
                label={t("payoutDetails")}
                name="payoutDetails"
                placeholder={t("payoutPlaceholder")}
                description={t("payoutHint")}
                autoComplete="off"
                spellCheck={false}
                required={false}
              />
              <div>
                <SubmitButton variant="secondary" testId="save-payout-details" size="sm">
                  {t("save")}
                </SubmitButton>
              </div>
            </form>
          </details>
        </May>
        <div className="flex flex-col items-start gap-2 border-t border-border pt-4">
          {o.userId ? (
            <Chip color="success" size="sm" data-testid="portal-granted">
              {t("portalOn")}
            </Chip>
          ) : o.email ? (
            <May do="owner:update">
              <form action={grantPortalAction}>
                <input type="hidden" name="ownerId" value={o.id} />
                <SubmitButton variant="secondary" testId="grant-portal" size="sm">
                  {t("grantPortal")}
                </SubmitButton>
              </form>
            </May>
          ) : null}
          <p className="text-xs text-muted">{t("portalHint")}</p>
        </div>
      </Card>
      <Card title={t("documents")} contentClassName="flex flex-col gap-3 text-sm">
        {v.documents.length === 0 ? <p className="text-muted">{t("noDocuments")}</p> : null}
        {v.documents.map((d) => (
          <div key={d.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{t(`docKind.${d.kind}`)}</span>
            <a
              href={d.storageRef}
              download={d.filename}
              className="min-w-0 truncate underline underline-offset-2"
            >
              <bdi>{d.filename}</bdi>
            </a>
            {d.expiresAt ? (
              <span className={d.expiringSoon ? "text-warning-soft-foreground" : "text-muted"}>
                {t("agreement.until", { day: longDate(d.expiresAt, locale) })}
              </span>
            ) : null}
          </div>
        ))}
        <May do="owner:update">
          <details>
            <summary className="cursor-pointer font-semibold select-none">
              {t("addDocument")}
            </summary>
            <form action={addDocumentAction} className="mt-3 flex flex-col gap-3">
              <input type="hidden" name="ownerId" value={o.id} />
              <Select
                label={t("documentKind")}
                name="kind"
                defaultValue="contract"
                options={(["contract", "insurance", "tax_form", "other"] as const).map((k) => ({
                  value: k,
                  label: t(`docKind.${k}`),
                }))}
              />
              <input
                type="file"
                name="file"
                required
                aria-label={t("documentFile")}
                className="block w-full text-sm text-muted file:me-3 file:cursor-pointer file:rounded-full file:border file:border-border-control file:bg-surface file:px-3.5 file:py-1.5 file:text-sm file:font-semibold file:text-foreground"
              />
              <DateInput name="expiresAt" label={t("expiresOn")} />
              <div>
                <SubmitButton variant="secondary" size="sm">
                  {t("addDocument")}
                </SubmitButton>
              </div>
            </form>
          </details>
        </May>
      </Card>
    </div>
  );
}
