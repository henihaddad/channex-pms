import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { asSystem } from "@pms/db";
import { paymentPage, takesPayments } from "@pms/jobs";
import { container } from "@/server/container";
import { orgBrand } from "@/server/booking-engine";
import { paymentOfLink } from "@/server/payment-link";
import { dateThere, day, exactMoney, stay } from "@/lib/format";
import { HowToPay } from "@/components/how-to-pay";
import { Logo } from "@/components/logo";
import { Brand, HostColour, Photo, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import { PayForm } from "./pay-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pay");
  // the address is the key to the page: not in a search index, not in another site's logs
  return {
    title: t("title"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/**
 * The page a payment link opens (spec 10 §10.4b, PAY-7; persona: the guest who still owes a part
 * of the stay, or whoever pays for them). It says for which stay, how much, and what is left
 * afterwards; the card field is the only thing to fill in. Once paid the same link is the receipt.
 */
export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ back?: string }>;
}) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const [t, tb, words, locale, c] = await Promise.all([
    getTranslations("pay"),
    getTranslations("book"),
    getTranslations("stayPrice"),
    getLocale(),
    container(),
  ]);
  const link = await paymentOfLink(decodeURIComponent(token));
  const [p, org] = link
    ? await Promise.all([
        asSystem(c.db.db, link.orgId, (tx) => paymentPage(c, tx, link.orgId, link.id)),
        orgBrand(link.orgId, { paymentId: link.id }),
      ])
    : [null, null];
  const price = (minor: number) => (p ? exactMoney(minor, p.currency, locale) : "");
  const online = takesPayments(c.payments);
  const after = p ? Math.max(0, p.costMinor - p.receivedMinor - p.amountMinor) : 0;
  return (
    <>
      <HostColour colour={org?.colour} />
      <SiteHeader brand={org?.name ? <Brand name={org.name} /> : <Logo size={30} />} />
      <SiteMain id="main" className="max-w-[520px] py-8 sm:py-12">
        <section
          className="flex flex-col gap-5 rounded-[20px] border border-border bg-surface p-5 shadow-[0_12px_32px_rgba(20,23,22,0.06)] sm:p-8"
          data-testid="payment-page"
          data-state={p?.state ?? "unknown"}
        >
          {!p ? (
            <>
              <h1 className="font-display text-2xl font-extrabold">{t("unknownTitle")}</h1>
              <p className="text-sm text-muted">{t("unknownBody")}</p>
            </>
          ) : (
            <>
              <div>
                <h1 className="font-display text-[28px] leading-tight font-extrabold tracking-[-0.025em]">
                  {p.state === "paid"
                    ? t("paidTitle", { amount: price(p.amountMinor) })
                    : p.state === "closed"
                      ? t("closedTitle")
                      : t("openTitle", { amount: price(p.amountMinor) })}
                </h1>
                <p className="mt-2 text-sm text-muted">
                  {p.state === "paid"
                    ? t("paidBody", {
                        date: p.paidAt ? day(dateThere(p.paidAt, p.property.timezone), locale) : "",
                      })
                    : p.state === "closed"
                      ? t("closedBody", { host: org?.name ?? "" })
                      : (p.note ?? (online ? t("openBody") : null))}
                </p>
              </div>
              <div className="flex items-center gap-3 rounded-2xl bg-default p-3">
                <Photo
                  src={p.property.photoUrl}
                  seed={p.property.id}
                  alt=""
                  className="h-14 w-[72px] shrink-0 rounded-xl"
                />
                <div className="min-w-0 text-[13px]">
                  <strong className="block text-[15px] text-foreground">{p.property.title}</strong>
                  <span className="block text-muted">
                    {stay(p.arrivalDate, p.departureDate, locale)}
                  </span>
                  <span className="block text-muted">
                    {[p.guestName, p.reference].filter(Boolean).join(" · ")}
                  </span>
                </div>
              </div>
              {p.state === "open" ? (
                online ? (
                  <PayForm
                    token={decodeURIComponent(token)}
                    idempotencyKey={c.crypto.randomToken(8)}
                    publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
                    paymentMode={c.payments.checkout === "redirect" ? "redirect" : "fields"}
                    returning={sp.back === "1"}
                    labels={{
                      card: tb("cardToken"),
                      cardError: tb("cardError"),
                      pay: t("pay", { amount: price(p.amountMinor) }),
                      paying: t("paying"),
                      keepCard: p.later.length > 0 && c.payments.keepsCards ? t("keepCard") : null,
                      requiresAction: tb("requiresAction"),
                      completeVerification: tb("completeVerification"),
                      hostedHint: t("hostedHint"),
                      continueToPayment: tb("continueToPayment"),
                      checking: tb("checkingPayment"),
                      notFinished: t("notFinished"),
                      declined: tb("declined", { reason: "{reason}" }),
                    }}
                  />
                ) : (
                  <p className="text-sm" data-testid="payment-offline">
                    {t(p.howToPay ? "openByHand" : "offline", { host: org?.name ?? "" })}
                  </p>
                )
              ) : null}
              {p.state === "open" && p.howToPay ? (
                <HowToPay words={p.howToPay} besides={online} />
              ) : null}
              <dl className="flex flex-col gap-1.5 border-t border-border pt-4 text-[13px]">
                <Row label={t("stayCosts")} value={price(p.costMinor)} />
                {p.receivedMinor > 0 ? (
                  <Row label={t("paidSoFar")} value={price(p.receivedMinor)} />
                ) : null}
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
              {p.state === "open" && online ? (
                <p className="text-xs leading-relaxed text-muted">{tb("paymentHint")}</p>
              ) : null}
            </>
          )}
        </section>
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
