"use client";

import { useId, useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  byCharacter,
  LocalDate,
  Money,
  MAX_EXTRA_NIGHTS,
  MAX_HOUR_BPS,
  MAX_NIGHT_DISCOUNT_BPS,
  MAX_OPENS_DAYS,
  OFFER_MODES,
  offersLookBack,
  offersPreview,
  stayOfferProblems,
  type HourPrice,
  type OfferLookBackPart,
  type OfferMode,
  type StayOffer,
  type StayOfferKind,
  type StayOfferSettings,
  type TimeOfferRule,
} from "@pms/core";
import { ReadOnly, useMay } from "@/components/doors";
import Link from "@/components/link";
import { whyShort, type SayExtras } from "@/components/stay-extras-text";
import { Alert, announce, Button, Card, Chip, cn, Select } from "@/components/ui";
import { bpsToPercent, decimalToMinor, minorToDecimal, percentToBps } from "@/lib/amounts";
import { channelLabel, dayMonth, duration, money, stay as stayDates } from "@/lib/format";
import type { ExtrasPage, PreviewStay } from "@/server/stay-extras";
import { saveListingOffersAction, saveOffersAction } from "./extras.actions";

type View = Pick<ExtrasPage, "listings" | "listing" | "settings" | "preview" | "back">;
type Note = { tone: "success" | "error"; text: string };

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const halfHours = (from: number, to: number) =>
  Array.from({ length: (to - from) / 30 + 1 }, (_, i) => clock(from + i * 30));
const EARLY_LIMITS = halfHours(6 * 60, 15 * 60);
const LATE_LIMITS = halfHours(11 * 60 + 30, 21 * 60);
const CLEAN = [30, 60, 90, 120, 150, 180, 210, 240, 300, 360];
/** What the field starts from when a host prefers a sum: a round one, in any currency. */
const FIRST_SUM = "10";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The three offers (spec 10 §10.5a). The rules run in the browser, the same functions the
 * guest page uses, so a host sees what a number does to the next real stays before saving it.
 */
