import type { ReactNode } from "react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { asSystem, type PaymentLink } from "@pms/db";
import { depositPage, paymentPage, takesPayments, type PayPlace } from "@pms/jobs";
import { container } from "@/server/container";
import { orgBrand } from "@/server/booking-engine";
import { paymentOfLink } from "@/server/payment-link";
import { depositSentence } from "@/lib/deposit-words";
import { dateThere, day, dayMonth, exactMoney, oneStop, stay } from "@/lib/format";
import { ClientMessages } from "@/components/client-messages";
import { HowToPay } from "@/components/how-to-pay";
import { Logo } from "@/components/logo";
import { Brand, HostColour, Photo, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import { PayForm } from "./pay-form";

interface Address {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ back?: string }>;
}

export async function generateMetadata({ params }: Address): Promise<Metadata> {
  const link = await paymentOfLink(decodeURIComponent((await params).token));
  const [t, td] = await Promise.all([getTranslations("pay"), getTranslations("deposit")]);
  // the address is the key to the page: not in a search index, not in another site's logs
  return {
    title: link?.kind === "deposit" ? td("title") : t("title"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/**
 * The page a payment link opens (spec 10 §10.4b, PAY-7; persona: the guest who still owes a part
 * of the stay or leaves a damage deposit, or whoever pays for them). It says for which stay, how
 * much, and what becomes of it; the card field is the only thing to fill in. Afterwards the same
 * link is the receipt.
 */
export default async function PayPage({ params, searchParams }: Address) {
  const [{ token: raw }, { back }, t] = await Promise.all([
    params,
    searchParams,
    getTranslations("pay"),
  ]);
  const token = decodeURIComponent(raw);
  const link = await paymentOfLink(token);
  const org = link && (await orgBrand(link.orgId, { bookingId: link.bookingId }));
  const host = org?.name ?? "";
  const Kind = link?.kind === "deposit" ? DepositToLeave : AmountToPay;
  return (
    <>
      <HostColour colour={org?.colour} />
      <SiteHeader brand={host ? <Brand name={host} /> : <Logo size={30} />} />
      <SiteMain id="main" className="max-w-[520px] py-8 sm:py-12">
        {link ? (
          <Kind link={link} token={token} host={host} back={back === "1"} />
        ) : (
          <Sheet state="unknown" title={t("unknownTitle")} body={t("unknownBody")} />
        )}
      </SiteMain>
      <SiteFooter
        left={org ? <span>© {org.name}</span> : null}
        right={
          <span>
            {t("poweredBy")} <strong className="font-semibold text-accent">OTAbridge</strong>
          </span>
        }
      />
    </>
  );
}

interface KindProps {
  link: PaymentLink;
  token: string;
  host: string;
  /** They come back from the processor's page. */
  back: boolean;
}

/** What is asked or has happened, for which stay, and then what can be done about it. */
async function Sheet({
  state,
  title,
  body,
  of: p,
  children,
}: {
  state: string;
  title: string;
  body: ReactNode;
  of?: PayPlace;
  children?: ReactNode;
}) {
  const locale = await getLocale();
  return (
    <section
      className="flex flex-col gap-5 rounded-[20px] border border-border bg-surface p-5 shadow-[0_12px_32px_rgba(20,23,22,0.06)] sm:p-8"
      data-testid="payment-page"
      data-state={state}
    >
      <div>
        <h1 className="font-display text-[28px] leading-tight font-extrabold tracking-[-0.025em]">
          {title}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
      </div>
      {p ? (
        <div className="flex items-center gap-3 rounded-2xl bg-default p-3">
          <Photo
            src={p.property.photoUrl}
            seed={p.property.id}
            alt=""
            className="h-14 w-[72px] shrink-0 rounded-xl"
          />
          <div className="min-w-0 text-[13px]">
            <strong className="block text-[15px] text-foreground">{p.property.title}</strong>
            <span className="block text-muted">{stay(p.arrivalDate, p.departureDate, locale)}</span>
            <span className="block text-muted">
              {[p.guestName, p.reference].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** The card, or how else to pay where the host takes none online. */
async function HowTheyPay({
  of: p,
  token,
  host,
  back,
  pay,
  keepCard,
}: Omit<KindProps, "link"> & { of: PayPlace; pay: string; keepCard: string | null }) {
  const [t, c] = await Promise.all([getTranslations("pay"), container()]);
  const online = takesPayments(c.payments);
  return (
    <>
      {online ? (
        <ClientMessages namespaces={["paying"]}>
          <PayForm
            token={token}
            publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
            paymentMode={c.payments.checkout === "redirect" ? "redirect" : "fields"}
            resume={p.underWay || back}
            labels={{
              pay,
              paying: t("paying"),
              keepCard,
              hostedHint: t("hostedHint"),
              notFinished: t("notFinished"),
            }}
          />
        </ClientMessages>
      ) : (
        <p className="text-sm" data-testid="payment-offline">
          {t(p.howToPay ? "openByHand" : "offline", { host })}
        </p>
      )}
      {p.howToPay ? <HowToPay words={p.howToPay} besides={online} /> : null}
    </>
  );
}

/** Under the card field: who sees the number. */
async function CardSafe() {
  const [t, c] = await Promise.all([getTranslations("book"), container()]);
  return takesPayments(c.payments) ? (
    <p className="text-xs leading-relaxed text-muted">{t("paymentHint")}</p>
  ) : null;
}

async function AmountToPay({ link, ...at }: KindProps) {
  const [t, words, locale, c] = await Promise.all([
    getTranslations("pay"),
    getTranslations("stayPrice"),
    getLocale(),
    container(),
  ]);
  const p = await asSystem(c.db.db, link.orgId, (tx) => paymentPage(c, tx, link.orgId, link.id));
  if (!p) return <Sheet state="unknown" title={t("unknownTitle")} body={t("unknownBody")} />;
  const price = (minor: number) => exactMoney(minor, p.currency, locale);
  const amount = price(p.amountMinor);
  const after = Math.max(0, p.costMinor - p.receivedMinor - p.amountMinor);
  const { host } = at;
  /** What the card would be kept for, all of it: nothing is taken from it that was not said here. */
  const keepCard = () => {
    const d = p.deposit;
    if (!c.payments.keepsCards || (p.later.length === 0 && !d)) return null;
    return [
      t(p.later.length > 0 ? "keepCard" : "keepCardOnly"),
      ...(d
        ? [
            t(`keepCardDeposit.${d.how}`, {
              amount: price(d.amountMinor),
              date: dayMonth(d.opensOn, locale),
            }),
          ]
        : []),
    ].join(" ");
  };
  const [title, body] = {
    paid: [
      t("paidTitle", { amount }),
      oneStop(
        t("paidBody", {
          date: p.paidAt ? day(dateThere(p.paidAt, p.property.timezone), locale) : "",
        }),
      ),
    ],
    closed: [t("closedTitle"), t("closedBody", { host })],
    open: [
      t("openTitle", { amount }),
      p.note ? <bdi>{p.note}</bdi> : takesPayments(c.payments) ? t("openBody") : null,
    ],
  }[p.state] as [string, ReactNode];
  return (
    <Sheet state={p.state} title={title} body={body} of={p}>
      {p.state === "open" ? (
        <HowTheyPay {...at} of={p} pay={t("pay", { amount })} keepCard={keepCard()} />
      ) : null}
      <dl className="flex flex-col gap-1.5 border-t border-border pt-4 text-[13px]">
        <Row label={t("stayCosts")} value={price(p.costMinor)} />
        {p.receivedMinor > 0 ? <Row label={t("paidSoFar")} value={price(p.receivedMinor)} /> : null}
        {p.state === "open" && after > 0 ? (
          <Row label={t("leftAfter")} value={price(after)} />
        ) : null}
        {p.later.map((l) => (
          <Row
            key={`${l.dueOn}:${String(l.amountMinor)}`}
            label={words("on", { date: day(l.dueOn, locale) })}
            value={price(l.amountMinor)}
            quiet
          />
        ))}
      </dl>
      {p.state === "open" ? <CardSafe /> : null}
    </Sheet>
  );
}

/** The damage deposit (spec 08 §8.9b): never part of what the stay costs, so no sum stands here. */
async function DepositToLeave({ link, ...at }: KindProps) {
  const [t, tp, locale, c] = await Promise.all([
    getTranslations("deposit"),
    getTranslations("pay"),
    getLocale(),
    container(),
  ]);
  const p = await asSystem(c.db.db, link.orgId, (tx) => depositPage(c, tx, link.orgId, link.id));
  if (!p) return <Sheet state="unknown" title={tp("unknownTitle")} body={tp("unknownBody")} />;
  const amount = exactMoney(p.amountMinor, p.currency, locale);
  return (
    <Sheet
      state={p.state}
      title={t(`titles.${p.state}`, { amount })}
      body={depositSentence(p, t, locale)}
      of={p}
    >
      {p.state === "early" ? (
        <p className="text-sm font-semibold">
          {oneStop(t("early", { date: day(p.opensOn, locale) }))}
        </p>
      ) : null}
      {p.state === "open" ? (
        <>
          <HowTheyPay {...at} of={p} pay={t("leave")} keepCard={null} />
          <CardSafe />
        </>
      ) : null}
    </Sheet>
  );
}

function Row({ label, value, quiet }: { label: string; value: string; quiet?: boolean }) {
  return (
    <div
      className={
        quiet ? "flex justify-between gap-3 ps-3 text-muted" : "flex justify-between gap-3"
      }
    >
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
