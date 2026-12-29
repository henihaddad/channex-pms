import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLine, channelComparison, Money, parsePolicy } from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository } from "@pms/db";
import { canHold, checkoutOf, keepsCard, takesPayments, wordsInstead } from "@pms/jobs";
import { container } from "@/server/container";
import { orgBrand, orgForHold } from "@/server/booking-engine";
import { guestTerms } from "@/lib/cancel-terms";
import { clock, day, exactMoney, money } from "@/lib/format";
import { paymentSentences, type SayBook } from "@/lib/payment-sentences";
import { depositNote, planRows, priceRows, vatNote } from "@/lib/stay-price";
import { ClientMessages } from "@/components/client-messages";
import { HowToPay } from "@/components/how-to-pay";
import { Photo, SiteMain } from "@/components/site";
import { LinkButton } from "@/components/ui";
import { BookFooter, BookHeader } from "../../../chrome";
import { stayRange } from "../../../labels";
import { CheckoutForm } from "./checkout-form";
import { EmbedResizer } from "../../embed-resizer";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("checkoutTitle") };
}

/**
 * Steps 4–5 (spec 10 §10.2; persona: the guest paying): who is staying, the payment
 * per the guarantee policy, the terms accepted, and beside it the stay and the itemised
 * quote (BE-1) with what is due now and what booking direct saved. The hold's end reads
 * on the property's own clock: where the guest is going, and what the confirmation shows.
 * Whoever opens the page again after paying is led to their booking, or told what became of
 * the payment (§10.4d).
 */