export function OffersForm({ view, backDays }: { view: View; backDays: number }) {
  const t = useTranslations("stayExtras");
  const locale = useLocale();
  const router = useRouter();
  const { listing, listings } = view;
  const [base, setBase] = useState(view.settings);
  const [settings, setSettings] = useState(view.settings);
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set<string>());
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<Note | null>(null);
  const [busy, act] = useTransition();
  const edits = useMay()("rate_plan:update");
  if (!same(base, view.settings)) {
    // saved, or changed by a colleague: the form shows what is stored
    setBase(view.settings);
    setSettings(view.settings);
  }

  const covered = listing ? [listing] : listings.filter((l) => !l.own);
  const currency = covered[0]?.currency ?? "EUR";
  const oneHouse = covered.every(
    (l) => l.checkInTime === covered[0]?.checkInTime && l.checkOutTime === covered[0]?.checkOutTime,
  );
  const problems = new Set(stayOfferProblems(settings, oneHouse ? covered[0] : undefined));
  const dirty = !same(settings, view.settings);
  const past = useMemo(() => offersLookBack(view.back, settings), [view.back, settings]);
  const change = (patch: Partial<StayOfferSettings>) => {
    setNote(null);
    setSettings((s) => ({ ...s, ...patch }));
  };
  const valid = (field: string) => (ok: boolean) =>
    setBad((was) => {
      if (ok !== was.has(field)) return was;
      const next = new Set(was);
      if (ok) next.delete(field);
      else next.add(field);
      return next;
    });
  const store = (next: StayOfferSettings | null) =>
    act(async () => {
      const r = await (
        listing
          ? saveListingOffersAction({ propertyId: listing.id, settings: next })
          : saveOffersAction({ settings: next ?? settings })
      ).catch(() => null);
      const text = r?.ok ? t(next === null ? "form.follows" : "form.saved") : t("form.failed");
      setNote({ tone: r?.ok ? "success" : "error", text });
      announce(text);
    });
  const discard = () => {
    setSettings(view.settings);
    setBad(new Set<string>());
    // the fields hold what was typed: a new round makes them read the settings again
    setRound((n) => n + 1);
  };
  /** What the last months say about it. Who would have said yes nobody knows, so that is an "if". */
  const could = (part: OfferLookBackPart, of: "hour" | "night"): ReactNode => {
    if (past.stays === 0) return t("form.noPast");
    const exponent = 10 ** Money.exponent(past.currency ?? currency);
    const tenth = Math.round(part.minor / 10 / exponent) * exponent;
    return (
      <>
        {t.rich("form.could", {
          n: part.stays,
          total: past.stays,
          days: backDays,
          b: (chunks) => <strong className="font-semibold text-foreground">{chunks}</strong>,
        })}
        {past.currency && tenth > 0 ? (
          <> {t(`form.tenth.${of}`, { amount: money(tenth, past.currency, locale) })}</>
        ) : null}
      </>
    );
  };

  return (
    <section aria-label={t("form.title")} className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        {listings.length > 1 ? (
          <Select
            label={t("form.for")}
            value={listing?.id ?? ""}
            onChange={(id) =>
              router.push(id ? `/reservations/extras?listing=${id}` : "/reservations/extras", {
                scroll: false,
              })
            }
            className="w-full sm:w-72"
            testId="offers-listing"
          >
            <option value="">{t("form.all")}</option>
            {listings.map((l) => (
              <option key={l.id} value={l.id}>
                {l.own ? t("form.ownMark", { listing: l.title }) : l.title}
              </option>
            ))}
          </Select>
        ) : null}
        <ReadOnly unless="rate_plan:update" quiet>
          <Select
            label={t("form.clean")}
            value={String(settings.cleanMinutes)}
            onChange={(v) => change({ cleanMinutes: Number(v) })}
            className="w-full sm:w-44"
            testId="clean-minutes"
          >
            {[...new Set([...CLEAN, settings.cleanMinutes])]
              .sort((a, b) => a - b)
              .map((m) => (
                <option key={m} value={String(m)}>
                  {duration(m, locale)}
                </option>
              ))}
          </Select>
        </ReadOnly>
        {listing ? (
          <p className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted sm:pb-2">
            {listing.own ? t("form.isOwn") : t("form.isShared")}
            {edits && listing.own ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => store(null)}
                data-testid="offers-follow"
              >
                {t("form.follow")}
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>
      {note ? <Alert tone={note.tone}>{note.text}</Alert> : null}

      <ReadOnly unless="rate_plan:update">
        {" "}
        <div key={round} className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-3">
          <OfferCard
            kind="early_check_in"
            mode={settings.early.mode}
            onMode={(mode) => change({ early: { ...settings.early, mode } })}
            could={could(past.early, "hour")}
          >
            <TimeRule
              which="early"
              rule={settings.early}
              currency={currency}
              error={problems.has("early_limit") ? t("form.earlyLimit") : undefined}
              onRule={(early) => change({ early })}
              valid={valid}
            />
          </OfferCard>
          <OfferCard
            kind="late_check_out"
            mode={settings.late.mode}
            onMode={(mode) => change({ late: { ...settings.late, mode } })}
            could={could(past.late, "hour")}
          >
            <TimeRule
              which="late"
              rule={settings.late}
              currency={currency}
              error={problems.has("late_limit") ? t("form.lateLimit") : undefined}
              onRule={(late) => change({ late })}
              valid={valid}
            />
          </OfferCard>
          <OfferCard
            kind="extra_night"
            mode={settings.night.mode}
            onMode={(mode) => change({ night: { ...settings.night, mode } })}
            could={could(past.night, "night")}
          >
            <Row label={t("form.discount")}>
              {(id) => (
                <>
                  <Typed
                    id={id}
                    start={bpsToPercent(settings.night.discountBps)}
                    read={(s) => within(percentToBps(s), 0, MAX_NIGHT_DISCOUNT_BPS)}
                    onValue={(discountBps) => change({ night: { ...settings.night, discountBps } })}
                    onValid={valid("discount")}
                    testId="night-discount"
                  />
                  <span className="text-sm">%</span>
                </>
              )}
            </Row>
            <Row label={t("form.atMost")}>
              {(id) => (
                <>
                  <Typed
                    id={id}
                    start={String(settings.night.maxNights)}
                    read={(s) => whole(s, 1, MAX_EXTRA_NIGHTS)}
                    onValue={(maxNights) => change({ night: { ...settings.night, maxNights } })}
                    onValid={valid("maxNights")}
                    testId="night-max"
                  />
                  <span className="text-sm">
                    {t("form.nights", { n: settings.night.maxNights })}
                  </span>
                </>
              )}
            </Row>
            <Opens
              which="night"
              days={settings.night.opensDays}
              onDays={(opensDays) => change({ night: { ...settings.night, opensDays } })}
              onValid={valid("night-opens")}
            />
            <p className="text-xs leading-relaxed text-muted">{t("form.nightNote")}</p>
          </OfferCard>
        </div>
      </ReadOnly>

      <Card title={t("preview.title")} description={t("preview.sub")}>
        <Preview rows={view.preview} settings={settings} />
      </Card>

      {dirty || bad.size > 0 ? (
        <div
          className="sticky bottom-20 z-10 flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface p-3 ps-5 shadow-float lg:bottom-4"
          data-testid="offers-save-bar"
        >
          <p className="min-w-0 flex-1 text-sm font-semibold">
            {bad.size > 0 || problems.size > 0
              ? t("form.fix")
              : listing && !listing.own
                ? t("form.unsavedOwn", { listing: listing.title })
                : t("form.unsaved")}
          </p>
          <Button variant="secondary" size="sm" disabled={busy} onClick={discard}>
            {t("form.discard")}
          </Button>
          <Button
            size="sm"
            disabled={busy || bad.size > 0 || problems.size > 0}
            aria-busy={busy || undefined}
            onClick={() => store(settings)}
            data-testid="save-offers"
          >
            {busy ? t("form.saving") : t("form.save")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

const whole = (text: string, min: number, max: number): number | null =>
  /^\d{1,4}$/.test(text.trim()) ? within(Number(text), min, max) : null;
const within = (n: number | null | undefined, min: number, max: number): number | null =>
  n === null || n === undefined || n < min || n > max ? null : n;

function OfferCard({
  kind,
  mode,
  onMode,
  could,
  children,
}: {
  kind: StayOfferKind;
  mode: OfferMode;
  onMode: (m: OfferMode) => void;
  could: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("stayExtras");
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-card border bg-surface p-5",
        mode === "off" ? "border-border" : "border-accent",
      )}
      data-testid={`offer-card-${kind}`}
      data-mode={mode}
    >
      <h2 className="font-display text-lg font-bold">{t(`kind.${kind}`)}</h2>
      <div>
        <div
          role="radiogroup"
          aria-label={t(`kind.${kind}`)}
          className="grid grid-cols-3 gap-1 rounded-control bg-default p-1"
        >
          {OFFER_MODES.map((m) => (
            <label
              key={m}
              className="flex min-h-9 cursor-pointer items-center justify-center rounded-[calc(var(--radius-control)-3px)] px-1.5 text-center text-[13px] leading-tight font-semibold text-muted has-checked:bg-surface has-checked:text-foreground has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent pointer-coarse:min-h-11"
              data-testid={`mode-${kind}-${m}`}
            >
              <input
                type="radio"
                name={`mode-${kind}`}
                value={m}
                checked={mode === m}
                onChange={() => onMode(m)}
                className="absolute size-px opacity-0"
              />
              {t(`form.mode.${m}`)}
            </label>
          ))}
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">
          {t(`form.modeText.${m0(kind, mode)}`)}
        </p>
      </div>
      {mode === "off" ? null : <div className="flex flex-col gap-3">{children}</div>}
      <p className="mt-auto border-t border-border pt-3 text-[13px] leading-relaxed text-muted">
        {could}
      </p>
    </section>
  );
}
/** Nights on a channel's booking are never confirmed by themselves, so that text differs. */
const m0 = (kind: StayOfferKind, mode: OfferMode) =>
  mode === "instant" && kind === "extra_night" ? ("instantNight" as const) : mode;

function Row({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <span className="flex items-center gap-1.5">{children(id)}</span>
    </div>
  );
}

/** A number as the host types it; the rules only see it once it reads as one. */
function Typed({
  id,
  start,
  read,
  onValue,
  onValid,
  testId,
}: {
  id: string;
  start: string;
  read: (text: string) => number | null;
  onValue: (n: number) => void;
  onValid: (ok: boolean) => void;
  testId: string;
}) {
  const [text, setText] = useState(start);
  const wrong = read(text) === null;
  return (
    <input
      id={id}
      inputMode="decimal"
      value={text}
      aria-invalid={wrong || undefined}
      onChange={(e) => {
        setText(e.target.value);
        const n = read(e.target.value);
        onValid(n !== null);
        if (n !== null) onValue(n);
      }}
      data-testid={testId}
      className="h-9 w-16 rounded-control border border-border-control bg-surface px-2.5 text-end text-sm font-semibold tabular-nums aria-invalid:border-danger pointer-coarse:h-11"
    />
  );
}

function Opens({
  which,
  days,
  onDays,
  onValid,
}: {
  which: "early" | "late" | "night";
  days: number;
  onDays: (n: number) => void;
  onValid: (ok: boolean) => void;
}) {
  const t = useTranslations("stayExtras");
  return (
    <Row label={t(`form.opens.${which}`)}>
      {(id) => (
        <>
          <Typed
            id={id}
            start={String(days)}
            read={(s) => whole(s, 0, MAX_OPENS_DAYS)}
            onValue={onDays}
            onValid={onValid}
            testId={`${which}-opens`}
          />
          <span className="text-sm">{t("form.daysBefore", { n: days })}</span>
        </>
      )}
    </Row>
  );
}

function TimeRule({
  which,
  rule,
  currency,
  error,
  onRule,
  valid,
}: {
  which: "early" | "late";
  rule: TimeOfferRule;
  currency: string;
  error: string | undefined;
  onRule: (r: TimeOfferRule) => void;
  valid: (field: string) => (ok: boolean) => void;
}) {
  const t = useTranslations("stayExtras");
  const { price } = rule;
  const limits = which === "early" ? EARLY_LIMITS : LATE_LIMITS;
  const set = (p: HourPrice) => onRule({ ...rule, price: p });
  return (
    <>
      <Row label={t(`form.limit.${which}`)}>
        {(id) => (
          <Select
            id={id}
            aria-label={t(`form.limit.${which}`)}
            value={rule.limit}
            onChange={(limit) => onRule({ ...rule, limit })}
            size="sm"
            testId={`${which}-limit`}
          >
            {[...new Set([...limits, rule.limit])].sort(byCharacter).map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </Select>
        )}
      </Row>
      {error ? (
        <p role="alert" className="-mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
      <Row label={t("form.hour")}>
        {(id) => (
          <>
            <Typed
              key={price.kind}
              id={id}
              start={
                price.kind === "share"
                  ? bpsToPercent(price.bps)
                  : minorToDecimal(price.minor, price.currency)
              }
              read={(s) =>
                price.kind === "share"
                  ? within(percentToBps(s), 0, MAX_HOUR_BPS)
                  : within(decimalToMinor(s, price.currency), 0, Number.MAX_SAFE_INTEGER)
              }
              onValue={(n) =>
                set(price.kind === "share" ? { ...price, bps: n } : { ...price, minor: n })
              }
              onValid={valid(`${which}-price`)}
              testId={`${which}-price`}
            />
            <Select
              aria-label={t("form.unit")}
              value={price.kind}
              onChange={(kind) => {
                valid(`${which}-price`)(true);
                set(
                  kind === "share"
                    ? { kind, bps: 1_000 }
                    : {
                        kind: "amount",
                        minor: decimalToMinor(FIRST_SUM, currency) ?? 0,
                        currency,
                      },
                );
              }}
              size="sm"
              testId={`${which}-unit`}
            >
              <option value="share">{t("form.share")}</option>
              <option value="amount">{price.kind === "amount" ? price.currency : currency}</option>
            </Select>
          </>
        )}
      </Row>
      <Opens
        which={which}
        days={rule.opensDays}
        onDays={(opensDays) => onRule({ ...rule, opensDays })}
        onValid={valid(`${which}-opens`)}
      />
    </>
  );
}

// ---- the next real stays -------------------------------------------------------------------

const RULE = { early_check_in: "early", late_check_out: "late", extra_night: "night" } as const;

function Preview({ rows, settings }: { rows: PreviewStay[]; settings: StayOfferSettings }) {
  const t = useTranslations("stayExtras");
  const locale = useLocale();
  if (rows.length === 0) return <p className="text-sm text-muted">{t("preview.none")}</p>;
  const kinds = ["early_check_in", "late_check_out", "extra_night"] as const;
  const off = (k: StayOfferKind) => settings[RULE[k]].mode === "off";
  return (
    <div data-testid="offers-preview">
      <div
        className="hidden gap-4 border-b border-border pb-2 text-xs font-semibold text-muted md:grid md:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))]"
        aria-hidden="true"
      >
        <span>{t("preview.stay")}</span>
        {kinds.map((k) => (
          <span key={k}>
            {t(`kind.${k}`)}
            {off(k) ? ` · ${t("form.mode.off")}` : ""}
          </span>
        ))}
      </div>
      <ul className="divide-y divide-border">
        {rows.map((r) => {
          const offers = offersPreview(r.stay, settings, r.moment);
          return (
            <li
              key={r.bookingId}
              className="grid gap-x-4 gap-y-2 py-3 text-sm md:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))]"
              data-testid="preview-row"
            >
              <div className="min-w-0">
                <Link
                  href={`/reservations/${r.bookingId}`}
                  className="font-semibold hover:underline"
                >
                  <bdi>{r.guest || t("preview.guest")}</bdi>
                </Link>{" "}
                <span className="text-muted">
                  · <bdi>{r.propertyTitle}</bdi>
                </span>
                <span className="block text-xs text-muted">
                  {stayDates(r.stay.arrivalDate, r.stay.departureDate, locale)} ·{" "}
                  <bdi>{channelLabel(r.stay.channel, t("preview.direct"))}</bdi>
                </span>
              </div>
              {offers.map((o) => (
                <div
                  key={o.kind}
                  className={cn("min-w-0", off(o.kind) && "opacity-60")}
                  data-testid={`preview-${o.kind}`}
                >
                  <span className="text-xs font-semibold text-muted md:sr-only">
                    {t(`kind.${o.kind}`)}
                    {off(o.kind) ? ` · ${t("form.mode.off")}` : ""}:{" "}
                  </span>
                  <Cell offer={o} row={r} settings={settings} />
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Cell({
  offer,
  row,
  settings,
}: {
  offer: StayOffer;
  row: PreviewStay;
  settings: StayOfferSettings;
}) {
  const t = useTranslations("stayExtras");
  const locale = useLocale();
  if (offer.state === "closed")
    return (
      <span className="text-[13px] leading-snug text-muted">
        {whyShort(offer.why, t as unknown as SayExtras)}
      </span>
    );
  const { stay, moment } = row;
  const price = (minor: number) =>
    minor === 0 ? t("guest.free") : money(minor, stay.currency, locale);
  // the day guests see it from, when that is still to come
  const opens = LocalDate.parse(
    offer.kind === "late_check_out" ? stay.departureDate : stay.arrivalDate,
  )
    .minusDays(settings[RULE[offer.kind]].opensDays)
    .toString();
  const later =
    opens > moment.today ? ` · ${t("preview.opens", { day: dayMonth(opens, locale) })}` : "";
  if (offer.kind === "extra_night") {
    const cheapest = offer.options.reduce((a, o) => (o.minor < a.minor ? o : a));
    const most = (side: "before" | "after") =>
      Math.max(0, ...offer.options.filter((o) => o.side === side).map((o) => o.nights));
    const [before, after] = [most("before"), most("after")];
    return (
      <span className="leading-snug">
        <span className="font-semibold tabular-nums">
          {before > 0 && after > 0
            ? t("preview.both", { before, after })
            : before > 0
              ? t("preview.before", { n: before })
              : t("preview.after", { n: after })}
        </span>
        <span className="block text-xs text-muted tabular-nums">
          {t("preview.from", { price: price(cheapest.minor) })}
          {later}
        </span>
      </span>
    );
  }
  const best = offer.options.at(-1)!;
  return (
    <span className="leading-snug">
      <span className="font-semibold tabular-nums">
        {t(offer.kind === "early_check_in" ? "preview.asEarly" : "preview.asLate", {
          time: best.time,
        })}
      </span>
      {offer.day === moment.today ? (
        <Chip size="sm" color="accent" className="ms-1.5">
          {t("preview.today")}
        </Chip>
      ) : null}
      <span className="block text-xs text-muted tabular-nums">
        {price(best.minor)}
        {later}
      </span>
    </span>
  );
}
