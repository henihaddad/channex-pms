import { getLocale, getTranslations } from "next-intl/server";
import { channelTitle, type StayOffer } from "@pms/core";
import type { guestPortal } from "@pms/jobs";
import {
  guestSees,
  guestWhy,
  optionValue,
  ordersOf,
  wishText,
  type SayExtras,
} from "@/components/stay-extras-text";
import { Alert, cn, SubmitButton } from "@/components/ui";
import { clock, day, dayInWords, money } from "@/lib/format";
import { orderExtraAction, withdrawExtraAction } from "./guest.actions";

type Portal = NonNullable<Awaited<ReturnType<typeof guestPortal>>>;

const chip =
  "relative flex min-h-11 cursor-pointer flex-col justify-center rounded-control border border-border-control px-3.5 py-1.5 text-start hover:bg-surface-secondary has-checked:border-accent has-checked:bg-selected has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent";

/** The offers this guest is shown: one nobody can use or explain is left out. */
export const offersShown = (p: Portal, say: SayExtras, locale: string): StayOffer[] =>
  p.offers.filter((o) => guestSees(o, p.orders, say, locale));

/**
 * What a guest can add to the stay (spec 10 §10.5a; persona: the guest before and during the
 * stay): only hours and nights that can be kept, with the price that will be on the bill, and
 * the reason when there are none. Plain radio buttons and forms, so it works before the page's
 * script has loaded, and nothing is chosen for the guest.
 */
export async function StayOffers({ p, host, gone }: { p: Portal; host: string; gone: boolean }) {
  const [t, locale] = await Promise.all([getTranslations("stayExtras"), getLocale()]);
  const shown = offersShown(p, t as unknown as SayExtras, locale);
  return (
    <section
      id="extras"
      data-testid="stay-offers"
      className="scroll-mt-20 rounded-2xl border border-border bg-surface p-5 lg:col-span-2"
    >
      <h2 className="text-base font-bold text-foreground">{t("guest.title")}</h2>
      <p className="mt-1 text-[13px] text-pretty text-muted">{t("guest.sub")}</p>
      {gone ? (
        <Alert tone="warning" live className="mt-3">
          {t("guest.gone")}
        </Alert>
      ) : null}
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-6 md:grid-cols-2">
        {shown.map((offer) => (
          <Offer key={offer.kind} offer={offer} p={p} host={host} />
        ))}
        {p.extras.length > 0 ? <HostExtras p={p} host={host} /> : null}
      </div>
    </section>
  );
}

