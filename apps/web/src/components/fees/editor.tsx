"use client";

import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  FEE_KINDS,
  FEE_UNITS_OF,
  MAX_FEES,
  type FeeKind,
  type FeeUnit,
  type oursFromListing,
  type OtaChannel,
} from "@pms/core";
import { airbnbFeesAction, saveChargesAction } from "@/app/(console)/calendar/fees/fees.actions";
import {
  Alert,
  Button,
  cn,
  Dialog,
  FieldError,
  Figure,
  Input,
  Segmented,
  Select,
} from "@/components/ui";
import { currencySign } from "@/lib/format";
import { AirbnbChip, AirbnbPart } from "./airbnb";
import { ChannelsPart } from "./channels";
import {
  changedMarkups,
  changedParts,
  draftOf,
  RANGES,
  readDraft,
  withFee,
  withoutFee,
  withRange,
  type Draft,
  type DraftFee,
  type Range,
  type Trouble,
} from "./draft";
import { WorkedExample } from "./example";
import { Row, ROW } from "./fields";
import { SpreadFees } from "./spread";
import type { ChargesChange, FeePlace, FeesOverview, OnAirbnb, SaveAnswer } from "./types";

/** What was typed and not saved, so closing the panel by mistake loses nothing. */
export interface Unsaved {
  draft: Draft;
  follow: boolean;
}

const EARLY_DAYS = [30, 60, 90, 120, 180];
const LATE_DAYS = [1, 2, 3, 5, 7, 14, 21, 28];

/** The usual choices plus a stored one that is none of them: opening the panel changes nothing. */
const withStored = (usual: number[], stored: number): number[] =>
  usual.includes(stored) ? usual : [...usual, stored].sort((a, b) => a - b);

