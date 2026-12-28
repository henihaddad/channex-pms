import { getLocale, getTranslations } from "next-intl/server";
import { asSystem, DrizzleReservationRepository } from "@pms/db";
import { guestContact, guestMoneyView } from "@pms/jobs";
import { engineDeps, orgBrand, orgForBooking } from "@/server/booking-engine";
import { currentGuest } from "@/server/guest-session";
import { colon, dotted, exactMoney } from "@/lib/format";
import { depositSentence, type SayBook } from "@/lib/payment-sentences";
import { SiteMain } from "@/components/site";
import { LinkButton } from "@/components/ui";
import { PayLines } from "../../../../(guest)/guest/money";
import { BookFooter, BookHeader } from "../../chrome";
import { stayRange } from "../../labels";

export async function generateMetadata() {
  const t = await getTranslations("book");
  return { title: t("confirmedTitle") };
}

/** The booking as the guest who has just made it may read it: their session is the key, not the address. */
async function justBooked(bookingId: string, orgId: string | null) {
  const guest = await currentGuest();
  if (!orgId || guest?.bookingId !== bookingId) return null;
  const deps = await engineDeps();
  return asSystem(deps.db, orgId, async (tx) => {
    const money = await guestMoneyView(deps, tx, orgId, bookingId);
    const stay = await new DrizzleReservationRepository(tx, orgId, deps.crypto).detail(bookingId);
    return money && { money, email: (await guestContact(deps, tx, stay?.guest?.id ?? null)).email };
  });
}

/**
 * Step 6 (spec 10 §10.2; persona: the guest who has just booked): the reference, the days, what is
 * paid and what comes next, and the way to their own page; the letter with the same is on its way
 * (BE-7). Opened by anybody else, it shows the reference in the address and nothing more.
 */
export default async function ConfirmedPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ ref?: string; embed?: string }>;
}) {
  const { bookingId } = await params;
  const sp = await searchParams;
  const [t, tp, locale, orgId] = await Promise.all([
    getTranslations("book"),
    getTranslations("guest.pay"),
    getLocale(),
    orgForBooking(bookingId),
  ]);
  const [org, booked] = await Promise.all([
    orgId ? orgBrand(orgId) : null,
    justBooked(bookingId, orgId),
  ]);
  const embed = Boolean(sp.embed);
  const m = booked?.money;
  return (
    <>
      <BookHeader org={org} embed={embed} />
      <SiteMain id="main" className="max-w-[640px] py-12">
        <section
          className="flex flex-col gap-4 rounded-[20px] border border-border bg-surface p-6 shadow-[0_12px_32px_rgba(20,23,22,0.06)] sm:p-8"
          data-testid="booking-confirmed"
          data-booking-id={bookingId}
        >
          <span className="bridge-rail block h-[3px] w-10 rounded-sm" aria-hidden="true" />
          <h1 className="font-display text-[32px] font-extrabold tracking-[-0.025em] text-foreground">
            {t("confirmedTitle")}
          </h1>
          <p className="text-sm">
            {m ? (
              <>
                {dotted(locale, m.stay.place, stayRange(m.stay.arrival, m.stay.departure, locale))}
                <br />
              </>
            ) : null}
            {t("reference")}
            {colon(locale)}
            <strong data-testid="booking-reference">
              {m?.stay.reference ?? sp.ref ?? bookingId.slice(0, 8)}
            </strong>
          </p>
          {m ? (
            <>
              <div className="border-y border-border py-4">
                <PayLines money={m} />
              </div>
              {m.deposit ? (
                <p className="text-sm text-muted" data-testid="deposit-line">
                  {depositSentence(
                    {
                      amountMinor: m.deposit.amountMinor,
                      how: m.deposit.willBe,
                      from: m.deposit.open ? m.today : m.deposit.opensOn,
                    },
                    m.currency,
                    t as unknown as SayBook,
                    locale,
                  )}
                </p>
              ) : null}
              {!m.online && m.howToPay && m.balance.kind === "due" ? (
                <div className="rounded-xl bg-default p-3 text-sm" data-testid="how-to-pay">
                  <strong className="block text-[13px]">{t("howToPay")}</strong>
                  <p className="as-written mt-1 whitespace-pre-line">{m.howToPay}</p>
                </div>
              ) : null}
            </>
          ) : null}
          <p className="text-sm text-muted">
            {booked?.email ? t("confirmedMail", { email: booked.email }) : t("confirmedMailPlain")}
          </p>
          {m ? (
            <div className="flex flex-wrap gap-2.5">
              <LinkButton href="/guest" variant="primary" data-testid="open-stay-page">
                {t("portal")}
              </LinkButton>
              {m.online && m.owed.nowMinor > 0 ? (
                <LinkButton href="/guest/pay" variant="secondary">
                  {tp("pay", { amount: exactMoney(m.owed.nowMinor, m.currency, locale) })}
                </LinkButton>
              ) : null}
            </div>
          ) : null}
        </section>
      </SiteMain>
      <BookFooter org={org} embed={embed} />
    </>
  );
}
