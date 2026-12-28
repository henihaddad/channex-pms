"use client";

import { useId, useState, useTransition, type CSSProperties } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  channelSplit,
  markupToKeep,
  MAX_FEE_BPS,
  MAX_MARKUP_BPS,
  Money,
  type OtaChannel,
} from "@pms/core";
import { May, ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Button, Card, cn } from "@/components/ui";
import { bpsToPercent, percentToBps } from "@/lib/amounts";
import { channelNameOf } from "@/lib/channels";
import { dayInWords, dayMonth, money, percentBps } from "@/lib/format";
import type {
  ChannelFeeRow,
  ChannelPriceCell,
  ChannelPriceRow,
  ChannelPricesView,
} from "@/server/channel-prices";
import { AutoRefresh } from "../../auto-refresh";
import { channelOf } from "../channel-meta";
import { retryChannelPriceAction, saveChannelPricesAction } from "./prices.actions";

type Texts = Readonly<Record<string, string>>;
type Changes = Parameters<typeof saveChannelPricesAction>[0];
type Note = { tone: "success" | "error"; text: string; undo?: Changes };

const key = (propertyId: string, channel: OtaChannel) => `${propertyId}:${channel}`;
/** "18.35" → 1835, "" → 0; null when it does not read as a markup. */
const markupOf = (text: string): number | null => {
  const bps = percentToBps(text);
  return bps === undefined || (bps ?? 0) > MAX_MARKUP_BPS ? null : (bps ?? 0);
};
/**
 * The host's own figure for a channel's fee, null to go by the bookings, `undefined` when it
 * does not read as a fee. An empty field and the measured number mean the same thing.
 */
const feeOf = (text: string, measuredBps: number | undefined): number | null | undefined => {
  const bps = percentToBps(text);
  if (bps === undefined || (bps ?? 0) > MAX_FEE_BPS) return undefined;
  return bps === measuredBps ? null : bps;
};

/**
 * What each channel keeps and what is added for it (spec 06 §6.6a). A percentage alone hides
 * the usual mistake, adding 15% for a fee of 15%, so every number stands next to what the
 * guest pays and what the host keeps for a typical night of a listing of theirs.
 */
