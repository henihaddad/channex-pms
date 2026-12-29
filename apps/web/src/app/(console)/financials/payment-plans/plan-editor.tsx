"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { channelKey, longestHold, MAX_PARTS, PAYING_CHANNELS } from "@pms/core";
import type { PaymentPlansView } from "@pms/jobs";
import { Amount, ListingPicker, PartBox } from "@/components/editor-parts";
import {
  Button,
  Card,
  Checkbox,
  Input,
  LinkButton,
  Segmented,
  Select,
  useToast,
} from "@/components/ui";
import { channelLabel, listed } from "@/lib/format";
import { planWords, type SayPlan } from "@/lib/payment-words";
import {
  cardUse,
  currencyOf,
  draftOf,
  readPlan,
  withOneMore,
  type DepositDraft,
  type PartDraft,
  type PlanDraft,
  type PlanFields,
  type PlanProblem,
} from "./plan-draft";
import { PlanPreview, type Asks } from "./plan-preview";
import { savePlanAction } from "./plans.actions";

/** Which part of the form a problem belongs to, so it shows next to its field. */
const PART = {
  empty: "what",
  too_many: "what",
  days: "what",
  amount: "what",
  over_100: "what",
  nothing_left: "what",
  deposit: "deposit",
  deposit_days: "deposit",
  listings: "listings",
  channels: "channels",
  name: "name",
} as const satisfies Record<PlanProblem, string>;
type Part = (typeof PART)[PlanProblem];
const PARTS: readonly Part[] = ["what", "deposit", "listings", "channels", "name"];
const isProblem = (code: string | null): code is PlanProblem => code !== null && code in PART;

const MAX_NAME = 120;

export type EditorView = Pick<
  PaymentPlansView,
  "properties" | "currency" | "processor" | "usual" | "connected"
> & {
  today: string;
  /** The card processor's name as people know it. */
  processorName: string;
  asks: Asks;
  /** Nobody is written to because the host has not written yet how to pay them. */
  wordsMissing: boolean;
};

/**
 * One payment plan, written as sentences: what guests pay and when, and for whom. Beside it an
 * example stay runs through the very code that asks for the money (§10.4c), and ends with the words
 * a guest reads before booking.
 */
