"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  breakEvenMarkup,
  guestPrice,
  leftAfter,
  Money,
  type Markups,
  type OtaChannel,
} from "@pms/core";
import { Alert, Button, Chip, Dialog, Figure } from "@/components/ui";
import { bpsToPercent } from "@/lib/amounts";
import { channelColour, channelNameOf } from "@/lib/channels";
import { listed, money, share } from "@/lib/format";
import type { Draft } from "./draft";
import { nightOf } from "./example";
import { Row } from "./fields";
import { MARKUP_COLOUR, unsent } from "./markup";
import type { ChannelAdds, ChargesChange, FeePlace } from "./types";

/**
 * What each channel adds to the calendar's price (spec 06 §6.6): the percentage, what a guest
 * pays there and what is left of it, and whether the channel does it. The figure that covers the
 * channel's own share is one press away, since +15 % does not cover a commission of 15 %.
 */

/** An amount inside a sentence of either direction. */
const ltr = (x: ReactNode) => <bdi dir="ltr">{x}</bdi>;

const Dot = ({ channel }: { channel: OtaChannel }) => (
  <span
    aria-hidden="true"
    className="size-2 shrink-0 rounded-full"
    style={{ background: channelColour(channel) }}
  />
);

export function ChannelsPart({
  place,
  typed,
  markupBps,
  changed,
  trouble,
  onChange,
  onTell,
  onArrive,
  can,
}: {
  place: FeePlace;
  typed: Draft["markup"];
  /** What can be read of it. */
  markupBps: Markups;
  /** The channels whose figure is another one than before. */
  changed: readonly OtaChannel[];
  trouble: (channel: OtaChannel) => string | null;
  onChange: (channel: OtaChannel, text: string) => void;
  /** Tell a channel now, together with everything else typed here. */
  onTell: (channel: OtaChannel) => void;
  onArrive: (elementId: string) => void;
  can: boolean;
}) {
  const t = useTranslations("feesPage");
  const locale = useLocale();
  /** Channels the place is not on yet, brought in to set a figure ahead of their first prices. */
  const [ahead, setAhead] = useState<ReadonlySet<OtaChannel>>(new Set());
  const { currency } = place;
  const night = Money.of(nightOf(place), currency);
  const amount = (m: Money) => money(m.minor, currency, locale);
  const here = place.adds.filter(
    (a) => a.state !== "off" || a.markupBps > 0 || typed[a.channel] !== "" || ahead.has(a.channel),
  );
  const missing = place.adds.filter((a) => !here.includes(a));
  return (
    <>
      {here.length === 0 ? <p className="text-sm text-muted">{t("adds.none")}</p> : null}
      {here.map((a) => {
        const name = channelNameOf(a.channel);
        const bps = markupBps[a.channel] ?? 0;
        const guest = guestPrice(night, bps);
        const cover = a.keeps && breakEvenMarkup(a.keeps.bps);
        const error = trouble(a.channel);
        return (
          <Row
            key={a.channel}
            data-testid="channel-adds"
            data-channel={a.channel}
            label={
              <span className="inline-flex items-center gap-2">
                <Dot channel={a.channel} />
                {name}
              </span>
            }
            hint={a.keeps ? t("adds.keeps", { percent: share(a.keeps.bps, locale) }) : undefined}
            error={error}
            errorId={`markup-${a.channel}-error`}
          >
            <Figure
              id={`charge-markup-${a.channel}`}
              label={t("adds.of", { channel: name })}
              value={typed[a.channel]}
              onChange={(v) => onChange(a.channel, v)}
              before="+"
              after="%"
              placeholder="0"
              bad={error !== null}
              describedBy={error ? `markup-${a.channel}-error` : `markup-${a.channel}-now`}
              className="w-24"
              testId="markup"
            />
            <span className="tabular-nums" data-testid="markup-pays">
              {a.keeps
                ? t.rich("adds.paysLeft", {
                    guest: amount(guest),
                    left: amount(leftAfter(guest, a.keeps.bps)),
                    m: ltr,
                    b: (x) => <b className="font-semibold">{ltr(x)}</b>,
                  })
                : t.rich("adds.pays", { guest: amount(guest), m: ltr })}
            </span>
            {can && cover && bps < cover ? (
              <button
                type="button"
                onClick={() => {
                  onChange(a.channel, bpsToPercent(cover));
                  onArrive(`charge-markup-${a.channel}`);
                }}
                aria-label={t("adds.coverOf", { channel: name, percent: share(cover, locale) })}
                className="-mx-2 rounded-full px-2 py-1 text-xs font-semibold text-accent hover:underline pointer-coarse:-my-2 pointer-coarse:min-h-11"
                data-testid="markup-cover"
              >
                {t("adds.cover", { percent: share(cover, locale) })}
              </button>
            ) : null}
            <Standing
              adds={a}
              changed={changed.includes(a.channel)}
              nothing={bps === 0}
              onTell={() => onTell(a.channel)}
              can={can}
            />
          </Row>
        );
      })}
      {can && missing.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">{t("adds.ahead")}</span>
          {missing.map((a) => (
            <Button
              key={a.channel}
              size="sm"
              variant="outline"
              onClick={() => {
                setAhead(new Set([...ahead, a.channel]));
                onArrive(`charge-markup-${a.channel}`);
              }}
              data-testid={`ahead-${a.channel}`}
            >
              + {channelNameOf(a.channel)}
            </Button>
          ))}
        </div>
      ) : null}
      {here.length > 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {t.rich("adds.note", { price: amount(night), m: ltr })}
          {here.some((a) => a.keeps) ? ` ${t("adds.noteKeeps")}` : null}
        </p>
      ) : null}
    </>
  );
}

