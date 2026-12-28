import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { channelComparison, dayIn, LocalDate, Money } from "@pms/core";
import { asSystem, DrizzleBookingEngineRepository, DrizzleStayQuoteRepository } from "@pms/db";
import { parsePolicy } from "@pms/jobs";
import { container } from "@/server/container";
import { orgBrand, orgForHold } from "@/server/booking-engine";
import { clock, day, dayMonth, longMoment, money, townAndCountry } from "@/lib/format";
import Link from "@/components/link";
import { Photo, SiteMain } from "@/components/site";
import { BookFooter, BookHeader } from "../../../chrome";
import { discountLabel, money2, stayRange } from "../../../labels";
import { CheckoutForm } from "./checkout-form";
import { EmbedResizer } from "../../embed-resizer";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("checkoutTitle") };
}

/**
 * Steps 4–5 (spec 10 §10.2; persona: the guest paying): who is staying, the payment
 * per the guarantee policy, the terms accepted, and beside it the stay and the itemised
 * quote (BE-1) with what is due now and what booking direct saved. On a phone the place, the
 * dates and the total stand above the form as well: nobody pays a sum they have not seen. The
 * hold's end reads on the property's own clock, as the confirmation does.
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
  const [t, locale] = await Promise.all([getTranslations("book"), getLocale()]);
  const c = await container();
  // the brand is a separate read: alongside the hold, not after it
  const [data, org] = await Promise.all([
    asSystem(c.db.db, orgId, async (tx) => {
      const repo = new DrizzleBookingEngineRepository(tx, orgId, c.crypto);
      const hold = await repo.hold(holdId);
      if (!hold || hold.propertyId !== propertyId) return null;
      // a quote can be of a listing whose own booking site is off (spec 10 §10.5b)
      const [property] = await repo.storefront({ propertyId, evenIfOff: true });
      const labels = await repo.labels(hold.roomTypeId, hold.ratePlanId);
      const offer = hold.stayQuoteId
        ? await new DrizzleStayQuoteRepository(tx, orgId, c.crypto).token(hold.stayQuoteId)
        : null;
      return { hold, property, labels, offer };
    }),
    orgBrand(orgId),
  ]);
  if (!data) notFound();
  const { hold, property: p, labels, offer } = data;
  const embed = Boolean(sp.embed);
  const now = c.clock.now().toString();
  const expired = hold.state !== "held" || hold.expiresAt <= now;
  const zone = p?.timezone ?? "UTC";
  const q = hold.quote;
  const cur = q.currency;
  const policy = parsePolicy(p?.policy?.cancellation ?? null);
  const freeUntil = LocalDate.parse(hold.arrivalDate)
    .plusDays(-(policy.type === "flexible" ? policy.freeUntilDaysBefore : 0))
    .toString();
  const policyText =
    policy.type === "non_refundable"
      ? t("termsNonRefundable")
      : policy.type === "first_night"
        ? t("termsFirstNight")
        : t("policyFlexible", {
            date: dayMonth(freeUntil, locale),
            fee:
              policy.lateFeePercent >= 100
                ? t("feeAll")
                : t("feePercent", { percent: policy.lateFeePercent }),
          });
  const rows: Array<[string, number | null]> = [
    [
      t("nightsTimes", {
        nights: q.nights,
        price: money(Math.round(q.roomMinor / q.nights), cur, locale),
      }),
      q.roomMinor,
    ],
    ...q.extras.map((e): [string, number | null] => [
      e.quantity > 1 ? `${e.name} × ${String(e.quantity)}` : e.name,
      // the host gives it away with the stay
      e.amountMinor === 0 ? null : e.amountMinor,
    ]),
    ...(q.discountMinor > 0
      ? [[discountLabel(t, q.discount, locale, q.promoCode), -q.discountMinor] as [string, number]]
      : []),
    ...(q.vatMinor > 0 ? [[t("vat"), q.vatMinor] as [string, number]] : []),
    ...(q.cityTaxMinor > 0 ? [[t("cityTax"), q.cityTaxMinor] as [string, number]] : []),
  ];
  const restMinor = q.totalMinor - q.dueNowMinor;
  const paymentLine =
    q.dueNowMinor === 0
      ? t("payLineNothing", { total: money2(q.totalMinor, cur, locale) })
      : restMinor > 0
        ? t("payLinePart", {
            due: money2(q.dueNowMinor, cur, locale),
            rest: money2(restMinor, cur, locale),
          })
        : t("payLineFull", { due: money2(q.dueNowMinor, cur, locale) });
  const roomPaid = q.roomMinor - q.discountMinor;
  const savings =
    p && q.roomMinor > 0
      ? channelComparison(Money.of(q.roomMinor, cur), p.pricing, p.listedOn, q.nights)
      : null;
  const where = p ? townAndCountry(p.address, locale) : "";
  const guests = [
    t("adultCount", { count: hold.adults }),
    ...(hold.children ? [t("childCount", { count: hold.children })] : []),
  ].join(", ");
  return (
    <>
      {embed ? <EmbedResizer /> : null}
      <BookHeader org={org} embed={embed} secure />
      <SiteMain id="main" className="max-w-[1040px] pt-8 pb-12">
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex flex-col gap-5">
            {offer ? (
              <Link
                href={`/offer/${offer}`}
                className="-mb-2 self-start text-[13px] text-accent hover:text-accent-soft-foreground"
                data-testid="back-to-offer"
              >
                <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                  ←
                </span>{" "}
                {t("backToOffer")}
              </Link>
            ) : null}
            <h1 className="font-display text-[34px] leading-tight font-extrabold tracking-[-0.025em] text-foreground">
              {t("checkoutTitle")}
            </h1>
            <p className="-mt-3 text-sm text-muted" data-testid="hold-until">
              {expired
                ? t(offer ? "offerExpired" : "holdExpired")
                : dayIn(hold.expiresAt, zone) === dayIn(now, zone)
                  ? t("holdUntil", { time: clock(hold.expiresAt, zone, locale) })
                  : t("holdUntilDay", { when: longMoment(hold.expiresAt, zone, locale) })}
            </p>
            {!expired ? (
              <div
                className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-3 lg:hidden"
                data-testid="stay-in-short"
              >
                <Photo
                  src={p?.photos[0]?.storageKey}
                  seed={propertyId}
                  alt=""
                  className="size-14 shrink-0 rounded-xl"
                />
                <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted">
                  <strong className="block truncate text-sm text-foreground">
                    <bdi>{p?.title}</bdi>
                  </strong>
                  {stayRange(hold.arrivalDate, hold.departureDate, locale)}
                  <span className="block">{guests}</span>
                </p>
                <a href="#price" className="shrink-0 text-end">
                  <strong className="block text-base text-foreground tabular-nums">
                    {money2(q.totalMinor, cur, locale)}
                  </strong>
                  <span className="text-xs text-accent underline underline-offset-2">
                    {t("priceDetails")}
                  </span>
                </a>
              </div>
            ) : null}
            {!expired ? (
              <CheckoutForm
                holdId={holdId}
                idempotencyKey={c.crypto.randomToken(8)}
                needsPayment={q.dueNowMinor > 0}
                guest={hold.guest ? { ...hold.guest, consent: hold.consentMarketing } : null}
                publishableKey={process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null}
                paymentMode={c.payments.checkout === "redirect" ? "redirect" : "fields"}
                returning={sp.paid === "1" && q.dueNowMinor > 0}
                paymentLine={paymentLine}
                acceptLine={t("acceptTerms", {
                  rate: labels.ratePlan ?? t("rate"),
                  policy: policyText,
                })}
                labels={{
                  whoIsStaying: t("whoIsStaying"),
                  firstName: t("firstName"),
                  lastName: t("lastName"),
                  email: t("email"),
                  emailHint: t("emailHint"),
                  phone: t("phone"),
                  requests: t("requests"),
                  requestsPlaceholder: t("requestsPlaceholder"),
                  consent: offer ? "" : t("consent"),
                  payment: t("paymentTitle"),
                  cardToken: t("cardToken"),
                  cardError: t("cardError"),
                  confirm:
                    q.dueNowMinor > 0
                      ? t("payAndConfirm", { amount: money2(q.dueNowMinor, cur, locale) })
                      : t("confirm"),
                  confirming: t("confirming"),
                  afterConfirm: t("afterConfirm"),
                  requiresAction: t("requiresAction"),
                  completeVerification: t("completeVerification"),
                  hostedPaymentHint: t("hostedPaymentHint"),
                  continueToPayment: t("continueToPayment"),
                  checkingPayment: t("checkingPayment"),
                  paymentNotFinished: t("paymentNotFinished"),
                  declined: t("declined", { reason: "{reason}" }),
                }}
              />
            ) : null}
          </div>
          <aside
            id="price"
            className="flex scroll-mt-4 flex-col gap-4 rounded-2xl border border-border bg-surface p-5 lg:sticky lg:top-5"
          >
            <div className="flex items-center gap-3 border-b border-border pb-3.5">
              <Photo
                src={p?.photos[0]?.storageKey}
                seed={propertyId}
                alt=""
                priority
                className="h-14 w-[72px] shrink-0 rounded-xl"
              />
              <div className="min-w-0">
                <strong className="block text-[15px] text-foreground">
                  <bdi>{p?.title}</bdi>
                </strong>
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
                {rows.map(([label, minor]) => (
                  <tr key={label}>
                    <td className="py-1">{label}</td>
                    <td className="py-1 text-end tabular-nums">
                      {minor === null ? t("included") : money2(minor, cur, locale)}
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-border font-bold">
                  <td className="pt-2.5 pb-1">{t("total")}</td>
                  <td className="pt-2.5 pb-1 text-end tabular-nums" data-testid="quote-total">
                    {money2(q.totalMinor, cur, locale)}
                  </td>
                </tr>
                <tr className="font-semibold text-accent">
                  <td className="py-1">{t("dueNow")}</td>
                  <td className="py-1 text-end tabular-nums" data-testid="quote-due">
                    {money2(q.dueNowMinor, cur, locale)}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="text-xs text-muted">{t("chargeCurrency", { currency: cur })}</p>
            {savings && savings.price.minor > roomPaid ? (
              <p>
                <span className="inline-flex rounded-full bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent-soft-foreground">
                  {t("youSave", {
                    amount: money(savings.price.minor - roomPaid, cur, locale),
                    channel: t(`channel.${savings.channel}`),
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
