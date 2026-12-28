"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Facts,
  announce,
  cn,
  type ChipColor,
} from "@/components/ui";
import { exactMoney, moment, nightsBetween, stay, timeLeft } from "@/lib/format";
import type { RequestAnswer, RequestView } from "@/server/requests";
import { AcceptTwice, DeclineDialog, OfferDialog } from "./answer-dialogs";
import { answerRequestAction } from "./requests.actions";

/** Three hours before the end it is said in red, as the notice does. */
const LATE_MIN = 180;

export type Answer = Omit<RequestAnswer, "propertyId" | "requestId">;

/**
 * An Airbnb guest who asks before booking (spec 09 §9.12): what they want, what it is worth,
 * whether the nights are free and how long is left, with the answers Airbnb takes for it. Shown
 * on the requests page and `within` the conversation, where the guest and their words are: beside
 * it, or under a bar that already says what is asked and until when.
 */
export function RequestCard({
  r,
  mayAnswer,
  within,
}: {
  r: RequestView;
  mayAnswer: boolean;
  within?: "aside" | "bar";
}) {
  const t = useTranslations("requests");
  const locale = useLocale();
  const [asking, setAsking] = useState<"twice" | "decline" | "offer" | null>(null);
  const [hold, setHold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const guest = r.guest ?? t("someone");
  const nights = r.from && r.to ? nightsBetween(r.from, r.to) : 0;
  const open = r.state === "open";
  const here = within !== undefined;

  /** Sent, or the reason why not; a dialog that asked stays open with it. */
  const send = (a: Answer) =>
    start(async () => {
      setError(null);
      try {
        const done = await answerRequestAction({ propertyId: r.propertyId, requestId: r.id, ...a });
        if (!done.ok) {
          setError(done.words);
          return announce(done.words);
        }
        setAsking(null);
        announce(t("sending"));
      } catch {
        setError(t("failed"));
        announce(t("failed"));
      }
    });

  const each = (minor: number) =>
    nights > 1
      ? t("aNight", { amount: exactMoney(Math.round(minor / nights), r.currency, locale) })
      : null;
  const amount = (minor: number) => <bdi dir="ltr">{exactMoney(minor, r.currency, locale)}</bdi>;
  const dates = r.from && r.to ? stay(r.from, r.to, locale) : null;
  const facts: Array<[React.ReactNode, React.ReactNode]> = [];
  if (r.now && r.from && r.to)
    facts.push([t("stayNow"), stay(r.now.from, r.now.to, locale)], [t("askedFor"), dates]);
  const worth = t(r.kind === "inquiry" ? "youGet" : "price");
  if (r.worthMinor !== null)
    facts.push([
      worth,
      <Dotted
        key="worth"
        parts={[<strong key="all">{amount(r.worthMinor)}</strong>, each(r.worthMinor)]}
      />,
    ]);
  else if (r.worthText) facts.push([worth, <bdi key="worth">{r.worthText}</bdi>]);
  if (r.calendarMinor !== null)
    facts.push([
      t("calendar"),
      t("calendarIs", { amount: exactMoney(r.calendarMinor, r.currency, locale) }),
    ]);
  if (r.room)
    facts.push([
      t("nightsAre"),
      <span
        key="room"
        className={cn("font-medium", r.room.free ? "text-success" : "text-danger")}
        data-free={r.room.free}
      >
        {r.room.free
          ? t(r.room.tight ? "tight" : "free")
          : r.room.by
            ? t("takenBy", { guest: r.room.by })
            : t("taken")}
      </span>,
    ]);
  if (open && r.respondBy) facts.push([t("until"), moment(r.respondBy, locale, r.zone)]);

  const people = [
    nights > 0 ? t("nights", { n: nights }) : null,
    r.people.guests ? t("guests", { n: r.people.guests }) : null,
    r.people.children > 0 ? t("children", { n: r.people.children }) : null,
    r.people.infants > 0 ? t("infants", { n: r.people.infants }) : null,
    r.people.pets > 0 ? t("pets", { n: r.people.pets }) : null,
  ];
  const left = r.minutesLeft;
  // two guests in one place is never the answer that stands out
  const free = r.room?.free ?? true;
  return (
    <article
      className={cn(
        "flex flex-col gap-4",
        !here && "rounded-card border bg-surface p-4 sm:p-5",
        !here && (open ? "border-accent/40" : "border-border"),
      )}
      data-testid="request-card"
      data-state={r.state}
      data-kind={r.kind}
    >
      {within === "bar" ? (
        <p className="text-sm text-muted">
          <Dotted parts={people} />
        </p>
      ) : (
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h3
              className={cn(
                "leading-snug font-bold wrap-anywhere",
                here ? "font-sans text-sm" : "font-display text-lg",
              )}
            >
              {here ? t(`here.${r.kind}`) : t(`wants.${r.kind}`, { guest, place: r.place })}
            </h3>
            <p className="text-sm text-muted">
              <Dotted parts={[r.now ? null : dates, ...people]} />
            </p>
          </div>
          {open && left !== null ? (
            <Chip color={left <= LATE_MIN ? "danger" : "warning"} data-testid="request-left">
              {left > 0 ? t("left", { time: timeLeft(left, locale) }) : t("over")}
            </Chip>
          ) : null}
        </header>
      )}

      {r.refused && open ? (
        <Alert tone="error" title={t("refused")}>
          <span dir="ltr">{r.refused}</span>
        </Alert>
      ) : null}
      {facts.length > 0 ? <Facts items={facts} /> : null}
      {!here && r.said ? (
        <blockquote
          dir="auto"
          className="border-s-2 border-border ps-3 text-sm whitespace-pre-line wrap-anywhere"
        >
          {r.said}
        </blockquote>
      ) : null}
      {!here && (r.threadId ?? r.bookingId) ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {r.threadId ? (
            <Link href={`/inbox?view=all&thread=${r.threadId}`} className="underline">
              {t("conversation")}
            </Link>
          ) : null}
          {r.bookingId ? (
            <Link href={`/reservations/${r.bookingId}`} className="underline">
              {t("reservation")}
            </Link>
          ) : null}
        </p>
      ) : null}

      {error && asking === null ? <Alert>{error}</Alert> : null}
      {r.state === "deciding" ? (
        <p className="text-sm text-muted" role="status">
          {t("sending")}
        </p>
      ) : open && !mayAnswer ? (
        <p className="text-sm text-muted">{t("readOnly")}</p>
      ) : open ? (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center gap-2">
            {r.kind === "inquiry" ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => send({ answer: "preapprove", hold })}
                  data-testid="request-preapprove"
                >
                  {t("preapprove")}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setAsking("offer")}
                  data-testid="request-offer"
                >
                  {t("offer")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant={free ? "primary" : "outline"}
                  disabled={busy}
                  onClick={() => (free ? send({ answer: "accept" }) : setAsking("twice"))}
                  data-testid="request-accept"
                >
                  {t(r.kind === "reservation_request" ? "accept" : "acceptChange")}
                </Button>
                <Button
                  variant={free ? "outline" : "primary"}
                  disabled={busy}
                  onClick={() =>
                    r.kind === "reservation_request"
                      ? setAsking("decline")
                      : send({ answer: "decline" })
                  }
                  data-testid="request-decline"
                >
                  {t(r.kind === "reservation_request" ? "decline" : "keepStay")}
                </Button>
                {r.kind === "alteration_request" ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => send({ answer: "withdraw" })}
                    data-testid="request-withdraw"
                  >
                    {t("withdraw")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
          {r.kind === "inquiry" ? (
            <Checkbox checked={hold} onChange={setHold} testId="request-hold">
              {t("hold")}
            </Checkbox>
          ) : null}
          <p className="text-sm text-muted">{t(`hint.${r.kind}`)}</p>
        </div>
      ) : (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <Outcome r={r} />
          <AnsweredBy r={r} />
        </p>
      )}

      {asking === "twice" ? (
        <AcceptTwice
          by={r.room?.by ?? null}
          busy={busy}
          error={error}
          onClose={() => setAsking(null)}
          onAccept={() => send({ answer: "accept" })}
        />
      ) : asking === "decline" ? (
        <DeclineDialog
          guest={guest}
          free={free}
          busy={busy}
          error={error}
          onClose={() => setAsking(null)}
          onDecline={(reason, message) =>
            send({ answer: "decline", reason, ...(message ? { message } : {}) })
          }
        />
      ) : asking === "offer" ? (
        <OfferDialog
          guest={guest}
          currency={r.currency}
          nights={nights}
          fromMinor={r.worthMinor ?? r.calendarMinor}
          busy={busy}
          error={error}
          onClose={() => setAsking(null)}
          onOffer={(total) => send({ answer: "offer", total })}
        />
      ) : null}
    </article>
  );
}

const OUTCOME_COLOR: Record<string, ChipColor> = {
  accepted: "success",
  preapproved: "success",
  special_offer: "success",
  declined: "default",
  cancelled: "default",
  expired: "warning",
  resolved_elsewhere: "default",
};

/** How it ended. */
export function Outcome({ r }: { r: RequestView }) {
  const t = useTranslations("requests");
  const locale = useLocale();
  const offered = r.state === "special_offer" ? r.answered?.offerMinor : null;
  return (
    <Chip size="sm" color={OUTCOME_COLOR[r.state] ?? "default"} data-testid="request-state">
      {offered
        ? t("states.special_offerOf", { amount: exactMoney(offered, r.currency, locale) })
        : t(`states.${r.state}`)}
    </Chip>
  );
}

/** Who answered it and when; nobody when its time ran out. */
export function AnsweredBy({ r }: { r: RequestView }) {
  const t = useTranslations("requests");
  const locale = useLocale();
  if (!r.answered) return null;
  const when = moment(r.answered.at, locale, r.zone);
  if (r.state === "expired") return <span>{when}</span>;
  const who = r.answered.by ?? t(r.answered.here ? "overApi" : "onAirbnb");
  return <span>{t("by", { who, when })}</span>;
}
