import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { expectedPayout } from "@pms/core";
import type { BookingRequestRow } from "@pms/db";
import { May } from "@/components/doors";
import { Dots } from "@/components/dots";
import { Checkbox, Chip, cn, Input, Select, SubmitButton } from "@/components/ui";
import { buttonClasses } from "@/components/ui/button";
import { duration, instant, longMoment, money, nightsBetween, stay } from "@/lib/format";
import { resolveRequestAction } from "./requests.actions";

const STATE_COLOR: Record<string, "default" | "accent" | "success" | "warning" | "danger"> = {
  open: "warning",
  deciding: "accent",
  accepted: "success",
  preapproved: "success",
  special_offer: "success",
  declined: "danger",
  cancelled: "default",
  expired: "default",
  resolved_elsewhere: "default",
};
const REASONS = [
  "not_a_good_fit",
  "waiting_for_better_reservation",
  "not_comfortable",
  "dates_not_available",
] as const;
/** From here on the deadline is what matters most on the page. */
const SOON_MINUTES = 6 * 60;

type Say = (key: string, values?: Record<string, string | number>) => string;
const nowMs = () => Date.now();

/**
 * One Airbnb request (spec 09 §9.2; personas: the reservations agent, the owner-operator): what
 * decides about a yes (who, when, what comes in, whether the nights are free), until when an answer
 * counts on the home's clock, and the answers Airbnb takes for this kind. Shown in the requests
 * queue and, `compact`, on the conversation.
 */
export async function RequestCard({
  r,
  compact = false,
  children,
}: {
  r: BookingRequestRow;
  compact?: boolean;
  children?: ReactNode;
}) {
  const [t, locale] = await Promise.all([getTranslations("inbox"), getLocale()]);
  const d = r.details;
  const kind = t(`inquiryKinds.${r.kind}`);
  const payout = expectedPayout(d);
  const by = r.respondBy ? instant(r.respondBy) : null;
  const minutes = by ? Math.floor((Date.parse(by) - nowMs()) / 60_000) : null;
  const when = by ? longMoment(by, r.timezone, locale) : "";
  const nights =
    d.nights ?? (d.checkIn && d.checkOut ? nightsBetween(d.checkIn, d.checkOut) : null);
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 text-sm",
        compact && "rounded-2xl bg-accent-soft/60 px-4 py-3.5",
      )}
      data-testid="request-card"
      data-state={r.state}
      data-kind={r.kind}
    >
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-semibold">
        {compact ? kind : <bdi>{r.guestName ?? kind}</bdi>}
        <Chip size="sm" color={STATE_COLOR[r.state] ?? "default"} data-testid="request-state">
          {t(`requestStates.${r.state}`)}
        </Chip>
      </p>
      {compact ? null : (
        <p className="-mt-1 text-muted">
          <Dots
            parts={[
              r.guestName && kind,
              r.propertyTitle,
              d.listingName !== r.propertyTitle && d.listingName,
            ]}
          />
        </p>
      )}
      <p>
        <Dots
          parts={[
            d.checkIn && d.checkOut ? stay(d.checkIn, d.checkOut, locale) : d.checkIn,
            nights !== null && t("nightsCount", { n: nights }),
            d.guests ? t("guestsCount", { n: d.guests }) : null,
            d.children ? t("childrenAmong", { n: d.children }) : null,
            d.pets ? t("petsCount", { n: d.pets }) : null,
            payout
              ? t("youReceive", { amount: money(payout.minor, payout.currency, locale) })
              : d.payoutText && [d.payoutText, d.currency].filter(Boolean).join(" "),
          ]}
        />
      </p>
      {r.now ? (
        <p className="text-muted" data-testid="request-now">
          <Dots
            parts={[
              t("changeNow", { stay: stay(r.now.arrival, r.now.departure, locale) }),
              t("guestsCount", { n: r.now.guests }),
            ]}
          />
        </p>
      ) : null}
      {children}
      {r.state === "open" ? (
        <>
          {r.free === null ? null : (
            <p
              className={r.free ? "text-success" : "font-medium text-danger"}
              data-testid="request-nights"
              data-free={r.free}
            >
              {t(r.free ? "nightsFree" : "nightsTaken")}
            </p>
          )}
          {minutes === null ? null : (
            <p
              className={minutes < SOON_MINUTES ? "font-medium text-danger" : "font-medium"}
              data-testid="request-deadline"
            >
              {minutes < 0 ? (
                t("timeUp", { when })
              ) : (
                <Dots
                  parts={[
                    t("respondByAt", { when }),
                    t("timeLeft", { time: left(minutes, locale) }),
                  ]}
                />
              )}
            </p>
          )}
          <May do="booking:modify">
            <Answers r={r} t={t} />
          </May>
        </>
      ) : r.state === "deciding" ? (
        <p className="text-muted">{t("decisionOnItsWay")}</p>
      ) : null}
    </div>
  );
}

