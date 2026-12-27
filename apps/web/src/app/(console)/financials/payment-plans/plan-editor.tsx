"use client";

import { startTransition, useActionState, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { longestHold, MAX_PARTS, PAYING_CHANNELS } from "@pms/core";
import type { PaymentPlansView } from "@pms/jobs";
import { Amount, ListingPicker, PartBox, Tick } from "@/components/editor-parts";
import { Button, Card, Input, LinkButton, Segments, Select } from "@/components/ui";
import { channelName } from "@/lib/channels";
import { listWords } from "@/lib/nights";
import { capital } from "@/lib/format";
import { planWords, type SayPlan } from "@/lib/payment-words";
import {
  cardUse,
  currencyOf,
  draftOf,
  readPlan,
  withOneMore,
  type PartDraft,
  type PlanDraft,
  type PlanFields,
  type PlanProblem,
} from "./plan-draft";
import { PlanPreview } from "./plan-preview";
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

const MAX_NAME = 120;

export type EditorView = Pick<
  PaymentPlansView,
  "properties" | "currency" | "processor" | "usual"
> & {
  today: string;
  /** The card processor's name as people know it. */
  processorName: string;
};

/**
 * One payment plan, written as sentences: what guests pay and when, the deposit, and for whom.
 * Beside it an example stay runs through the very code that asks for the money (§10.4c), and ends
 * with the words a guest reads before booking.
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
  const { properties: listings, processor, processorName: processorIs } = view;
  const online = processor.kind !== "unconfigured";
  const own = plan?.currency ?? view.currency;
  const [draft, setDraft] = useState(() => draftOf(plan, own));
  const set = (change: Partial<PlanDraft>) => setDraft((d) => ({ ...d, ...change }));
  const setPart = (key: number, change: Partial<PartDraft>) =>
    setDraft((d) => ({
      ...d,
      parts: d.parts.map((p) => (p.key === key ? { ...p, ...change } : p)),
    }));
  const setDeposit = (change: Partial<PlanDraft["deposit"]>) =>
    setDraft((d) => ({ ...d, deposit: { ...d.deposit, ...change } }));
  const [state, save, saving] = useActionState(savePlanAction, { problems: [] });
  const [tried, setTried] = useState(false);
  // a field somebody is still typing in is not wrong yet
  const [active, setActive] = useState<Part | null>(null);
  const form = useRef<HTMLFormElement>(null);

  const covered = draft.everywhere ? listings : listings.filter((l) => draft.chosen.includes(l.id));
  const currency = currencyOf(covered, own);
  const others = [...new Set(covered.map((l) => l.currency))].filter((c) => c !== currency);
  const words = (p: Pick<PlanFields, "parts" | "deposit">) =>
    capital(planWords(p, say, currency, locale), locale).slice(0, MAX_NAME);
  const read = readPlan(draft, currency, words);
  const terms = read.problems.some((p) => PART[p] === "what" || PART[p] === "deposit")
    ? null
    : read.plan;
  const name = draft.named ? draft.name : terms ? words(terms) : "";
  const problems = [
    ...read.problems,
    ...(state.problems.filter((p) => p in PART && !tried) as PlanProblem[]),
  ];
  const wrong = (part: Part): string | null => {
    const p = problems.find((x) => PART[x] === part);
    return p && (tried || part !== active) ? t(`editor.problems.${p}`) : null;
  };
  const partProps = (part: Part) => ({ part, problem: wrong(part), onActive: setActive });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    if (problems.length > 0) {
      const at = PARTS.find((part) => problems.some((p) => PART[p] === part));
      form.current
        ?.querySelector<HTMLElement>(
          `[data-part="${at}"] :is(input, select, button):not([type="hidden"])`,
        )
        ?.focus();
      return;
    }
    const data = new FormData();
    if (id) data.set("id", id);
    data.set("plan", JSON.stringify(read.plan));
    // not the form's own `action`: that one clears what was typed when the server says no
    startTransition(() => save(data));
  };

  const use = cardUse(read.plan.parts);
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
                      draft.parts.length > 1 || draft.deposit.on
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
            {draft.parts.some((p) => p.when === "arrival") ? (
              <p className="text-xs text-muted">{t("editor.door")}</p>
            ) : draft.parts.length > 0 && draft.parts.every((p) => p.share !== "rest") ? (
              <p className="text-xs text-muted">{t("editor.left")}</p>
            ) : null}
          </PartBox>
          {use === null ? null : (
            <div className="mt-5 flex flex-col gap-1.5 border-t border-border pt-4">
              {processor.keeps ? (
                <>
                  <Tick
                    checked={draft.keepCard}
                    onChange={(keepCard) => set({ keepCard })}
                    testId="plan-keep-card"
                  >
                    <span className="font-semibold">{t("editor.keepCard")}</span>
                  </Tick>
                  <p className="text-xs text-muted">
                    {t(use === "later" ? "editor.keepCardHint" : "editor.keepCardDoor")}
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted">
                  {online ? t("editor.cannotKeep", { name: processorIs }) : t("editor.noCards")}
                </p>
              )}
            </div>
          )}
        </Card>

        <Card title={t("editor.deposit")}>
          <PartBox {...partProps("deposit")}>
            <Tick
              checked={draft.deposit.on}
              onChange={(on) => setDeposit({ on })}
              testId="plan-deposit"
            >
              {t("editor.depositOn")}
            </Tick>
            {draft.deposit.on ? (
              <>
                <Amount
                  before={t("editor.depositAmount")}
                  after={currency}
                  label=""
                  value={draft.deposit.amount}
                  onChange={(amount) => setDeposit({ amount })}
                  decimal
                  wide
                  testId="deposit-amount"
                />
                <Amount
                  before={t("editor.opens")}
                  after={t("editor.opensAfter")}
                  label=""
                  value={draft.deposit.opens}
                  onChange={(opens) => setDeposit({ opens })}
                  testId="deposit-opens"
                />
                <Amount
                  before={t("editor.returns")}
                  after={t("editor.returnsAfter")}
                  label=""
                  value={draft.deposit.returns}
                  onChange={(returns) => setDeposit({ returns })}
                  testId="deposit-returns"
                />
                {read.plan.deposit && !read.problems.includes("deposit_days") ? (
                  <p className="text-xs text-muted" data-testid="deposit-how">
                    {!online
                      ? t("editor.noDeposit")
                      : !processor.holds
                        ? t("editor.cannotHold", { name: processorIs })
                        : longestHold(read.plan.deposit) > 0
                          ? t("editor.holds", { n: longestHold(read.plan.deposit) })
                          : t("editor.holdsNever")}
                  </p>
                ) : null}
              </>
            ) : null}
          </PartBox>
        </Card>

        <Card title={t("editor.who")}>
          <div className="flex flex-col gap-5">
            {listings.length > 1 ? (
              <PartBox {...partProps("listings")}>
                <Segments
                  name="listings"
                  label={t("editor.listingsLabel")}
                  value={draft.everywhere ? "all" : "some"}
                  onChange={(v) => set({ everywhere: v === "all" })}
                  options={[
                    { value: "all", label: t("editor.everyListing") },
                    { value: "some", label: t("editor.chosen") },
                  ]}
                  testId="plan-listings"
                />
                {draft.everywhere ? null : (
                  <ListingPicker
                    listings={listings}
                    chosen={draft.chosen}
                    onChange={(chosen) => set({ chosen })}
                    labels={{
                      search: t("editor.search"),
                      all: t("editor.allShown"),
                      none: t("editor.noneShown"),
                      count: t("editor.count", { n: draft.chosen.length }),
                    }}
                  />
                )}
                {read.plan.currency && others.length > 0 ? (
                  <p className="text-xs text-muted" data-testid="plan-currencies">
                    {t("editor.currencies", { currency, others: listWords(others, locale) })}
                  </p>
                ) : null}
              </PartBox>
            ) : null}
            <PartBox {...partProps("channels")}>
              <Segments
                name="channels"
                label={t("editor.channelsLabel")}
                value={draft.allChannels ? "all" : "some"}
                onChange={(v) => set({ allChannels: v === "all" })}
                options={[
                  { value: "all", label: t("editor.everyChannel") },
                  { value: "some", label: t("editor.chosen") },
                ]}
                testId="plan-channels"
              />
              {draft.allChannels ? null : (
                <fieldset className="flex flex-wrap gap-x-5 gap-y-2.5">
                  <legend className="sr-only">{t("editor.channelsLabel")}</legend>
                  {PAYING_CHANNELS.map((c) => (
                    <Tick
                      key={c}
                      checked={draft.picked.includes(c)}
                      onChange={(on) =>
                        set({
                          picked: on ? [...draft.picked, c] : draft.picked.filter((x) => x !== c),
                        })
                      }
                      testId={`plan-channel-${c}`}
                    >
                      {c === "direct"
                        ? t("editor.direct")
                        : c === "other"
                          ? t("editor.otherChannel")
                          : channelName(c)}
                    </Tick>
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
            <Button type="submit" disabled={saving} aria-busy={saving} data-testid="save-plan">
              {t(saving ? "editor.saving" : "editor.save")}
            </Button>
            <LinkButton href="/financials/payment-plans">{t("editor.cancel")}</LinkButton>
          </div>
        </Card>
      </div>

      <PlanPreview
        plan={terms}
        currency={currency}
        usual={
          // a usual price in one currency is nobody's price in another
          currency === view.currency ? view.usual : { ...view.usual, totalMinor: null }
        }
        today={view.today}
        cards={{ online, keeps: processor.keeps, holds: processor.holds }}
      />
    </form>
  );
}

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
  /** Null for the last one of a plan without a deposit: that would leave nothing. */
  onRemove: (() => void) | null;
}) {
  const t = useTranslations("paymentPlans.editor");
  const dated = p.when === "before_arrival" || p.when === "after_arrival";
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
              aria-label={p.share === "percent" ? t("percent") : t("money", { currency })}
              inputMode="decimal"
              autoComplete="off"
              maxLength={p.share === "percent" ? 6 : 12}
              value={p.share === "percent" ? p.percent : p.amount}
              onChange={(e) =>
                onChange(
                  p.share === "percent" ? { percent: e.target.value } : { amount: e.target.value },
                )
              }
              className={
                p.share === "percent"
                  ? "w-18 px-2 text-center tabular-nums"
                  : "w-28 px-2 text-center tabular-nums"
              }
              data-testid="part-share-value"
            />
          )}
          <Select
            aria-label={t("shareLabel")}
            className="w-auto"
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
            className="w-auto"
            value={p.when}
            onChange={(when) => onChange({ when: when as PartDraft["when"] })}
            options={(["confirmation", "before_arrival", "arrival", "after_arrival"] as const).map(
              (value) => ({ value, label: t(`when.${value}`) }),
            )}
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