export function PlanEditor({
  id,
  plan,
  view,
}: {
  /** Null for a new plan. */
  id: string | null;
  /** What it says now, or what a new one starts from. */
  plan: Partial<PlanFields> | null;
  view: EditorView;
}) {
  const t = useTranslations("paymentPlans");
  const say = t as unknown as SayPlan;
  const locale = useLocale();
  const { properties: listings, processor, processorName } = view;
  const online = processor.kind !== "unconfigured";
  const own = plan?.currency ?? view.currency;
  const [draft, setDraft] = useState(() => draftOf(plan, own));
  const set = (change: Partial<PlanDraft>) => setDraft((d) => ({ ...d, ...change }));
  const setDeposit = (change: Partial<DepositDraft>) =>
    setDraft((d) => ({ ...d, deposit: { ...d.deposit, ...change } }));
  const setPart = (key: number, change: Partial<PartDraft>) =>
    setDraft((d) => ({
      ...d,
      parts: d.parts.map((p) => (p.key === key ? { ...p, ...change } : p)),
    }));
  const [saving, start] = useTransition();
  const [refused, setRefused] = useState<string | null>(null);
  const [toast, show] = useToast();
  const [tried, setTried] = useState(false);
  // a field somebody is still typing in is not wrong yet
  const [active, setActive] = useState<Part | null>(null);
  const form = useRef<HTMLFormElement>(null);

  // a listing that is no longer there is no longer chosen either
  const chosen = draft.chosen.filter((x) => listings.some((l) => l.id === x));
  const covered = draft.everywhere ? listings : listings.filter((l) => chosen.includes(l.id));
  const currency = currencyOf(covered, own);
  const others = [...new Set(covered.map((l) => l.currency))].filter((c) => c !== currency);
  const words = (p: Pick<PlanFields, "parts" | "deposit">) => {
    const text = planWords(p, say, currency, locale).slice(0, MAX_NAME);
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  };
  const read = readPlan({ ...draft, chosen }, currency, words);
  const bad = (part: Part) => read.problems.some((p) => PART[p] === part);
  // a deposit that does not read yet is no reason to hide what the payments do
  const terms = bad("what") ? null : { ...read.plan, ...(bad("deposit") ? { deposit: null } : {}) };
  const name = draft.named ? draft.name : terms ? words(terms) : "";
  const problems = [...read.problems, ...(isProblem(refused) ? [refused] : [])];
  const wrong = (part: Part): string | null => {
    const p = problems.find((x) => PART[x] === part);
    return p && (tried || part !== active) ? t(`editor.problems.${p}`) : null;
  };
  const partProps = (part: Part) => ({ part, problem: wrong(part), onActive: setActive });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    setRefused(null);
    if (read.problems.length > 0) {
      const at = PARTS.find(bad);
      form.current
        ?.querySelector<HTMLElement>(
          `[data-part="${String(at)}"] :is(input, select, button):not([type="hidden"])`,
        )
        ?.focus();
      return;
    }
    start(async () => {
      const r = await savePlanAction({ id, plan: read.plan }).catch(() => null);
      if (isProblem(r?.problem ?? null)) setRefused(r!.problem);
      // the page is on its way to the list when all went well, and `r` says nothing
      else if (r === null) show({ text: t("failed"), error: true });
    });
  };

  const use = cardUse(read.plan.parts);
  // what happens on the day of a payment that no kept card pays
  const asked = () => {
    if (view.asks === "link") return t("editor.cannotKeep", { name: processorName });
    if (view.asks === "words") return t("editor.noCards");
    return t(view.wordsMissing ? "editor.noWay" : "editor.noLetters");
  };
  const onKeptCard = processor.keeps && draft.keepCard && use !== null;
  // who sees to the deposit when its day has come, and with what
  const depositBy = onKeptCard ? "card" : (view.asks ?? (online ? "you" : "hand"));
  // whether a card is blocked or charged for it is worked out from the days, never asked
  const deposit = bad("deposit") ? null : read.plan.deposit;
  const depositHow = (() => {
    if (!online || !deposit) return null;
    if (!processor.holds) return t("editor.depositHow.cannot", { name: processorName });
    const n = longestHold(deposit, onKeptCard);
    return n > 0 ? t("editor.depositHow.some", { n }) : t("editor.depositHow.never");
  })();
  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]"
      data-testid="plan-editor"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <Card title={t("editor.what")}>
          <PartBox {...partProps("what")}>
            {draft.parts.length > 0 ? (
              <ol className="flex flex-col divide-y divide-border">
                {draft.parts.map((p, i) => (
                  <PartRow
                    key={p.key}
                    part={p}
                    n={i + 1}
                    alone={draft.parts.length === 1}
                    restTaken={draft.parts.some((x) => x.share === "rest" && x.key !== p.key)}
                    currency={currency}
                    onChange={(change) => setPart(p.key, change)}
                    onRemove={
                      draft.parts.length > 1
                        ? () => set({ parts: draft.parts.filter((x) => x.key !== p.key) })
                        : null
                    }
                  />
                ))}
              </ol>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              className="self-start"
              disabled={draft.parts.length >= MAX_PARTS}
              onClick={() => set({ parts: withOneMore(draft.parts) })}
              data-testid="add-part"
            >
              {t("editor.add")}
            </Button>
            <LeftForArrival parts={draft.parts} />
          </PartBox>
          {use === null ? null : (
            <div className="mt-5 border-t border-border pt-4">
              {processor.keeps ? (
                <Checkbox
                  checked={draft.keepCard}
                  onChange={(keepCard) => set({ keepCard })}
                  description={t(use === "later" ? "editor.keepCardHint" : "editor.keepCardDoor")}
                  testId="plan-keep-card"
                >
                  <span className="font-semibold">{t("editor.keepCard")}</span>
                </Checkbox>
              ) : (
                <p className="text-xs text-muted" data-testid="plan-asks">
                  {asked()}
                </p>
              )}
            </div>
          )}
        </Card>

        <Card title={t("editor.deposit")}>
          <PartBox {...partProps("deposit")}>
            <Checkbox
              checked={draft.deposit.on}
              onChange={(on) => setDeposit({ on })}
              description={t("editor.depositHint")}
              testId="plan-deposit"
            >
              <span className="font-semibold">{t("editor.depositOn")}</span>
            </Checkbox>
            {draft.deposit.on ? (
              <>
                <div className="flex flex-wrap gap-x-6 gap-y-2.5">
                  <Amount
                    before={t("editor.depositAmount")}
                    after={currency}
                    value={draft.deposit.amount}
                    onChange={(amount) => setDeposit({ amount })}
                    decimal
                    wide
                    testId="deposit-amount"
                  />
                  <Amount
                    before={t("editor.opens")}
                    after={t("editor.opensAfter")}
                    value={draft.deposit.opens}
                    onChange={(opens) => setDeposit({ opens })}
                    testId="deposit-opens"
                  />
                  <Amount
                    before={t("editor.returns")}
                    after={t("editor.returnsAfter")}
                    value={draft.deposit.returns}
                    onChange={(returns) => setDeposit({ returns })}
                    testId="deposit-returns"
                  />
                </div>
                <p className="text-xs text-muted" data-testid="deposit-how">
                  {[t(`editor.depositBy.${depositBy}`), depositHow].filter(Boolean).join(" ")}
                </p>
                <DepositOnChannels
                  every={draft.allChannels}
                  channels={view.connected.filter(
                    (c) =>
                      c !== "direct" &&
                      c !== "airbnb" &&
                      (draft.allChannels || draft.picked.some((x) => x === channelKey(c))),
                  )}
                />
              </>
            ) : null}
          </PartBox>
        </Card>

        <Card title={t("editor.who")}>
          <div className="flex flex-col gap-5">
            {listings.length > 1 ? (
              <PartBox {...partProps("listings")}>
                <Segmented
                  name="listings"
                  label={t("editor.listingsLabel")}
                  value={draft.everywhere ? "all" : "some"}
                  onChange={(v) => set({ everywhere: v === "all" })}
                  options={[
                    { value: "all", label: t("editor.everyListing") },
                    { value: "some", label: t("editor.chosen") },
                  ]}
                  className="self-start"
                  testId="plan-listings"
                />
                {draft.everywhere ? null : (
                  <ListingPicker
                    listings={listings}
                    chosen={chosen}
                    onChange={(next) => set({ chosen: next })}
                    labels={{
                      search: t("editor.search"),
                      all: t("editor.allShown"),
                      none: t("editor.noneShown"),
                      count: t("editor.count", { n: chosen.length }),
                    }}
                  />
                )}
                {read.plan.currency && others.length > 0 ? (
                  <p className="text-xs text-muted" data-testid="plan-currencies">
                    {t("editor.currencies", { currency, others: listed(others, locale) })}
                  </p>
                ) : null}
              </PartBox>
            ) : null}
            <PartBox {...partProps("channels")}>
              <Segmented
                name="channels"
                label={t("editor.channelsLabel")}
                value={draft.allChannels ? "all" : "some"}
                onChange={(v) => set({ allChannels: v === "all" })}
                options={[
                  { value: "all", label: t("editor.everyChannel") },
                  { value: "some", label: t("editor.chosen") },
                ]}
                className="self-start"
                testId="plan-channels"
              />
              {draft.allChannels ? null : (
                <fieldset className="flex flex-wrap gap-x-5 gap-y-2.5">
                  <legend className="sr-only">{t("editor.channelsLabel")}</legend>
                  {PAYING_CHANNELS.map((c) => (
                    <Checkbox
                      key={c}
                      checked={draft.picked.includes(c)}
                      onChange={(on) =>
                        set({
                          picked: on ? [...draft.picked, c] : draft.picked.filter((x) => x !== c),
                        })
                      }
                      testId={`plan-channel-${c}`}
                    >
                      {c === "other"
                        ? t("editor.otherChannel")
                        : channelLabel(c, t("editor.direct"))}
                    </Checkbox>
                  ))}
                </fieldset>
              )}
              <p className="text-xs text-muted">{t("editor.airbnb")}</p>
            </PartBox>
          </div>
        </Card>

        <Card>
          <PartBox {...partProps("name")}>
            <label className="flex flex-col gap-1.5 text-sm font-semibold">
              {t("editor.name")}
              <Input
                value={name}
                maxLength={MAX_NAME}
                onChange={(e) => set({ name: e.target.value, named: e.target.value !== "" })}
                className="font-normal"
                data-testid="plan-name"
              />
            </label>
            <p className="text-xs text-muted">{t("editor.nameHint")}</p>
          </PartBox>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={saving}
              aria-busy={saving || undefined}
              data-testid="save-plan"
            >
              {t(saving ? "editor.saving" : "editor.save")}
            </Button>
            <LinkButton href="/financials/payment-plans">{t("editor.cancel")}</LinkButton>
          </div>
        </Card>
        {toast}
      </div>

      <PlanPreview
        plan={terms}
        currency={currency}
        usual={
          // a usual price in one currency is nobody's price in another
          currency === view.currency ? view.usual : { ...view.usual, totalMinor: null }
        }
        today={view.today}
        cards={{
          online,
          keeps: processor.keeps,
          holds: processor.holds,
          redirect: processor.redirect,
        }}
        asks={view.asks}
      />
    </form>
  );
}

