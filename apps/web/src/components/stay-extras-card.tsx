"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { channelKey, channelTitle, type StayOffer } from "@pms/core";
import type { StayExtraRow } from "@pms/db";
import {
  cancelExtraAction,
  giveExtraAction,
} from "@/app/(console)/reservations/extras/extras.actions";
import { useMay } from "@/components/doors";
import { Requests } from "@/components/stay-extras-requests";
import { optionValue, whyText, wishText, type SayExtras } from "@/components/stay-extras-text";
import { Alert, announce, Button, Card, ConfirmSubmit, Input, Select } from "@/components/ui";
import { decimalToMinor, minorToDecimal } from "@/lib/amounts";
import { day, money } from "@/lib/format";
import type { StayExtrasPanel } from "@/server/stay-extras";

/**
 * What was added to one stay, what waits for an answer, and a way to give the guest something
 * agreed on the phone (spec 10 §10.5a): the same card beside the reservation and beside the
 * conversation.
 */
export function StayExtrasCard({
  panel,
  bare = false,
}: {
  panel: StayExtrasPanel;
  bare?: boolean;
}) {
  const t = useTranslations("stayExtras");
  const agreed = panel.orders.filter((o) => o.state === "confirmed");
  const [giving, setGiving] = useState(false);
  const mayGive = useMay()("booking:modify") && panel.open;
  if (!mayGive && agreed.length === 0 && panel.requests.length === 0) return null;
  const body = (
    <div className="flex flex-col gap-4" data-testid="stay-extras">
      {panel.requests.length > 0 ? <Requests requests={panel.requests} compact /> : null}
      {agreed.length > 0 ? (
        <ul className="flex flex-col gap-2.5 text-sm">
          {agreed.map((o) => (
            <Agreed key={o.id} o={o} />
          ))}
        </ul>
      ) : panel.requests.length === 0 && !giving ? (
        <p className="text-sm text-muted">{t("card.none")}</p>
      ) : null}
      {!mayGive ? null : giving ? (
        <Give panel={panel} onDone={() => setGiving(false)} />
      ) : (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => setGiving(true)}
          data-testid="give-extra"
        >
          {t("card.give")}
        </Button>
      )}
    </div>
  );
  return bare ? body : <Card title={t("card.title")}>{body}</Card>;
}

function Agreed({ o }: { o: StayExtraRow }) {
  const t = useTranslations("stayExtras");
  const locale = useLocale();
  const [failed, setFailed] = useState(false);
  const say = t as unknown as SayExtras;
  const what = wishText(o, say, locale);
  const onAirbnb = o.channel !== null && channelKey(o.channel) === "airbnb";
  const may = useMay()("booking:modify");
  const callOff = async () => {
    const r = await cancelExtraAction({
      propertyId: o.propertyId,
      id: o.id,
      tellGuest: true,
    }).catch(() => null);
    setFailed(!r?.ok);
    if (r?.ok) announce(t("card.calledOff"));
  };
  return (
    <li className="flex flex-col gap-1" data-testid="agreed-extra" data-kind={o.kind}>
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="inline-block font-semibold first-letter:uppercase">{what}</span>{" "}
          <span className="text-muted tabular-nums">
            · {o.amountMinor === 0 ? t("guest.free") : money(o.amountMinor, o.currency, locale)}
          </span>
        </span>
        {o.kind === "extra_night" || !may ? null : (
          <form action={callOff} className="shrink-0">
            <ConfirmSubmit
              variant="secondary"
              size="sm"
              title={t("card.offTitle", { what })}
              body={t(o.kind === "extra" ? "card.offExtra" : "card.offHours")}
              confirmLabel={t("card.offConfirm")}
              cancelLabel={t("card.offKeep")}
              aria-label={`${t("card.off")}: ${what}`}
              testId="call-off"
            >
              {t("card.off")}
            </ConfirmSubmit>
          </form>
        )}
      </div>
      {onAirbnb && o.amountMinor > 0 && o.kind !== "extra_night" ? (
        <p className="text-xs text-muted">{t("card.askOnAirbnb")}</p>
      ) : null}
      {o.channel !== null && o.kind === "extra_night" ? (
        <p className="text-xs text-muted">
          {t("card.changeThere", { channel: channelTitle(o.channel) })}
        </p>
      ) : null}
      {failed ? <Alert>{t("requests.failed.other")}</Alert> : null}
    </li>
  );
}

interface Pick {
  /** `kind|pick`, the value of the select. */
  value: string;
  label: string;
  minor: number;
}