/** Everything a stay at this place pays on top of its nights, and gets off them. */
export function ChargesEditor({
  place,
  places,
  today,
  can,
  start: resumed,
  onClose,
  onSaved,
}: {
  place: FeePlace;
  places: FeePlace[];
  today: string;
  can: FeesOverview["can"];
  start: Unsaved | null;
  onClose: (unsaved: Unsaved | null) => void;
  onSaved: (answer: Extract<SaveAnswer, { ok: true }>) => void;
}) {
  const t = useTranslations("feesPage");
  const tp = useTranslations("stayPrice");
  const tc = useTranslations("perPlace");
  const locale = useLocale();
  const { currency } = place;
  const sign = currencySign(currency, locale);
  const stored = useMemo(() => draftOf(place, currency, locale), [place, currency, locale]);
  const followed = place.airbnb?.follows != null;
  const [draft, setDraft] = useState<Draft>(resumed?.draft ?? stored);
  const [follow, setFollow] = useState(resumed?.follow ?? followed);
  const [listing, setListing] = useState<OnAirbnb | null>(null);
  /** Pressing save with something missing: from then on what is missing is said, too. */
  const [tried, setTried] = useState(false);
  const [failed, setFailed] = useState(false);
  const [spreading, setSpreading] = useState(false);
  /** The field that just appeared, by its element id. */
  const [arrived, setArrived] = useState<{ id: string } | null>(null);
  const [pending, start] = useTransition();

  const read = useMemo(() => readDraft(draft, currency), [draft, currency]);
  const parts = changedParts(place, read.charges);
  const markups = changedMarkups(place.adds, read.markupBps);
  const dirty = JSON.stringify(draft) !== JSON.stringify(stored) || follow !== followed;
  const change = (part: Partial<Draft>) => {
    setFailed(false);
    setDraft((d) => ({ ...d, ...part }));
  };
  const changeFee = (id: string, part: Partial<DraftFee>) =>
    change({ fees: draft.fees.map((f) => (f.id === id ? { ...f, ...part } : f)) });

  // Airbnb is asked once, when the panel opens
  const askAirbnb = place.airbnb?.active === true;
  useEffect(() => {
    if (!askAirbnb) return;
    let gone = false;
    airbnbFeesAction(place.propertyId)
      .catch((): OnAirbnb => ({ ok: false }))
      .then((r) => {
        if (!gone) setListing(r);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [askAirbnb, place.propertyId]);
  useEffect(() => {
    const field = arrived ? document.getElementById(arrived.id) : null;
    field?.focus();
    if (field instanceof HTMLInputElement) field.select();
  }, [arrived]);

  const mine = (): ChargesChange => ({
    propertyId: place.propertyId,
    ...parts,
    ...(follow !== followed ? { airbnb: follow } : {}),
    ...(markups.length > 0 ? { markupBps: read.markupBps } : {}),
  });
  const send = (changes: ChargesChange[]) =>
    start(async () => {
      const r = await saveChargesAction(changes).catch((): SaveAnswer => ({ ok: false }));
      if (r.ok) onSaved(r);
      else setFailed(true);
    });
  /** True when everything typed can be read; otherwise the first field that cannot gets the focus. */
  const complete = (): boolean => {
    const [first] = read.troubles;
    if (first === undefined) return true;
    setTried(true);
    const [key, why] = first;
    const part = why === "name" || why === "nights" ? why : "fee";
    const id = key.startsWith("fee:") ? `${part}-${key.slice(4)}` : `charge-${key}`;
    document.getElementById(id)?.focus();
    return false;
  };

  /** What to say under a field: a figure that cannot be read at once, one that is missing on save. */
  const trouble = (key: string, typed: string): string | null => {
    const why: Trouble | undefined = read.troubles.get(key);
    return why && (tried || typed.trim() !== "") ? t(`problem.${why}`) : null;
  };
  const feeTrouble = (f: DraftFee): FeeTrouble | null => {
    const key = `fee:${f.id}`;
    const nights = read.troubles.get(key) === "nights";
    const empty = (f.range !== "to" && !f.min.trim()) || (f.range !== "from" && !f.max.trim());
    const text = trouble(key, nights && empty ? "" : f.amount);
    return text === null ? null : { text, nights };
  };
  /** Send something again, with what is typed here: closing the panel must not lose it. */
  const again = (part: Partial<ChargesChange>) => {
    if (complete()) send([{ ...mine(), ...part }]);
  };
  const others = places.filter((p) => p.propertyId !== place.propertyId && p.currency === currency);
  const add = (kind: FeeKind) => {
    const next = withFee(draft.fees, kind);
    change({ fees: next.fees });
    setArrived({ id: `fee-${next.id}` });
  };
  const cleaning = draft.fees.filter((f) => f.kind === "cleaning").length;

  return (
    <>
      <Dialog
        open={!spreading}
        onClose={() => {
          if (!spreading) onClose(dirty ? { draft, follow } : null);
        }}
        title={<bdi>{place.name}</bdi>}
        description={t("editorLead")}
        placement="side"
        className="w-[min(62rem,100vw)]"
        testId="charges-editor"
        footer={
          can.change ? (
            <>
              {others.length > 0 ? (
                <Button
                  variant="secondary"
                  className="me-auto"
                  disabled={pending}
                  onClick={() => {
                    if (complete()) setSpreading(true);
                  }}
                  data-testid="spread-open"
                >
                  {tc("spread.open")}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="max-sm:hidden"
                onClick={() => onClose(null)}
                disabled={pending}
              >
                {tc("cancel")}
              </Button>
              <Button
                disabled={pending || !dirty}
                onClick={() => {
                  if (complete()) send([mine()]);
                }}
                data-testid="save-charges"
              >
                {pending ? tc("saving") : tc("save")}
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
          <fieldset disabled={!can.change} className="min-w-0 space-y-7">
            {failed ? <Alert tone="error">{tc("failed")}</Alert> : null}
            <Part title={t("fees")} hint={t("feesHint")}>
              {draft.fees.length === 0 ? (
                <p className="mb-3 text-sm text-muted">{t("noFees")}</p>
              ) : (
                <ul className="mb-3">
                  {draft.fees.map((f) => (
                    <FeeRow
                      key={f.id}
                      fee={f}
                      sign={sign}
                      maxGuests={place.maxGuests}
                      error={feeTrouble(f)}
                      onChange={(part) => changeFee(f.id, part)}
                      onRange={(range) => {
                        changeFee(f.id, withRange(f, range));
                        setArrived({ id: `${range === "every" ? "some" : "nights"}-${f.id}` });
                      }}
                      onRemove={() => change({ fees: withoutFee(draft.fees, f.id) })}
                      editable={can.change}
                    />
                  ))}
                </ul>
              )}
              {can.change && draft.fees.length < MAX_FEES ? (
                <div className="flex flex-wrap gap-2">
                  {FEE_KINDS.filter(
                    (k) =>
                      k === "other" ||
                      (k === "cleaning" ? cleaning < 2 : !draft.fees.some((f) => f.kind === k)),
                  ).map((k) => (
                    <Button
                      key={k}
                      size="sm"
                      variant="outline"
                      onClick={() => add(k)}
                      data-testid={`add-${k}`}
                    >
                      + {t(k === "cleaning" && cleaning > 0 ? "add.cleaning_more" : `add.${k}`)}
                    </Button>
                  ))}
                </div>
              ) : null}
            </Part>

            <Part title={t("discounts")} hint={t("discountsHint")}>
              {(
                [
                  ["weekly", null],
                  ["monthly", null],
                  ["early", { key: "earlyDays", usual: EARLY_DAYS }],
                  ["late", { key: "lateDays", usual: LATE_DAYS }],
                ] as const
              ).map(([key, days]) => {
                const error = trouble(key, draft[key]);
                return (
                  <Row key={key} label={t(key)} error={error} errorId={`${key}-error`}>
                    <Figure
                      id={`charge-${key}`}
                      label={t(key)}
                      value={draft[key]}
                      onChange={(v) => change({ [key]: v })}
                      after="%"
                      placeholder="0"
                      bad={error !== null}
                      describedBy={error ? `${key}-error` : undefined}
                      className="w-24"
                      testId={`discount-${key}`}
                    />
                    {days ? (
                      <Select
                        aria-label={t(`${key}When`)}
                        value={String(draft[days.key])}
                        onChange={(v) => change({ [days.key]: Number(v) })}
                        options={withStored(
                          [...days.usual],
                          place.discounts[
                            days.key === "earlyDays" ? "earlyBirdDays" : "lastMinuteDays"
                          ],
                        ).map((n) => ({
                          value: String(n),
                          label: t(`${key}Days`, { days: n }),
                        }))}
                        className="min-w-0 flex-1"
                      />
                    ) : null}
                  </Row>
                );
              })}
            </Part>

            <Part title={t("taxes")} hint={can.taxes ? t("taxesHint") : t("taxesLocked")}>
              <fieldset disabled={!can.taxes} className="min-w-0">
                <Row label={tp("vat")} error={trouble("vat", draft.vat)} errorId="vat-error">
                  <Figure
                    id="charge-vat"
                    label={tp("vat")}
                    value={draft.vat}
                    onChange={(v) => change({ vat: v })}
                    after="%"
                    placeholder="0"
                    bad={trouble("vat", draft.vat) !== null}
                    className="w-24"
                    testId="tax-vat"
                  />
                  <Segmented
                    label={t("vatWhere")}
                    value={draft.vatIncluded ? "in" : "on"}
                    onChange={(v) => change({ vatIncluded: v === "in" })}
                    options={[
                      { value: "in", label: t("vatIn") },
                      { value: "on", label: t("vatOn") },
                    ]}
                    size="sm"
                  />
                </Row>
                <Row
                  label={tp("cityTax")}
                  hint={t("cityTaxHint")}
                  error={
                    trouble("cityTax", draft.cityTax) ?? trouble("cityNights", draft.cityNights)
                  }
                  errorId="city-error"
                >
                  <Figure
                    id="charge-cityTax"
                    label={tp("cityTax")}
                    value={draft.cityTax}
                    onChange={(v) => change({ cityTax: v })}
                    before={sign}
                    placeholder="0"
                    bad={trouble("cityTax", draft.cityTax) !== null}
                    className="w-28"
                    testId="tax-city"
                  />
                  <span className="text-muted">{t("cityFor")}</span>
                  <Figure
                    id="charge-cityNights"
                    label={t("cityNights")}
                    value={draft.cityNights}
                    onChange={(v) => change({ cityNights: v })}
                    after={t("nightsUnit")}
                    placeholder={t("all")}
                    bad={trouble("cityNights", draft.cityNights) !== null}
                    className="w-36"
                    testId="tax-city-nights"
                  />
                </Row>
              </fieldset>
            </Part>

            <Part title={t("adds.title")} hint={t("adds.hint")}>
              <ChannelsPart
                place={place}
                typed={draft.markup}
                markupBps={read.markupBps}
                changed={markups}
                trouble={(ch: OtaChannel) => trouble(`markup-${ch}`, draft.markup[ch])}
                onChange={(ch, text) => change({ markup: { ...draft.markup, [ch]: text } })}
                onTell={(ch) => again({ tell: [ch] })}
                onArrive={(id) => setArrived({ id })}
                can={can.change}
              />
            </Part>

            {place.airbnb ? (
              <Part title={t("airbnb.title")} aside={<AirbnbChip at={place.airbnb} />}>
                <AirbnbPart
                  place={place}
                  listing={listing}
                  charges={read.charges}
                  follow={follow}
                  onFollow={(on) => {
                    setFailed(false);
                    setFollow(on);
                  }}
                  onUse={(theirs: ReturnType<typeof oursFromListing>) => {
                    const next = draftOf({ ...read.charges, ...theirs }, currency, locale);
                    // taxes are ours either way: Airbnb keeps its own
                    change({
                      ...next,
                      vat: draft.vat,
                      vatIncluded: draft.vatIncluded,
                      cityTax: draft.cityTax,
                      cityNights: draft.cityNights,
                      markup: draft.markup,
                    });
                  }}
                  onRetry={() => again({ airbnb: true })}
                  can={can}
                />
              </Part>
            ) : null}
          </fieldset>
          <div className="lg:sticky lg:top-5">
            <WorkedExample place={place} charges={read.charges} today={today} />
          </div>
        </div>
      </Dialog>
      <SpreadFees
        open={spreading}
        onClose={() => setSpreading(false)}
        from={place.name}
        others={others}
        values={{ ...read.charges, airbnb: follow, markupBps: read.markupBps }}
        can={can}
        withThis={dirty}
        busy={pending}
        failed={failed}
        onSave={(changes) => send([...(dirty ? [mine()] : []), ...changes])}
      />
    </>
  );
}

function Part({
  title,
  hint,
  aside,
  children,
}: {
  title: string;
  hint?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-display text-base font-bold">{title}</h3>
        {aside}
      </div>
      {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** What is wrong with a fee, and whether it is about its nights rather than its amount or name. */
interface FeeTrouble {
  text: string;
  nights: boolean;
}

/** One fee as a sentence with its figures open: "€60 per stay, only stays of 3 nights or more". */
function FeeRow({
  fee: f,
  sign,
  maxGuests,
  error,
  onChange,
  onRange,
  onRemove,
  editable,
}: {
  fee: DraftFee;
  sign: string;
  maxGuests: number;
  error: FeeTrouble | null;
  onChange: (part: Partial<DraftFee>) => void;
  onRange: (range: Range) => void;
  onRemove: () => void;
  editable: boolean;
}) {
  const t = useTranslations("feesPage");
  const tp = useTranslations("stayPrice");
  const name = f.kind === "other" ? f.name.trim() || t("add.other") : tp(`fee.${f.kind}`);
  const units = FEE_UNITS_OF[f.kind];
  const unit = (u: FeeUnit): string =>
    t(f.kind === "pet" ? `per.pet_${u}` : f.kind === "extra_guest" ? `per.extra_${u}` : `per.${u}`);
  const guests = Math.max(maxGuests, f.included);
  const errorId = error ? `fee-${f.id}-error` : undefined;
  return (
    <li
      className={cn(
        ROW,
        "grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[9.5rem_minmax(0,1fr)_auto] sm:items-start",
      )}
      data-testid="fee"
      data-kind={f.kind}
      data-fee={f.id}
    >
      {f.kind === "other" ? (
        <Input
          id={`name-${f.id}`}
          aria-label={t("feeName")}
          placeholder={t("feeNameExample")}
          value={f.name}
          maxLength={60}
          onChange={(e) => onChange({ name: e.target.value })}
          data-testid="fee-name"
        />
      ) : (
        <span className="flex min-h-10.5 items-center text-sm font-medium">{name}</span>
      )}
      <div className="min-w-0 text-sm max-sm:order-last max-sm:col-span-2">
        <div className="flex flex-wrap items-center gap-2">
          <Figure
            id={`fee-${f.id}`}
            label={t("amountOf", { name })}
            value={f.amount}
            onChange={(amount) => onChange({ amount })}
            before={sign}
            placeholder="0"
            bad={error?.nights === false}
            describedBy={errorId}
            className="w-28"
            testId="fee-amount"
          />
          <Select
            aria-label={t("perOf", { name })}
            value={f.per}
            onChange={(v) => onChange({ per: v as FeeUnit })}
            options={units.map((u) => ({ value: u, label: unit(u) }))}
            testId="fee-per"
          />
          {f.kind === "extra_guest" ? (
            <>
              <span className="text-muted">{t("above")}</span>
              <Select
                aria-label={t("included")}
                value={String(f.included)}
                onChange={(v) => onChange({ included: Number(v) })}
                options={Array.from({ length: guests }, (_, i) => ({
                  value: String(i + 1),
                  label: String(i + 1),
                }))}
                testId="fee-included"
              />
            </>
          ) : null}
          {f.range === "every" ? (
            editable ? (
              <button
                type="button"
                id={`some-${f.id}`}
                onClick={() => onRange("to")}
                className="-ms-2 rounded-full px-2 py-1 text-xs font-semibold text-accent hover:underline pointer-coarse:min-h-11"
                data-testid="fee-some"
              >
                {t("range.some")}
              </button>
            ) : null
          ) : (
            <StayRange
              fee={f}
              name={name}
              onChange={onChange}
              onRange={onRange}
              bad={error?.nights === true}
              describedBy={errorId}
            />
          )}
        </div>
        {error ? (
          <FieldError id={errorId!} className="mt-2">
            {error.text}
          </FieldError>
        ) : null}
      </div>
      {editable ? (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 px-2.5"
          aria-label={t("removeFee", { name })}
          title={t("remove")}
          onClick={onRemove}
          data-testid="remove-fee"
        >
          <Cross />
        </Button>
      ) : null}
    </li>
  );
}

/** Which lengths of stay pay the fee; back to every stay from the same list. */
function StayRange({
  fee: f,
  name,
  onChange,
  onRange,
  bad,
  describedBy,
}: {
  fee: DraftFee;
  name: string;
  onChange: (part: Partial<DraftFee>) => void;
  onRange: (range: Range) => void;
  bad: boolean;
  describedBy: string | undefined;
}) {
  const t = useTranslations("feesPage");
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Select
        aria-label={t("rangeOf", { name })}
        value={f.range}
        onChange={(v) => onRange(v as Range)}
        options={RANGES.map((r) => ({ value: r, label: t(`range.${r}`) }))}
        testId="fee-range"
      />
      {f.range === "from" || f.range === "between" ? (
        <Figure
          id={`nights-${f.id}`}
          label={t("fromNights")}
          value={f.min}
          onChange={(min) => onChange({ min })}
          bad={bad}
          {...(f.range === "from" ? { after: t("nightsUnit") } : {})}
          describedBy={describedBy}
          className={f.range === "from" ? "w-28" : "w-16"}
          testId="fee-min"
        />
      ) : null}
      {f.range === "between" ? <span className="text-muted">{t("to")}</span> : null}
      {f.range === "to" || f.range === "between" ? (
        <Figure
          {...(f.range === "to" ? { id: `nights-${f.id}` } : {})}
          label={t("toNights")}
          value={f.max}
          onChange={(max) => onChange({ max })}
          bad={bad}
          after={t("nightsUnit")}
          describedBy={describedBy}
          className="w-28"
          testId="fee-max"
        />
      ) : null}
    </span>
  );
}

const Cross = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className="size-4"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