/** "22 hr", and with the minutes once they count. */
const left = (minutes: number, locale: string): string =>
  duration(minutes < 180 ? Math.max(1, minutes) : Math.round(minutes / 60) * 60, locale);

function Answers({ r, t }: { r: BookingRequestRow; t: Say }) {
  const hidden = (
    <>
      <input type="hidden" name="requestId" value={r.id} />
      <input type="hidden" name="propertyId" value={r.propertyId} />
    </>
  );
  // a yes to nights that are gone is not the button to press first
  const yes = r.free === false ? "secondary" : "primary";
  const currency = r.details.currency ?? "";
  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-start gap-2">
        {r.kind === "inquiry" ? (
          <>
            <form id={`yes-${r.id}`} action={resolveRequestAction}>
              {hidden}
              <input type="hidden" name="decision" value="preapproval" />
              <SubmitButton size="sm" variant={yes} testId="request-preapprove">
                {t("preApprove")}
              </SubmitButton>
            </form>
            <More label={t("sendSpecialOffer")} testId="request-offer">
              <form action={resolveRequestAction} className="flex flex-col gap-2">
                {hidden}
                <input type="hidden" name="decision" value="special_offer" />
                <div className="flex flex-wrap items-end gap-2">
                  <Input
                    name="totalPrice"
                    type="number"
                    min={1}
                    step="1"
                    required
                    placeholder={t("specialOfferTotal", { currency })}
                    aria-label={t("specialOfferTotal", { currency })}
                    className="w-44"
                  />
                  <SubmitButton size="sm" testId="request-special-offer">
                    {t("sendSpecialOffer")}
                  </SubmitButton>
                </div>
                <p className="text-xs text-muted">{t("specialOfferHint")}</p>
              </form>
            </More>
            <Checkbox
              form={`yes-${r.id}`}
              name="blockInstantBooking"
              value="1"
              className="basis-full"
            >
              {t("holdNights")}
            </Checkbox>
          </>
        ) : r.kind === "reservation_request" ? (
          <>
            <form action={resolveRequestAction}>
              {hidden}
              <input type="hidden" name="decision" value="accept" />
              <SubmitButton size="sm" variant={yes} testId="request-accept">
                {t("acceptRequest")}
              </SubmitButton>
            </form>
            <More label={t("declineRequest")} testId="request-no">
              <form action={resolveRequestAction} className="flex flex-col gap-2">
                {hidden}
                <input type="hidden" name="decision" value="decline" />
                <div className="flex flex-wrap items-end gap-2">
                  {/* no reason is picked in advance: one of them closes the nights on Airbnb */}
                  <Select
                    name="reason"
                    size="sm"
                    defaultValue=""
                    required
                    aria-label={t("declineReason")}
                  >
                    <option value="" disabled>
                      {t("declineReason")}
                    </option>
                    {REASONS.map((k) => (
                      <option key={k} value={k}>
                        {t(`declineReasons.${k}`)}
                      </option>
                    ))}
                  </Select>
                  <Input
                    name="messageToGuest"
                    placeholder={t("messageToGuest")}
                    aria-label={t("messageToGuest")}
                    className="w-72 max-w-full"
                  />
                  <SubmitButton size="sm" variant="danger" testId="request-decline">
                    {t("declineSend")}
                  </SubmitButton>
                </div>
                <p className="text-xs text-muted">{t("declineDatesHint")}</p>
              </form>
            </More>
          </>
        ) : (
          (["accept", "decline", "cancel"] as const).map((k) => (
            <form key={k} action={resolveRequestAction}>
              {hidden}
              <input type="hidden" name="decision" value={k} />
              <SubmitButton
                size="sm"
                variant={k === "accept" ? yes : k === "decline" ? "danger" : "ghost"}
                testId={`request-${k}`}
              >
                {t(`alterationAnswers.${k}`)}
              </SubmitButton>
            </form>
          ))
        )}
      </div>
      <p className="max-w-2xl text-xs text-muted">{t(`answerMeans.${r.kind}`)}</p>
    </>
  );
}

/** The answer that asks for something more: a button that opens what belongs to it, underneath. */
function More({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <details className="group open:order-last open:basis-full">
      <summary
        className={buttonClasses(
          "secondary",
          "sm",
          "cursor-pointer list-none [&::-webkit-details-marker]:hidden",
        )}
        data-testid={testId}
      >
        {label}
      </summary>
      <div className="pt-3">{children}</div>
    </details>
  );
}