/** Whether the channel goes by this figure, and what to do when it does not. */
function Standing({
  adds: a,
  changed,
  nothing,
  onTell,
  can,
}: {
  adds: ChannelAdds;
  changed: boolean;
  /** Nothing is added, so there is nothing to wait for either. */
  nothing: boolean;
  onTell: () => void;
  can: boolean;
}) {
  const t = useTranslations("feesPage");
  const locale = useLocale();
  const channel = channelNameOf(a.channel);
  const id = `markup-${a.channel}-now`;
  const line = (text: ReactNode) => (
    <span id={id} className="basis-full text-xs text-muted">
      {text}
    </span>
  );
  if (a.state === "off") return nothing && !changed ? null : line(t("adds.off", { channel }));
  if (a.state === "later") return nothing && !changed ? null : line(t("adds.later", { channel }));
  if (changed) return line(t("adds.onSave", { channel }));
  if (a.state === "own" && !unsent(a)) return null;
  if (a.state === "same" && nothing) return null;
  const standing = { "data-testid": "markup-standing", "data-state": a.state };
  if (a.state === "same" || a.state === "sending") {
    return (
      <Chip size="sm" color={MARKUP_COLOUR[a.state]} {...standing}>
        {t(`adds.chip.${a.state}`)}
      </Chip>
    );
  }
  const now =
    a.nowBps === null
      ? null
      : a.nowBps > 0
        ? t("adds.stillAdds", { channel, percent: share(a.nowBps, locale) })
        : t("adds.addsNothing", { channel });
  return (
    <Alert
      id={id}
      tone={a.state === "refused" ? "error" : "warning"}
      live={false}
      className="basis-full"
      {...standing}
    >
      {a.state === "refused" ? (
        <p>{t("adds.refused", { channel, why: markupTrouble(a, t) })}</p>
      ) : null}
      <p>{now ?? (a.state === "own" ? t("adds.own", { channel }) : null)}</p>
      {a.state === "own" && a.markupBps > 0 && now === null ? (
        <p className="mt-1">{t("adds.ownTwice", { channel })}</p>
      ) : null}
      {can ? (
        <Button
          variant="secondary"
          size="sm"
          className="mt-2"
          onClick={onTell}
          data-testid="markup-tell"
        >
          {t(a.state === "refused" ? "airbnb.again" : "adds.send")}
        </Button>
      ) : null}
    </Alert>
  );
}

/** The reasons that are ours; anything else is what the channel said. */
const WHY = new Set(["not_linked", "changed", "unreachable"]);
const markupTrouble = (
  a: ChannelAdds,
  t: (key: string, values?: Record<string, string>) => string,
): string =>
  a.error !== null && WHY.has(a.error)
    ? t(`adds.why.${a.error}`, { channel: channelNameOf(a.channel) })
    : (a.error ?? "");

/**
 * Markups from before they could be sent: shown in the calendar, known to no channel. Nothing
 * goes out by itself, because a host may have raised the prices on the channel by hand.
 */
export function UnsentMarkups({
  places,
  busy,
  onSend,
}: {
  places: readonly FeePlace[];
  busy: boolean;
  onSend: (changes: ChargesChange[]) => void;
}) {
  const t = useTranslations("feesPage");
  const tp = useTranslations("perPlace");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const waiting = places
    .map((p) => ({ place: p, adds: p.adds.filter(unsent) }))
    .filter((w) => w.adds.length > 0);
  if (waiting.length === 0) return null;
  const channels = [...new Set(waiting.flatMap((w) => w.adds.map((a) => a.channel)))];
  return (
    <>
      <Alert
        tone="warning"
        live={false}
        title={t("adds.unsent.title", { count: waiting.length })}
        data-testid="unsent-markups"
      >
        <p>{t("adds.unsent.body", { channels: listed(channels.map(channelNameOf), locale) })}</p>
        <Button
          variant="secondary"
          size="sm"
          className="mt-2"
          onClick={() => setOpen(true)}
          data-testid="unsent-open"
        >
          {t("adds.unsent.open")}
        </Button>
      </Alert>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("adds.unsent.dialog")}
        description={t("adds.unsent.lead")}
        className="w-[min(34rem,calc(100vw-2rem))]"
        testId="unsent-dialog"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {tp("cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setOpen(false);
                onSend(
                  waiting.map((w) => ({
                    propertyId: w.place.propertyId,
                    tell: w.adds.map((a) => a.channel),
                  })),
                );
              }}
              data-testid="unsent-send"
            >
              {t("adds.unsent.send", { count: waiting.length })}
            </Button>
          </>
        }
      >
        <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {waiting.map((w) => (
            <li
              key={w.place.propertyId}
              className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-3.5 py-2.5 text-sm"
            >
              <bdi className="font-medium">{w.place.name}</bdi>
              <span className="text-muted">
                {w.adds.map((a, i) => (
                  <span key={a.channel}>
                    {i > 0 ? " · " : null}
                    <bdi>{`${channelNameOf(a.channel)} +${share(a.markupBps, locale)}`}</bdi>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <Alert tone="warning" live={false}>
          {t("adds.unsent.twice")}
        </Alert>
      </Dialog>
    </>
  );
}