async function Offer({ offer, p, host }: { offer: StayOffer; p: Portal; host: string }) {
  const [t, locale] = await Promise.all([getTranslations("stayExtras"), getLocale()]);
  const say = t as unknown as SayExtras;
  const { agreed, waiting, declined } = ordersOf(offer.kind, p.orders);
  const title = t(`kind.${offer.kind}`);
  const channel = offer.state === "open" && offer.kind === "extra_night" ? offer.channel : null;
  const agreedText = () => {
    if (!agreed) return null;
    if (agreed.kind !== "extra_night")
      return t(`guest.agreed.${agreed.kind as "early_check_in" | "late_check_out"}`, {
        time: clock(agreed.time ?? ""),
      });
    return agreed.channel === null
      ? t("guest.agreed.extra_night", { nights: agreed.quantity })
      : t("guest.agreed.extra_night_channel", {
          host,
          nights: agreed.quantity,
          channel: channelTitle(agreed.channel),
        });
  };
  return (
    <div
      id={`offer-${offer.kind}`}
      className="flex min-w-0 scroll-mt-24 flex-col gap-2"
      data-testid={`offer-${offer.kind}`}
      data-state={waiting ? "waiting" : agreed ? "agreed" : offer.state}
    >
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {/* stays in place while its text changes, so that a screen reader says what became of it */}
      <div aria-live="polite" className="flex flex-col gap-2 text-[13px] empty:hidden">
        {agreed ? (
          <p className="rounded-control bg-success-soft px-3 py-2 text-success-soft-foreground">
            {agreedText()}
          </p>
        ) : null}
        {waiting ? (
          <p className="rounded-control bg-warning-soft px-3 py-2 text-warning-soft-foreground">
            {t("guest.waiting", { what: wishText(waiting, say, locale), host })}
          </p>
        ) : null}
        {declined ? (
          <p className="text-muted">
            {t("guest.declined", { what: wishText(declined, say, locale) })}
          </p>
        ) : null}
      </div>
      {waiting ? (
        <form action={withdrawExtraAction}>
          <input type="hidden" name="id" value={waiting.id} />
          <input type="hidden" name="kind" value={waiting.kind} />
          <SubmitButton
            variant="secondary"
            size="sm"
            testId="take-back"
            pendingLabel={t("guest.takingBack")}
          >
            {t("guest.takeBack")}
          </SubmitButton>
        </form>
      ) : offer.state === "closed" ? (
        agreed && offer.why.kind === "agreed" ? (
          <p className="text-[13px] text-muted">
            <a href="#messages" className="underline underline-offset-2 hover:text-foreground">
              {t("guest.agreedChange", { host })}
            </a>
          </p>
        ) : (
          <p className="text-[13px] leading-relaxed text-muted" data-testid="offer-why">
            {guestWhy(offer.why, say, locale)}
          </p>
        )
      ) : (
        <form action={orderExtraAction} className="flex flex-col gap-2.5">
          <input type="hidden" name="kind" value={offer.kind} />
          <p className="text-[13px] leading-relaxed text-muted">
            {offer.kind === "extra_night"
              ? t("guest.extra_night")
              : t(`guest.${offer.kind}`, {
                  time: offer.standard,
                  day: dayInWords(offer.day, locale, true),
                })}
          </p>
          <fieldset>
            <legend className="sr-only">
              {offer.kind === "extra_night" ? t("guest.pickNights") : t("guest.pickTime")}
            </legend>
            <div className="flex flex-wrap gap-2">
              {offer.options.map((o) => {
                const value = optionValue(o);
                const price = o.minor === 0 ? t("guest.free") : money(o.minor, p.currency, locale);
                return (
                  <label key={value} className={chip} data-testid={`option-${value}`}>
                    <input
                      type="radio"
                      name="pick"
                      value={value}
                      required
                      className="absolute size-px opacity-0"
                    />
                    <span className="text-sm font-semibold tabular-nums">
                      {"time" in o
                        ? o.time
                        : t(`guest.${o.side}`, {
                            day: day(o.side === "before" ? o.arrivalDate : o.departureDate, locale),
                          })}
                    </span>
                    <span className="text-xs text-muted tabular-nums">
                      {"nights" in o ? `${t("guest.moreNights", { nights: o.nights })} · ` : ""}
                      {price}
                      {"fullMinor" in o && o.fullMinor > o.minor ? (
                        <>
                          {" "}
                          <s aria-hidden="true">{money(o.fullMinor, p.currency, locale)}</s>
                          <span className="sr-only">
                            {t("guest.full", { price: money(o.fullMinor, p.currency, locale) })}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <SubmitButton size="sm" testId="order" pendingLabel={t("guest.sending")}>
              {offer.ask ? t("guest.ask", { host }) : t("guest.confirm")}
            </SubmitButton>
            <p className="min-w-0 flex-1 basis-40 text-xs leading-relaxed text-muted">
              {channel !== null
                ? t("guest.howChannel", { channel: channelTitle(channel), host })
                : how(offer, p.paidOn)}
            </p>
          </div>
        </form>
      )}
    </div>
  );

  function how(o: Extract<StayOffer, { state: "open" }>, paidOn: string | null): string {
    if (o.options.every((x) => x.minor === 0))
      return o.ask ? t("guest.howAskFree", { host }) : t("guest.howConfirmFree");
    if (paidOn) return t("guest.howPaidOn", { host, channel: paidOn });
    return o.ask ? t("guest.howAsk", { host }) : t("guest.howConfirm");
  }
}

/** The host's own extras, at the price for this party and these nights. */
async function HostExtras({ p, host }: { p: Portal; host: string }) {
  const [t, locale] = await Promise.all([getTranslations("stayExtras"), getLocale()]);
  const paid = p.extras.some((e) => e.totalMinor > 0);
  return (
    <div
      id="offer-extra"
      className="flex min-w-0 scroll-mt-24 flex-col gap-2"
      data-testid="host-extras"
    >
      <h3 className="text-sm font-semibold text-foreground">{t("guest.extras")}</h3>
      <ul className="flex flex-col divide-y divide-border text-sm">
        {p.extras.map((e) => {
          const mine = p.orders.filter((o) => o.extraId === e.id);
          const waiting = mine.find((o) => o.state === "requested");
          const added = mine
            .filter((o) => o.state === "confirmed")
            .reduce((n, o) => n + o.quantity, 0);
          return (
            <li key={e.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0">
              <div className="min-w-0" aria-live="polite">
                <p>
                  <bdi className="font-medium">{e.name}</bdi>{" "}
                  <span className="text-muted tabular-nums">
                    {e.totalMinor === 0 ? t("guest.free") : money(e.totalMinor, p.currency, locale)}
                    {e.totalMinor > 0 && e.times > 1 && e.per !== "stay"
                      ? ` ${t(e.per === "person" ? "guest.forGuests" : "guest.forNights", { n: e.times })}`
                      : null}
                  </span>
                </p>
                {e.description ? (
                  <p dir="auto" className="text-[13px] leading-relaxed text-muted">
                    {e.description}
                  </p>
                ) : null}
                {waiting || added > 0 ? (
                  <p
                    className={cn(
                      "text-xs font-semibold",
                      waiting ? "text-warning-soft-foreground" : "text-success-soft-foreground",
                    )}
                    data-testid="extra-state"
                  >
                    {waiting ? t("guest.extraAsked") : t("guest.extraAdded", { n: added })}
                  </p>
                ) : null}
              </div>
              {waiting ? (
                <form action={withdrawExtraAction}>
                  <input type="hidden" name="id" value={waiting.id} />
                  <input type="hidden" name="kind" value="extra" />
                  <SubmitButton
                    variant="secondary"
                    size="sm"
                    testId="take-back"
                    pendingLabel={t("guest.takingBack")}
                  >
                    {t("guest.takeBack")}
                  </SubmitButton>
                </form>
              ) : (
                <form action={orderExtraAction}>
                  <input type="hidden" name="kind" value="extra" />
                  <input type="hidden" name="pick" value={e.id} />
                  <SubmitButton
                    variant="secondary"
                    size="sm"
                    className="min-w-20"
                    testId="add-extra"
                    pendingLabel={t("guest.sending")}
                    aria-label={t(e.needsConfirmation ? "guest.askForNamed" : "guest.addNamed", {
                      extra: e.name,
                    })}
                  >
                    {e.needsConfirmation ? t("guest.askFor") : t("guest.add")}
                  </SubmitButton>
                </form>
              )}
            </li>
          );
        })}
      </ul>
      {paid && p.paidOn ? (
        <p className="text-xs leading-relaxed text-muted">
          {t("guest.howPaidOn", { host, channel: p.paidOn })}
        </p>
      ) : null}
    </div>
  );
}