export function PricesForm({ view }: { view: ChannelPricesView }) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const [typed, setTyped] = useState<Texts>({});
  const [fees, setFees] = useState<Texts>({});
  const [note, setNote] = useState<Note | null>(null);
  const [busy, act] = useTransition();
  const stored = JSON.stringify([
    view.listings.map((l) => Object.values(l.on).map((c) => c.wantedBps)),
    view.channels.map((c) => c.typedBps),
  ]);
  const [base, setBase] = useState(stored);
  if (base !== stored) {
    // saved, or changed by a colleague: what was typed and now stands is no longer a change
    setBase(stored);
    setTyped((was) =>
      Object.fromEntries(
        view.listings.flatMap((l) =>
          view.channels.flatMap(({ channel }) => {
            const text = was[key(l.id, channel)];
            return text !== undefined && markupOf(text) !== l.on[channel]?.wantedBps
              ? [[key(l.id, channel), text]]
              : [];
          }),
        ),
      ),
    );
    setFees((was) =>
      Object.fromEntries(
        view.channels.flatMap((c) => {
          const text = was[c.channel];
          return text !== undefined && feeOf(text, c.measured?.bps) !== c.typedBps
            ? [[c.channel, text]]
            : [];
        }),
      ),
    );
  }

  const textOf = (l: ChannelPriceRow, channel: OtaChannel) =>
    typed[key(l.id, channel)] ?? bpsToPercent(l.on[channel]?.wantedBps ?? 0);
  const bpsOf = (l: ChannelPriceRow, channel: OtaChannel) => markupOf(textOf(l, channel));
  const feeText = (c: ChannelFeeRow) => fees[c.channel] ?? bpsToPercent(c.feeBps);
  /** What counts as the channel's fee while the host is typing. */
  const feeNow = (c: ChannelFeeRow): number | null => {
    const own = feeOf(feeText(c), c.measured?.bps);
    return own ?? (own === null ? (c.measured?.bps ?? null) : null);
  };

  const markups: Changes["markups"] = [];
  const before: Changes["markups"] = [];
  let bad = 0;
  for (const l of view.listings)
    for (const { channel } of view.channels) {
      const cell = l.on[channel];
      if (!cell) continue;
      const bps = bpsOf(l, channel);
      if (bps === null) bad++;
      else if (bps !== cell.wantedBps) {
        markups.push({ propertyId: l.id, channel, bps });
        before.push({ propertyId: l.id, channel, bps: cell.wantedBps });
      }
    }
  const feeChanges: Changes["fees"] = [];
  const feesBefore: Changes["fees"] = [];
  for (const c of view.channels) {
    const bps = feeOf(feeText(c), c.measured?.bps);
    if (bps === undefined) bad++;
    else if ((bps ?? c.measured?.bps) !== (c.feeBps ?? undefined)) {
      feeChanges.push({ channel: c.channel, bps });
      feesBefore.push({ channel: c.channel, bps: c.typedBps });
    }
  }
  const count = markups.length + feeChanges.length;
  const cells = view.listings.flatMap((l) => Object.values(l.on));
  const unconfirmed: Changes["markups"] = view.listings.flatMap((l) =>
    view.channels.flatMap(({ channel }) => {
      const cell = l.on[channel];
      return cell?.standing === "unconfirmed"
        ? [{ propertyId: l.id, channel, bps: cell.wantedBps }]
        : [];
    }),
  );

  const setMany = (channel: OtaChannel, text: string) => {
    setNote(null);
    setTyped((was) => ({
      ...was,
      ...Object.fromEntries(
        view.listings.filter((l) => l.on[channel]).map((l) => [key(l.id, channel), text]),
      ),
    }));
  };
  const store = (changes: Changes, done: "saved" | "undone", undo?: Changes) =>
    act(async () => {
      const r = await saveChannelPricesAction(changes).catch(() => null);
      const text = !r?.ok
        ? t("save.failed")
        : t(r.sending === 0 ? "save.savedFee" : `save.${done}`);
      setNote(
        r?.ok ? { tone: "success", text, ...(undo ? { undo } : {}) } : { tone: "error", text },
      );
      announce(text);
    });
  const discard = () => {
    setNote(null);
    setTyped({});
    setFees({});
  };

  return (
    <div className="flex flex-col gap-5" data-testid="prices-page">
      <AutoRefresh everyMs={6_000} active={cells.some((c) => c.standing === "sending")} />
      {note ? (
        <Alert tone={note.tone} live={false}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {note.text}
            {note.undo ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => store(note.undo!, "undone")}
                className="font-semibold underline underline-offset-2 disabled:opacity-60"
                data-testid="undo-prices"
              >
                {t("save.undo")}
              </button>
            ) : null}
          </span>
        </Alert>
      ) : null}
      {unconfirmed.length > 0 ? (
        <Alert
          tone="warning"
          live={false}
          title={t("unconfirmed.title", { n: unconfirmed.length })}
          data-testid="prices-unconfirmed"
        >
          <p>{t("unconfirmed.body")}</p>
          <May do="yield_rule:update">
            {" "}
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              disabled={busy}
              onClick={() => store({ fees: [], markups: unconfirmed }, "saved")}
              data-testid="confirm-prices"
            >
              {t("unconfirmed.send")}
            </Button>
          </May>
        </Alert>
      ) : null}

      <ReadOnly unless="yield_rule:update">
        {" "}
        <div
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] gap-5",
            view.channels.length > 1 && "md:grid-cols-2",
            view.channels.length === 3 && "xl:grid-cols-3",
            view.channels.length === 4 && "2xl:grid-cols-4",
          )}
        >
          {view.channels.map((c) => {
            const on = view.listings.filter((l) => l.on[c.channel]);
            return (
              <ChannelCard
                key={c.channel}
                row={c}
                since={dayInWords(view.since, locale)}
                feeText={feeText(c)}
                onFee={(text) => {
                  setNote(null);
                  setFees((was) => ({ ...was, [c.channel]: text }));
                }}
                fee={feeNow(c)}
                adds={on.map((l) => bpsOf(l, c.channel))}
                addText={
                  new Set(on.map((l) => textOf(l, c.channel))).size === 1
                    ? textOf(on[0]!, c.channel)
                    : ""
                }
                onAdd={(text) => setMany(c.channel, text)}
                example={on.find((l) => l.priceMinor !== null) ?? null}
              />
            );
          })}
        </div>
        <Card title={t("list.title")} description={t("list.sub")}>
          <Listings
            view={view}
            textOf={textOf}
            feeNow={(channel) => {
              const c = view.channels.find((x) => x.channel === channel);
              return c ? feeNow(c) : null;
            }}
            onText={(l, channel, text) => {
              setNote(null);
              setTyped((was) => ({ ...was, [key(l.id, channel)]: text }));
            }}
            busy={busy}
            onRetry={(propertyId, channel) =>
              act(async () => {
                const r = await retryChannelPriceAction({ propertyId, channel }).catch(() => null);
                if (!r?.ok) setNote({ tone: "error", text: t("save.failed") });
              })
            }
          />
        </Card>
      </ReadOnly>

      <p className="max-w-[760px] text-[13px] leading-relaxed text-muted">
        {t("notes.own")} {t("notes.direct")}{" "}
        <Link
          href="/calendar/settings#discounts"
          className="font-semibold text-accent hover:underline"
        >
          {t("notes.directLink")}
        </Link>
      </p>

      {count > 0 || bad > 0 ? (
        <div
          className="sticky bottom-20 z-10 flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface p-3 ps-5 shadow-float lg:bottom-4"
          data-testid="prices-save-bar"
        >
          <p className="min-w-0 flex-1 basis-52 text-sm">
            {bad > 0 ? (
              <strong>{t("save.fix")}</strong>
            ) : (
              <>
                <strong>{t("save.changes", { n: count })}</strong>{" "}
                {markups.length > 0 ? <span className="text-muted">{t("save.hint")}</span> : null}
              </>
            )}
          </p>
          <Button variant="secondary" size="sm" disabled={busy} onClick={discard}>
            {t("save.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy || bad > 0}
            aria-busy={busy || undefined}
            onClick={() =>
              store({ fees: feeChanges, markups }, "saved", { fees: feesBefore, markups: before })
            }
            data-testid="save-prices"
          >
            {busy ? t("save.saving") : t(markups.length > 0 ? "save.send" : "save.keep")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const field =
  "h-10 w-20 rounded-control border border-border-control bg-surface px-2.5 text-end text-sm font-semibold tabular-nums placeholder:font-normal aria-invalid:border-danger pointer-coarse:h-11";

function Percent({
  id,
  text,
  onText,
  wrong,
  placeholder,
  testId,
  className,
  describedBy,
}: {
  id: string;
  text: string;
  onText: (text: string) => void;
  wrong: boolean;
  placeholder?: string;
  testId: string;
  className?: string;
  describedBy?: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={text}
        placeholder={placeholder}
        aria-invalid={wrong || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onText(e.target.value)}
        onFocus={(e) => e.target.select()}
        data-testid={testId}
        dir="ltr"
        className={cn(field, className)}
      />
      <span className="text-sm">%</span>
    </span>
  );
}

function ChannelCard({
  row,
  since,
  feeText,
  onFee,
  fee,
  adds,
  addText,
  onAdd,
  example,
}: {
  row: ChannelFeeRow;
  since: string;
  feeText: string;
  onFee: (text: string) => void;
  /** Basis points the channel keeps, as far as known. */
  fee: number | null;
  /** What each connected listing adds; null where the text does not read as a number. */
  adds: Array<number | null>;
  /** What all of them add, empty when they differ. */
  addText: string;
  onAdd: (text: string) => void;
  example: ChannelPriceRow | null;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const id = useId();
  const channel = channelNameOf(row.channel);
  const look = channelOf(row.channel);
  const good = adds.filter((a): a is number => a !== null);
  const [low, high] = [Math.min(...good), Math.max(...good)];
  const same = good.length === adds.length && low === high;
  const own = feeOf(feeText, row.measured?.bps);
  const enough = fee === null ? null : markupToKeep(fee);
  const covers = enough !== null && same && low === enough;
  return (
    <section
      className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-5"
      aria-labelledby={`${id}-title`}
      data-testid={`channel-card-${row.channel}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`${id}-title`} className="flex items-center gap-2 font-display text-lg font-bold">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ background: look.color }}
            aria-hidden="true"
          />
          <bdi>{channel}</bdi>
        </h2>
        <span className="text-[13px] text-muted">{t("card.listings", { n: row.listings })}</span>
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${id}-fee`} className="text-sm font-semibold">
            {t("card.keeps", { channel })}
          </label>
          <Percent
            id={`${id}-fee`}
            text={feeText}
            onText={onFee}
            wrong={own === undefined}
            placeholder={row.measured ? bpsToPercent(row.measured.bps) : ""}
            testId={`fee-${row.channel}`}
            describedBy={`${id}-fee-why`}
          />
        </div>
        <p id={`${id}-fee-why`} className="mt-1 text-[13px] leading-relaxed text-muted">
          {own === null ? (
            row.measured ? (
              t("card.measured", { n: row.measured.bookings, date: since })
            ) : (
              t("card.noFee", { channel })
            )
          ) : row.measured ? (
            <>
              {t("card.yoursMeasured", {
                date: since,
                percent: percentBps(row.measured.bps, locale),
              })}{" "}
              <button
                type="button"
                onClick={() => onFee("")}
                className="font-semibold text-accent hover:underline"
                data-testid={`use-measured-${row.channel}`}
              >
                {t("card.useMeasured")}
              </button>
            </>
          ) : (
            t("card.yours")
          )}
        </p>
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${id}-add`} className="text-sm font-semibold">
            {row.listings > 1 ? t("card.addAll") : t("card.add")}
          </label>
          <Percent
            id={`${id}-add`}
            text={addText}
            onText={onAdd}
            wrong={addText !== "" && markupOf(addText) === null}
            placeholder={same ? "0" : "…"}
            testId={`add-all-${row.channel}`}
            describedBy={`${id}-add-why`}
          />
        </div>
        <p id={`${id}-add-why`} className="mt-1 text-[13px] leading-relaxed text-muted">
          {!same && good.length > 0
            ? t("card.differs", {
                from: percentBps(low, locale),
                to: percentBps(high, locale),
              })
            : covers
              ? t("card.covered")
              : enough !== null && fee !== null
                ? t("card.why", {
                    fee: percentBps(fee, locale),
                    markup: percentBps(enough, locale),
                  })
                : t("card.needFee", { channel })}
        </p>
        {enough !== null && !covers ? (
          <Button
            variant="secondary"
            size="sm"
            className="mt-2.5"
            onClick={() => onAdd(bpsToPercent(enough))}
            data-testid={`keep-price-${row.channel}`}
          >
            {t("card.keepPrice", { percent: percentBps(enough, locale) })}
          </Button>
        ) : null}
      </div>

      {example?.priceMinor ? (
        <Example
          listing={example}
          priceMinor={example.priceMinor}
          channel={channel}
          add={same ? low : (good[0] ?? 0)}
          fee={fee}
          color={look.color}
        />
      ) : null}
    </section>
  );
}

/** One typical night: who gets which part of what the guest pays. */
function Example({
  listing,
  priceMinor,
  channel,
  add,
  fee,
  color,
}: {
  listing: ChannelPriceRow;
  priceMinor: number;
  channel: string;
  add: number;
  fee: number | null;
  color: string;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const say = (m: Money) => money(m.minor, m.currency, locale);
  const price = Money.of(priceMinor, listing.currency);
  const split = channelSplit(price, add, fee ?? 0);
  const share = (split.hostKeeps.minor * 100) / Math.max(1, split.guestPays.minor);
  return (
    <div className="mt-auto rounded-xl bg-surface-secondary p-3.5 text-sm" data-testid="example">
      <p className="text-[13px] text-muted">
        {t.rich("card.example", {
          price: say(price),
          listing: () => <bdi className="font-semibold text-foreground">{listing.title}</bdi>,
        })}
      </p>
      <dl className="mt-2 flex flex-col gap-1">
        <Row label={t("card.guestPays")} value={say(split.guestPays)} testId="guest-pays" />
        {fee === null ? null : (
          <>
            <Row
              label={t("card.keeps", { channel })}
              value={say(split.channelKeeps)}
              dot={color}
              testId="channel-keeps"
            />
            <Row
              label={t("card.youKeep")}
              value={say(split.hostKeeps)}
              dot="var(--accent)"
              strong
              testId="you-keep"
            />
          </>
        )}
      </dl>
      {fee === null ? null : (
        <>
          <div className="mt-2.5 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
            <span className="rounded-s-full bg-accent" style={{ width: `${String(share)}%` }} />
            <span className="flex-1 rounded-e-full" style={{ background: color }} />
          </div>
          <Difference keeps={split.hostKeeps} price={price} className="mt-2 text-[13px]" />
        </>
      )}
    </div>
  );
}

function Row({
  label,
  value,
  dot,
  strong,
  testId,
}: {
  label: string;
  value: string;
  dot?: string;
  strong?: boolean;
  testId: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3", strong && "font-semibold")}>
      <dt className="flex items-center gap-2">
        {dot ? (
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: dot }}
            aria-hidden="true"
          />
        ) : null}
        {label}
      </dt>
      <dd className="tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/** Within a cent is the same price: a fee of whole cents cannot always be met exactly. */
function Difference({
  keeps,
  price,
  className,
}: {
  keeps: Money;
  price: Money;
  className?: string;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const off = keeps.minor - price.minor;
  const amount = money(Math.abs(off), price.currency, locale);
  // half a percent is what rounding to a hundredth of a percent can leave
  const near = Math.abs(off) * 200 <= price.minor;
  return (
    <p
      className={cn(near ? "text-success" : off < 0 ? "text-warning" : "text-muted", className)}
      data-testid="difference"
    >
      {near ? t("card.exact") : off < 0 ? t("card.less", { amount }) : t("card.more", { amount })}
    </p>
  );
}

function Listings({
  view,
  textOf,
  feeNow,
  onText,
  onRetry,
  busy,
}: {
  view: ChannelPricesView;
  textOf: (l: ChannelPriceRow, channel: OtaChannel) => string;
  feeNow: (channel: OtaChannel) => number | null;
  onText: (l: ChannelPriceRow, channel: OtaChannel, text: string) => void;
  onRetry: (propertyId: string, channel: OtaChannel) => void;
  busy: boolean;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const columns = { "--channels": view.channels.length } as CSSProperties;
  const grid =
    "lg:grid lg:grid-cols-[minmax(0,1.1fr)_repeat(var(--channels),minmax(0,1fr))] lg:gap-x-5";
  return (
    <div style={columns}>
      <div
        className={cn("hidden border-b border-border pb-2 text-xs font-semibold text-muted", grid)}
        aria-hidden="true"
      >
        <span>{t("list.listing")}</span>
        {view.channels.map((c) => (
          <span key={c.channel} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ background: channelOf(c.channel).color }}
            />
            <bdi>{channelNameOf(c.channel)}</bdi>
          </span>
        ))}
      </div>
      <ul className="divide-y divide-border">
        {view.listings.map((l) => (
          <li
            key={l.id}
            className={cn("flex flex-col gap-3 py-4 first:pt-3 last:pb-0", grid)}
            data-testid="price-row"
          >
            <div className="min-w-0">
              <Link href={`/properties/${l.id}`} className="text-sm font-semibold hover:underline">
                <bdi>{l.title}</bdi>
              </Link>
              <p className="text-[13px] text-muted">
                {l.priceMinor === null
                  ? t("list.noPrice")
                  : t("list.price", { price: money(l.priceMinor, l.currency, locale) })}
              </p>
            </div>
            {view.channels.map(({ channel }) => {
              const cell = l.on[channel];
              return (
                <ListingCell
                  key={channel}
                  listing={l}
                  channel={channel}
                  cell={cell ?? null}
                  text={cell ? textOf(l, channel) : ""}
                  fee={feeNow(channel)}
                  onText={(text) => onText(l, channel, text)}
                  onRetry={() => onRetry(l.id, channel)}
                  busy={busy}
                />
              );
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ListingCell({
  listing,
  channel,
  cell,
  text,
  fee,
  onText,
  onRetry,
  busy,
}: {
  listing: ChannelPriceRow;
  channel: OtaChannel;
  cell: ChannelPriceCell | null;
  text: string;
  fee: number | null;
  onText: (text: string) => void;
  onRetry: () => void;
  busy: boolean;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const id = useId();
  const name = channelNameOf(channel);
  if (!cell)
    return (
      <div className="hidden text-[13px] text-muted lg:block lg:pt-2.5">
        <bdi className="sr-only">{name}</bdi> {t("list.notConnected")}
      </div>
    );
  const bps = markupOf(text);
  const changed = bps !== null && bps !== cell.wantedBps;
  const split =
    bps !== null && listing.priceMinor !== null
      ? channelSplit(Money.of(listing.priceMinor, listing.currency), bps, fee ?? 0)
      : null;
  return (
    <div className="min-w-0" data-testid={`cell-${channel}`}>
      <div className="flex items-center justify-between gap-3 lg:justify-start">
        <label htmlFor={id} className="text-[13px] font-semibold text-muted lg:sr-only">
          <bdi>{name}</bdi>
          <span className="sr-only">, {t("list.addFor", { listing: listing.title })}</span>
        </label>
        <Percent
          id={id}
          text={text}
          onText={onText}
          wrong={bps === null}
          placeholder="0"
          testId={`add-${channel}`}
          className={cn("h-9 w-[74px]", changed && "border-accent ring-1 ring-accent")}
          describedBy={`${id}-state`}
        />
      </div>
      <div id={`${id}-state`} className="mt-1.5 text-[13px] leading-snug text-muted">
        {split ? (
          <p className="tabular-nums" data-testid="cell-money">
            {fee === null
              ? t("list.guest", { amount: money(split.guestPays.minor, listing.currency, locale) })
              : t("list.guestYou", {
                  guest: money(split.guestPays.minor, listing.currency, locale),
                  you: money(split.hostKeeps.minor, listing.currency, locale),
                })}
          </p>
        ) : null}
        {changed ? (
          <p className="font-semibold text-accent">
            {t("state.changed", { percent: percentBps(cell.wantedBps, locale) })}
          </p>
        ) : (
          <Standing cell={cell} name={name} onRetry={onRetry} busy={busy} />
        )}
      </div>
    </div>
  );
}

/** What the channel has now, in the words of the host. */
function Standing({
  cell,
  name,
  onRetry,
  busy,
}: {
  cell: ChannelPriceCell;
  name: string;
  onRetry: () => void;
  busy: boolean;
}) {
  const t = useTranslations("channelPrices");
  const locale = useLocale();
  const { standing, problem } = cell;
  if (standing === "none") return null;
  const tone =
    standing === "on"
      ? "bg-success"
      : standing === "sending"
        ? "bg-accent motion-safe:animate-pulse"
        : standing === "refused"
          ? "bg-danger"
          : "bg-warning";
  return (
    <div className="mt-0.5 flex gap-1.5" data-testid="standing" data-standing={standing}>
      <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", tone)} aria-hidden="true" />
      <span className="min-w-0">
        {standing === "on" ? (
          cell.sentAt ? (
            t("state.on", { channel: name, date: dayMonth(cell.sentAt.slice(0, 10), locale) })
          ) : (
            t("state.onPlain", { channel: name })
          )
        ) : standing === "sending" ? (
          problem?.kind === "unreachable" ? (
            t("state.unreachable", { channel: name })
          ) : problem?.kind === "not_mapped" ? (
            t("state.notMapped", { channel: name })
          ) : (
            t("state.sending", { channel: name })
          )
        ) : standing === "refused" ? (
          <>
            <span className="text-danger">{t("state.refused", { channel: name })}</span>{" "}
            {problem ? <bdi>{problem.message}</bdi> : null}{" "}
            <button
              type="button"
              disabled={busy}
              onClick={onRetry}
              className="font-semibold text-accent hover:underline disabled:opacity-60"
              data-testid="retry-price"
            >
              {t("state.retry")}
            </button>
          </>
        ) : standing === "waits" ? (
          <>
            {t("state.waits", { channel: name })}{" "}
            <Link
              href={`/channels/${cell.connectionId}`}
              className="font-semibold text-accent hover:underline"
            >
              {t("state.open")}
            </Link>
          </>
        ) : (
          t("state.unconfirmed")
        )}
      </span>
    </div>
  );
}
