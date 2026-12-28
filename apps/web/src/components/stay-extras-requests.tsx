"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { channelKey } from "@pms/core";
import type { OpenRequest } from "@pms/jobs";
import { answerExtraAction } from "@/app/(console)/reservations/extras/extras.actions";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { whyText, wishText, type SayExtras } from "@/components/stay-extras-text";
import { Alert, announce, Button, Chip } from "@/components/ui";
import { channelLabel, elapsed, money, stay } from "@/lib/format";

/**
 * What guests asked for, each with what the calendar says about it right now (spec 10 §10.5a):
 * a yes that could not be kept is not offered, and the reason takes its place.
 */
export function Requests({
  requests,
  compact = false,
}: {
  requests: readonly OpenRequest[];
  /** Beside the reservation or the conversation, where the guest and the stay are known. */
  compact?: boolean;
}) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {requests.map((r) => (
        <Request key={r.order.id} r={r} compact={compact} />
      ))}
    </ul>
  );
}

function Request({ r, compact }: { r: OpenRequest; compact: boolean }) {
  const t = useTranslations("stayExtras");
  const say = t as unknown as SayExtras;
  const locale = useLocale();
  const { order: o } = r;
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const what = wishText(o, say, locale);
  const answer = (yes: boolean) =>
    start(async () => {
      const x = await answerExtraAction({ propertyId: o.propertyId, id: o.id, yes }).catch(
        () => null,
      );
      const code = x?.ok ? null : (x?.code ?? "other");
      setFailed(code);
      announce(
        code === null
          ? t(yes ? "requests.saidYes" : "requests.saidNo")
          : t("requests.failed.other"),
      );
    });
  const amount = o.amountMinor === 0 ? t("guest.free") : money(o.amountMinor, o.currency, locale);
  const why = r.why
    ? whyText(r.why, say, locale)
    : r.others.length > 0
      ? t("requests.others", { times: r.others.join(", ") })
      : null;
  return (
    <li
      className="flex flex-col gap-2.5 py-4 first:pt-0 last:pb-0"
      data-testid="extra-request"
      data-possible={r.possible ? "1" : "0"}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-semibold">
            <span className="inline-block first-letter:uppercase">{what}</span>{" "}
            <span className="font-normal text-muted tabular-nums">· {amount}</span>
          </p>
          <p className="mt-0.5 text-xs text-muted">
            {compact ? null : (
              <>
                <Link
                  href={`/reservations/${o.bookingId}`}
                  className="font-semibold text-foreground hover:underline"
                >
                  <bdi>{o.guestName}</bdi>
                </Link>{" "}
                · <bdi>{o.propertyTitle}</bdi> · {stay(o.arrivalDate, o.departureDate, locale)} ·{" "}
                <bdi>{channelLabel(o.channel, t("preview.direct"))}</bdi> ·{" "}
              </>
            )}
            <span suppressHydrationWarning>
              {t("requests.asked", { ago: elapsed(o.requestedAt, new Date(), locale) })}
            </span>
          </p>
        </div>
        <May do="booking:modify">
          <div className="flex shrink-0 gap-2">
            {r.possible ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => answer(true)}
                data-testid="extra-yes"
                aria-label={`${t("requests.yes")}: ${what}`}
              >
                {t("requests.yes")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => answer(false)}
              data-testid="extra-no"
              aria-label={`${t("requests.no")}: ${what}`}
            >
              {t("requests.no")}
            </Button>
          </div>
        </May>
      </div>
      {r.possible ? (
        <p className="text-[13px] leading-relaxed text-muted">{after(r, t as never)}</p>
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] leading-relaxed">
          <Chip size="sm" color="warning">
            {t("requests.gone")}
          </Chip>
          <span>{why}</span>
        </p>
      )}
      {failed ? (
        <Alert>
          {t(
            failed === "not_offered" || failed === "answered"
              ? `requests.failed.${failed}`
              : "requests.failed.other",
          )}
        </Alert>
      ) : null}
    </li>
  );
}

/** What a yes sets going, so that nobody has to wonder what is left to do. */
function after({ order: o }: OpenRequest, t: (key: string, v?: object) => string): string {
  const channel = channelLabel(o.channel, "");
  if (o.kind === "extra_night")
    return channel ? t("requests.afterNightChannel", { channel }) : t("requests.afterNight");
  const paid = o.amountMinor > 0;
  const happens = t(
    o.kind === "extra"
      ? paid
        ? "requests.afterExtra"
        : "requests.afterFree"
      : o.closesNight
        ? "requests.afterHoursClosed"
        : "requests.afterHours",
  );
  return paid && o.channel !== null && channelKey(o.channel) === "airbnb"
    ? `${happens} ${t("requests.thenAirbnb")}`
    : happens;
}