export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string; holdId: string }>;
  searchParams: Promise<{ embed?: string; paid?: string }>;
}) {
  const { propertyId, holdId } = await params;
  const sp = await searchParams;
  const orgId = await orgForHold(holdId);
  if (!orgId) notFound();
  const [t, words, locale] = await Promise.all([
    getTranslations("book"),
    getTranslations("stayPrice"),
    getLocale(),
  ]);
  const c = await container();
  // the brand is a separate read: alongside the hold, not after it
  const [data, org] = await Promise.all([
    asSystem(c.db.db, orgId, async (tx) => {
      const checkout = await checkoutOf(c, tx, orgId, holdId);
      if (checkout?.hold.propertyId !== propertyId) return null;
      const { hold } = checkout;
      const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
      const [property] = await repo.storefront({ propertyId });
      const labels = await repo.labels(hold.roomTypeId, hold.ratePlanId);
      const { byHandMinor, later, deposit } = hold.quote;
      const owes = byHandMinor > 0 || later.length > 0 || deposit !== null;
      return {
        ...checkout,
        property,
        labels,
        howToPay: owes ? await wordsInstead(c, tx, orgId) : null,
      };
    }),
    orgBrand(orgId, { propertyId }),
  ]);
  if (!data) notFound();
  const { hold, last, booked, property: p, labels, howToPay } = data;
  const embed = Boolean(sp.embed);
  if (booked)
    redirect(
      `/book/confirmed/${booked.bookingId}?ref=${encodeURIComponent(booked.reference)}${embed ? "&embed=1" : ""}`,
    );
  const paidBack = last?.state === "returning" || last?.state === "returned";
  /** They began to pay: whatever the time says, what became of it comes first. */
  const underWay = !paidBack && (last?.state === "open" || (sp.paid === "1" && last !== null));
  const over = hold.state !== "held" || hold.expiresAt <= c.clock.now().toString();
  const expired = paidBack || (over && !underWay);
  const free = new URLSearchParams({
    arrival: hold.arrivalDate,
    departure: hold.departureDate,
    adults: String(hold.adults),
    ...(hold.children ? { children: String(hold.children) } : {}),
    ...(hold.pets ? { pets: String(hold.pets) } : {}),
    ...(hold.promoCode ? { promo: hold.promoCode } : {}),
    ...(embed ? { embed: "1" } : {}),
  });
  const freeHref = `/book/${propertyId}?${free.toString()}`;
  const q = hold.quote;
  const cur = q.currency;
  // what they accept here is what holds, also when the host changes the policy afterwards
  const policy = hold.terms?.cancellation ?? parsePolicy(p?.policy?.cancellation);
  const today = c.clock.today(p?.timezone ?? "UTC").toString();
  const terms = guestTerms(policy, { arrival: hold.arrivalDate, today }, t, locale);
  const plan = planRows(q, words, locale);
  const included = vatNote(q, words, locale);
  const deposit = depositNote(q.deposit, cur, words, locale);
  // what is taken now, and with which card the rest is paid: nothing about it is a surprise (BE-1)
  const keep = keepsCard(c.payments, q);
  const hosted = c.payments.checkout === "redirect";
  const nowMinor = q.dueNowMinor + q.byHandMinor;
  const due = exactMoney(nowMinor, cur, locale);
  const paymentLines = paymentSentences({
    quote: q,
    stay: { arrival: hold.arrivalDate, departure: hold.departureDate, today },
    cards: {
      online: takesPayments(c.payments),
      kept: keep,
      redirect: hosted,
      holds: canHold(c.payments),
    },
    say: t as unknown as SayBook,
    locale,
  });
  const there =
    p && q.roomMinor > 0 ? channelComparison(Money.of(q.roomMinor, cur), p.markupBps) : null;
  const saved = there ? there.price.minor - (q.roomMinor - q.discountMinor) : 0;
  const where = addressLine({ city: p?.address.city, country: p?.address.country }, locale);
  const guests = [
    t("adultCount", { count: hold.adults }),
    ...(hold.children ? [t("childCount", { count: hold.children })] : []),
    ...(hold.pets ? [t("petCount", { count: hold.pets })] : []),
  ].join(", ");
  return (
    <>
      {embed ? <EmbedResizer /> : null}
      <BookHeader org={org} embed={embed} secure />
      <SiteMain id="main" className="max-w-[1040px] pt-8 pb-12">
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex flex-col gap-5">
            <h1 className="font-display text-[34px] leading-tight font-extrabold tracking-[-0.025em] text-foreground">
              {t("checkoutTitle")}
            </h1>
            {/* the time ran out while they were paying: what came of it stands below */}
            {over && underWay ? null : (
              <p className="-mt-3 text-sm text-muted" data-testid="hold-until">
                {paidBack
                  ? t("errors.paid_back")
                  : expired
                    ? t("holdExpired")
                    : t("holdUntil", { time: clock(hold.expiresAt, p?.timezone ?? "UTC", locale) })}
              </p>
            )}
            {/* on a phone the full sum comes after the form: what it is for stands before it */}
            <div
              className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-3 lg:hidden"
              data-testid="checkout-glance"
            >
              <Photo
                src={p?.photos[0]?.storageKey}
                seed={propertyId}
                alt=""
                className="size-14 shrink-0 rounded-xl"
              />
              <p className="min-w-0 flex-1 leading-snug">
                <strong className="block truncate text-[15px]">{p?.title}</strong>
                <span className="text-[13px] text-muted">
                  {stayRange(hold.arrivalDate, hold.departureDate, locale)} · {guests}
                </span>
              </p>
              <p className="shrink-0 text-end leading-snug">
                <strong className="block text-[15px] tabular-nums">
                  {exactMoney(q.totalMinor, cur, locale)}
                </strong>
                {nowMinor > 0 && nowMinor < q.totalMinor ? (
                  <span className="text-[13px] text-muted tabular-nums">
                    {t("nowOf", { amount: due })}
                  </span>
                ) : null}
              </p>
            </div>
            {expired ? (
              <LinkButton
                href={freeHref}
                variant="primary"
                size="lg"
                className="self-start"
                data-testid="see-free"
              >
                {t("seeFree")}
              </LinkButton>
            ) : (
              <ClientMessages namespaces={["paying"]}>
                <CheckoutForm
                  holdId={holdId}
                  needsPayment={q.dueNowMinor > 0 || keep}
                  guest={hold.guest ? { ...hold.guest, consent: hold.consentMarketing } : null}
                  publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
                  paymentMode={hosted ? "redirect" : "fields"}
                  resume={underWay}
                  embed={embed}
                  freeHref={freeHref}
                  paymentLines={paymentLines}
                  howToPay={howToPay ? <HowToPay words={howToPay} /> : null}
                  acceptLine={[
                    t("acceptTerms", { rate: labels.ratePlan ?? t("rate"), policy: terms.full }),
                    // a card charged later, or held against a no-show, needs the guest's own yes
                    keep ? t(q.later.length > 0 ? "agreeLater" : "agreeGuarantee") : null,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  labels={{
                    whoIsStaying: t("whoIsStaying"),
                    firstName: t("firstName"),
                    lastName: t("lastName"),
                    email: t("email"),
                    emailHint: t("emailHint"),
                    phone: t("phone"),
                    requests: t("requests"),
                    requestsPlaceholder: t("requestsPlaceholder"),
                    consent: t("consent"),
                    payment: t("paymentTitle"),
                    confirm: q.dueNowMinor > 0 ? t("payAndConfirm", { amount: due }) : t("confirm"),
                    confirming: t("confirming"),
                    afterConfirm: t("afterConfirm"),
                    hostedPaymentHint: t("hostedPaymentHint"),
                    paymentNotFinished: t("paymentNotFinished"),
                    changeDetails: t("changeDetails"),
                    seeFree: t("seeFree"),
                  }}
                />
              </ClientMessages>
            )}
          </div>
          <aside className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-5 lg:sticky lg:top-5">
            <div className="flex items-center gap-3 border-b border-border pb-3.5">
              <Photo
                src={p?.photos[0]?.storageKey}
                seed={propertyId}
                alt=""
                priority
                className="h-14 w-[72px] shrink-0 rounded-xl"
              />
              <div className="min-w-0">
                <strong className="block text-[15px] text-foreground">{p?.title}</strong>
                <span className="text-xs text-muted">
                  {[p?.kind === "multi_unit" ? labels.roomType : null, where]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
            </div>
            <dl className="flex flex-col gap-2 border-b border-border pb-3.5 text-sm">
              <Fact
                label={t("checkIn")}
                value={`${day(hold.arrivalDate, locale)}${p?.policy ? ` · ${t("fromTime", { time: p.policy.checkInTime.slice(0, 5) })}` : ""}`}
              />
              <Fact
                label={t("checkOut")}
                value={`${day(hold.departureDate, locale)}${p?.policy ? ` · ${t("byTime", { time: p.policy.checkOutTime.slice(0, 5) })}` : ""}`}
              />
              <Fact label={t("guests")} value={guests} />
              {labels.ratePlan ? <Fact label={t("rate")} value={labels.ratePlan} /> : null}
            </dl>
            <table className="w-full text-sm" data-testid="quote">
              <tbody>
                {priceRows(q, words, locale).map((r) => (
                  <tr key={r.key} className={r.minor < 0 ? "text-success" : undefined}>
                    <td className="py-1">{r.label}</td>
                    <td className="py-1 text-end tabular-nums">
                      {exactMoney(r.minor, cur, locale)}
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-border font-bold">
                  <td className="pt-2.5 pb-1">{t("total")}</td>
                  <td className="pt-2.5 pb-1 text-end tabular-nums" data-testid="quote-total">
                    {exactMoney(q.totalMinor, cur, locale)}
                  </td>
                </tr>
                {plan.length === 0 ? (
                  <tr className="font-semibold text-accent">
                    <td className="py-1">{t("dueNow")}</td>
                    <td className="py-1 text-end tabular-nums" data-testid="quote-due">
                      {due}
                    </td>
                  </tr>
                ) : (
                  plan.map((r) => (
                    <tr
                      key={r.key}
                      className={r.key === "now" ? "font-semibold text-accent" : "text-muted"}
                    >
                      <td className="py-1">{r.key === "now" ? t("dueNow") : r.label}</td>
                      <td
                        className="py-1 text-end tabular-nums"
                        data-testid={r.key === "now" ? "quote-due" : "quote-later"}
                      >
                        {exactMoney(r.minor, cur, locale)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            {deposit ? (
              <p className="text-xs text-muted" data-testid="quote-deposit">
                {deposit}
              </p>
            ) : null}
            <p className="text-xs text-muted empty:hidden">
              {[included, q.dueNowMinor > 0 || keep ? t("chargeCurrency", { currency: cur }) : null]
                .filter(Boolean)
                .join(" ")}
            </p>
            {there && saved > 0 ? (
              <p>
                <span className="inline-flex rounded-full bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent-soft-foreground">
                  {t("youSave", {
                    amount: money(saved, cur, locale),
                    channel: t(`channel.${there.channel}`),
                  })}
                </span>
              </p>
            ) : null}
          </aside>
        </div>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="text-end font-semibold text-foreground">{value}</dd>
    </div>
  );
}