function Give({ panel, onDone }: { panel: StayExtrasPanel; onDone: () => void }) {
  const t = useTranslations("stayExtras");
  const locale = useLocale();
  const say = t as unknown as SayExtras;
  const price = (minor: number) =>
    minor === 0 ? t("guest.free") : money(minor, panel.currency, locale);
  const timeName = (o: Extract<StayOffer, { state: "open" }>, value: string) =>
    o.kind === "extra_night"
      ? ""
      : wishText(
          {
            kind: o.kind,
            time: value,
            day: o.day,
            name: null,
            quantity: 1,
            side: null,
            nightly: null,
          },
          say,
          locale,
        );
  const groups: Array<{ name: string; why: string | null; picks: Pick[] }> = [
    ...panel.offers
      // the dates of a channel's booking are changed on the channel
      .filter((o) => !(o.kind === "extra_night" && panel.channel !== null))
      .map((o) => ({
        name: t(`kind.${o.kind}`),
        why: o.state === "closed" ? whyText(o.why, say, locale) : null,
        picks:
          o.state === "closed"
            ? []
            : o.kind === "extra_night"
              ? o.options.map((x) => ({
                  value: `${o.kind}|${optionValue(x)}`,
                  label: `${t("wish.extra_night", { nights: x.nights })}, ${t(`guest.${x.side}`, {
                    day: day(x.side === "before" ? x.arrivalDate : x.departureDate, locale),
                  })}`,
                  minor: x.minor,
                }))
              : o.options.map((x) => ({
                  value: `${o.kind}|${x.time}`,
                  label: timeName(o, x.time),
                  minor: x.minor,
                })),
      })),
    {
      name: t("kind.extra"),
      why: null,
      picks: panel.own.map((e) => ({
        value: `extra|${e.id}`,
        label: e.name,
        minor: e.totalMinor,
      })),
    },
  ];
  const all = groups.flatMap((g) => g.picks);
  const [value, setValue] = useState(all[0]?.value ?? "");
  const [text, setText] = useState(minorToDecimal(all[0]?.minor, panel.currency));
  const [tell, setTell] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const usual = all.find((p) => p.value === value)?.minor ?? 0;
  const amount = decimalToMinor(text, panel.currency);
  const give = () =>
    start(async () => {
      const at = value.indexOf("|");
      const r = await giveExtraAction({
        propertyId: panel.propertyId,
        bookingId: panel.bookingId,
        kind: value.slice(0, at),
        pick: value.slice(at + 1),
        quantity: 1,
        amountMinor: amount ?? 0,
        tellGuest: tell,
      }).catch(() => null);
      if (r?.ok) {
        announce(t("card.given"));
        onDone();
      } else setFailed(r?.code ?? "other");
    });
  const closed = groups.filter((g) => g.why !== null);
  return (
    <div className="flex flex-col gap-3 rounded-control bg-default p-3" data-testid="give-form">
      {all.length === 0 ? (
        <p className="text-sm">{t("card.nothing")}</p>
      ) : (
        <>
          <Select
            label={t("card.what")}
            value={value}
            onChange={(v) => {
              setValue(v);
              setText(minorToDecimal(all.find((p) => p.value === v)?.minor, panel.currency));
            }}
            testId="give-what"
          >
            {groups
              .filter((g) => g.picks.length > 0)
              .map((g) => (
                <optgroup key={g.name} label={g.name}>
                  {g.picks.map((p) => (
                    <option key={p.value} value={p.value}>
                      {`${p.label.charAt(0).toLocaleUpperCase(locale)}${p.label.slice(1)} · ${price(p.minor)}`}
                    </option>
                  ))}
                </optgroup>
              ))}
          </Select>
          <label className="flex flex-col gap-1.5 text-sm font-semibold">
            {t("card.price", { currency: panel.currency })}
            <Input
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={amount === undefined || undefined}
              data-testid="give-price"
            />
            <span className="text-xs font-normal text-muted">
              {t("card.priceHint", { price: price(usual) })}
            </span>
          </label>
          <label className="flex items-center gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={tell}
              onChange={(e) => setTell(e.target.checked)}
              className="h-4.5 w-4.5 shrink-0 rounded-md border-border accent-accent"
              data-testid="give-tell"
            />
            {t("card.tell")}
          </label>
        </>
      )}
      {closed.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs leading-relaxed text-muted">
          {closed.map((g) => (
            <li key={g.name}>
              <strong className="font-semibold">{g.name}:</strong> {g.why}
            </li>
          ))}
        </ul>
      ) : null}
      {failed ? (
        <Alert>
          {t(failed === "not_offered" ? "requests.failed.not_offered" : "requests.failed.other")}
        </Alert>
      ) : null}
      <div className="flex gap-2">
        {all.length > 0 ? (
          <Button
            size="sm"
            disabled={busy || amount === undefined}
            aria-busy={busy || undefined}
            onClick={give}
            data-testid="give-save"
          >
            {busy ? t("form.saving") : t("card.add")}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" disabled={busy} onClick={onDone}>
          {t("card.close")}
        </Button>
      </div>
    </div>
  );
}