/** What a deposit takes on the channels that are connected here: they have rules of their own. */
function DepositOnChannels({ every, channels }: { every: boolean; channels: readonly string[] }) {
  const t = useTranslations("paymentPlans.editor");
  const locale = useLocale();
  if (channels.length === 0) return null;
  const names = listed(
    channels.map((c) => channelLabel(c)),
    locale,
  );
  return (
    <p className="text-xs text-muted" data-testid="deposit-channels">
      {t("depositListing", { channels: names })}
      {every ? ` ${t("depositCollected")}` : ""}
    </p>
  );
}

/** What is paid at the door, and what the payments leave for it without saying so. */
function LeftForArrival({ parts }: { parts: readonly PartDraft[] }) {
  const t = useTranslations("paymentPlans.editor");
  const text = parts.some((p) => p.when === "arrival")
    ? t("door")
    : parts.length > 0 && parts.every((p) => p.share !== "rest")
      ? t("left")
      : null;
  return text ? <p className="text-xs text-muted">{text}</p> : null;
}

const WHEN = ["confirmation", "before_arrival", "arrival", "after_arrival"] as const;

/** One payment as a sentence: how much of what, and when. */
function PartRow({
  part: p,
  n,
  alone,
  restTaken,
  currency,
  onChange,
  onRemove,
}: {
  part: PartDraft;
  n: number;
  alone: boolean;
  /** Another payment takes the rest already. */
  restTaken: boolean;
  currency: string;
  onChange: (change: Partial<PartDraft>) => void;
  /** Null for the last one: that would leave nothing. */
  onRemove: (() => void) | null;
}) {
  const t = useTranslations("paymentPlans.editor");
  const dated = p.when === "before_arrival" || p.when === "after_arrival";
  const percent = p.share === "percent";
  return (
    <li
      className="flex items-start gap-2 py-3.5 first:pt-0 last:pb-0"
      data-testid="plan-part"
      aria-label={t("partLabel", { n })}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-2.5">
        <span className="inline-flex items-center gap-2">
          {p.share === "rest" ? null : (
            <Input
              aria-label={percent ? t("percent") : t("money", { currency })}
              inputMode="decimal"
              autoComplete="off"
              maxLength={percent ? 6 : 12}
              value={percent ? p.percent : p.amount}
              onChange={(e) =>
                onChange(percent ? { percent: e.target.value } : { amount: e.target.value })
              }
              className={
                percent
                  ? "w-18 px-2 text-center tabular-nums"
                  : "w-28 px-2 text-center tabular-nums"
              }
              data-testid="part-share-value"
            />
          )}
          <Select
            aria-label={t("shareLabel")}
            value={p.share}
            onChange={(share) => onChange({ share: share as PartDraft["share"] })}
            options={[
              { value: "percent", label: t("share.percent") },
              { value: "fixed", label: t("share.fixed", { currency }) },
              ...(restTaken
                ? []
                : [{ value: "rest", label: t(alone ? "share.all" : "share.rest") }]),
            ]}
            testId="part-share"
          />
        </span>
        <span className="inline-flex items-center gap-2">
          {dated ? (
            <Input
              aria-label={t("days")}
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={p.days}
              onChange={(e) => onChange({ days: e.target.value })}
              className="w-18 px-2 text-center tabular-nums"
              data-testid="part-days"
            />
          ) : null}
          <Select
            aria-label={t("whenLabel")}
            value={p.when}
            onChange={(when) => onChange({ when: when as PartDraft["when"] })}
            options={WHEN.map((value) => ({ value, label: t(`when.${value}`) }))}
            testId="part-when"
          />
        </span>
      </div>
      {onRemove ? (
        <Button
          variant="ghost"
          aria-label={t("remove", { n })}
          onClick={onRemove}
          className="shrink-0 px-3"
          data-testid="remove-part"
        >
          <span aria-hidden="true" className="text-lg leading-none">
            ×
          </span>
        </Button>
      ) : null}
    </li>
  );
}
