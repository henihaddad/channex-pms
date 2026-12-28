import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { asSystem } from "@pms/db";
import { payView, type PayView } from "@pms/jobs";
import { Brand, SecureLine, SiteHeader, SiteMain } from "@/components/site";
import { LinkButton } from "@/components/ui";
import { longDate } from "@/lib/format";
import { engineDeps, orgBrand } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import { payLink } from "@/server/pay-link";
import { money2, stayRange } from "../../../(book)/book/labels";
import { PayForm } from "./pay-form";

export async function generateMetadata() {
  const t = await getTranslations("pay");
  return {
    title: t("title"),
    robots: { index: false, follow: false },
    // the address is the key to the page: no other site is told it
    referrer: "same-origin" as const,
  };
}

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * The page behind a payment link (spec 10 §10.4c; persona: the guest who still owes something).
 * It says what the money is for, what the whole bill is and what stays open, and takes the
 * payment without an account. What it asks for is what is open now, not what was open when the
 * link was sent, so nobody pays twice.
 */
export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ paid?: string }>;
}) {
  const [{ token }, sp, t, tb, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("pay"),
    getTranslations("book"),
    getLocale(),
  ]);
  const link = await payLink(token);
  const deps = await engineDeps();
  const [v, org, guest] = link
    ? await Promise.all([
        asSystem(deps.db, link.orgId, (tx) => payView(deps, tx, link.orgId, link.requestId)),
        orgBrand(link.orgId),
        currentGuest(),
      ])
    : [null, null, null];
  if (!v || !org)
    return (
      <Shell brand="OTAbridge" secure={t("secure")}>
        <Hero title={t("invalidTitle")} testId="pay-invalid" />
        <Tile>
          <p className="text-sm leading-relaxed text-muted">{t("invalidLine")}</p>
        </Tile>
      </Shell>
    );
  const cur = (minor: number) => money2(minor, v.currency, locale);
  const host = org.name;
  const stay = t(v.cancelled ? "forCancelled" : "forStay", {
    dates: stayRange(v.arrival, v.departure, locale),
  });
  const back =
    guest?.bookingId === v.bookingId ? (
      <LinkButton href="/guest" variant="secondary" className="self-start">
        {t("toStay")}
      </LinkButton>
    ) : null;
  if (v.asked.state !== "open") {
    const state = v.asked.state;
    return (
      <Shell brand={host} secure={t("secure")}>
        <Hero
          eyebrow={v.property.title}
          title={t(`${state}.title`)}
          line={state === "paid" ? (v.label ?? stay) : stay}
          testId={`pay-${state}`}
        />
        <Tile>
          <p className="text-sm leading-relaxed" role="status">
            {state === "paid"
              ? t("paid.line", {
                  host,
                  amount: cur(v.paidMinor ?? 0),
                  date: longDate(v.paidOn!, locale),
                })
              : t(`${state}.line`, { host })}
          </p>
          {state === "paid" ? <Sums v={v} cur={cur} t={t} /> : null}
          {back}
        </Tile>
      </Shell>
    );
  }
  const amount = cur(v.asked.amountMinor);
  const hosted = deps.payments.checkout === "redirect";
  return (
    <Shell brand={host} secure={t("secure")}>
      <Hero
        eyebrow={v.property.title}
        over={t("toPay")}
        title={amount}
        line={stay}
        testId="pay-open"
      />
      <Tile>
        {v.label ? (
          <p className="text-[15px] font-semibold" dir="auto" data-testid="pay-for">
            {v.label}
          </p>
        ) : null}
        <Sums v={v} cur={cur} t={t} />
        {deps.payments.kind === "unconfigured" ? (
          <p className="text-sm leading-relaxed" data-testid="pay-unavailable">
            {t("unavailable", { host })}
          </p>
        ) : (
          <PayForm
            link={token}
            publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
            paymentMode={hosted ? "redirect" : "fields"}
            returning={sp.paid === "1"}
            labels={{
              pay: t("pay", { amount }),
              paying: t("paying"),
              card: tb("cardToken"),
              cardError: tb("cardError"),
              safe: t(hosted ? "hosted" : "safe", { host }),
              requiresAction: tb("requiresAction"),
              completeVerification: tb("completeVerification"),
              continueToPayment: tb("continueToPayment"),
              checkingPayment: tb("checkingPayment"),
              notFinished: t("notFinished"),
              declined: tb("declined", { reason: "{reason}" }),
            }}
          />
        )}
        {back}
      </Tile>
    </Shell>
  );
}

function Shell({
  brand,
  secure,
  children,
}: {
  brand: string;
  secure: string;
  children: ReactNode;
}) {
  return (
    <>
      <SiteHeader brand={<Brand name={brand} />}>
        <SecureLine>{secure}</SecureLine>
      </SiteHeader>
      <SiteMain id="main" className="flex max-w-[560px] flex-col gap-4 pt-6 pb-12 sm:pt-10">
        {children}
      </SiteMain>
    </>
  );
}

function Hero({
  eyebrow,
  over,
  title,
  line,
  testId,
}: {
  eyebrow?: string;
  /** Small words that belong to the title: "To pay", over the amount. */
  over?: string;
  title: string;
  line?: string;
  testId: string;
}) {
  return (
    <section
      className="relative flex flex-col gap-2 overflow-hidden rounded-[20px] bg-foreground p-5 text-white sm:p-8"
      data-testid={testId}
    >
      <div className="bridge-rail absolute inset-x-0 top-0 h-[3px]" aria-hidden="true" />
      {eyebrow ? (
        <p className="text-xs font-semibold tracking-[0.08em] text-accent-soft uppercase">
          {eyebrow}
        </p>
      ) : null}
      <h1 className="font-display text-[30px] leading-tight font-extrabold tracking-[-0.025em] sm:text-[38px]">
        {over ? (
          <span className="mb-0.5 block text-sm font-semibold tracking-normal text-rail-foreground">
            {over}{" "}
          </span>
        ) : null}
        <span className="tabular-nums" data-testid={over ? "pay-amount" : undefined}>
          {title}
        </span>
      </h1>
      {line ? <p className="text-sm text-rail-foreground sm:text-[15px]">{line}</p> : null}
    </section>
  );
}

function Tile({ children }: { children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5">
      {children}
    </section>
  );
}

/** The whole bill beside what is asked for, so that the amount explains itself. */
function Sums({ v, cur, t }: { v: PayView; cur: (minor: number) => string; t: Say }) {
  const now = v.asked.state === "open" ? v.asked.amountMinor : 0;
  // the whole bill, unpaid, and all of it asked for: the amount above has said it
  if (now > 0 && v.paidSoFarMinor <= 0 && now === v.openMinor) return null;
  const rows: Array<[string, string, string]> = [["total", t("billTotal"), cur(v.totalMinor)]];
  if (v.paidSoFarMinor > 0) rows.push(["paid", t("billPaid"), cur(v.paidSoFarMinor)]);
  if (now > 0) rows.push(["now", t("billNow"), cur(now)]);
  const left = v.openMinor - now;
  if (left > 0 || now === 0)
    rows.push(["left", t(now > 0 ? "billAfter" : "billOpen"), cur(Math.max(0, left))]);
  return (
    <dl className="flex flex-col text-sm" data-testid="pay-sums">
      {rows.map(([key, label, value]) => (
        <div
          key={key}
          className={
            key === "now"
              ? "flex justify-between gap-4 border-b border-border/70 py-2 font-bold last:border-b-0"
              : "flex justify-between gap-4 border-b border-border/70 py-2 last:border-b-0"
          }
          data-sum={key}
        >
          <dt>{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
