"use client";

import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { QuoteSums } from "@/components/quote-sums";
import {
  Alert,
  Button,
  Card,
  cn,
  Input,
  Label,
  LinkButton,
  Select,
  Textarea,
} from "@/components/ui";
import { controlClasses } from "@/components/ui/controls";
import { minorToDecimal } from "@/lib/amounts";
import { dayMonth, money, percentBps, stay } from "@/lib/format";
import type { QuoteForm as Form, QuotePreview } from "@/server/quotes";
import { previewQuoteAction, saveQuoteAction } from "./quotes.actions";
import { quoteWords } from "./quote-words";
import { wishOf, type Typed } from "./wish";

export type Seen = { ok: true; view: QuotePreview } | { ok: false; code: string } | null;

const OFFS = [0, 5, 10, 15] as const;
const PAYS = ["listing", "nothing", "20", "30", "50", "all"];
const DAYS = [0, 1, 2, 3, 7, 14];
/** What stands at a field of its own instead of at the buttons. */
const AT_DATES: ReadonlySet<string> = new Set(["dates", "taken"]);
const box = "mt-0.5 h-4.5 w-4.5 shrink-0 rounded-md border border-border accent-accent";
const grid = "grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2";

const nextDay = (iso: string): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Writing a quote (spec 10 §10.5b; personas: the reservations agent, the owner-operator). It
 * starts from the price of the booking site, says why the site would not sell a stay and lets it
 * be offered all the same, and shows what the guest gets while it is being typed.
 */
export function QuoteForm({
  form,
  start,
  first,
  languages,
  back,
}: {
  form: Form;
  start: Typed;
  /** What the first answer to `start` was, so that the page does not open empty. */
  first: Seen;
  languages: Array<{ code: string; name: string }>;
  back: string;
}) {
  const t = useTranslations("quotes");
  const locale = useLocale();
  const words = quoteWords(t as never, locale);
  const id = useId();
  const [v, setV] = useState(start);
  const [seen, setSeen] = useState<Seen>(first);
  const [failed, setFailed] = useState<string | null>(null);
  const [looking, look] = useTransition();
  const [busy, go] = useTransition();
  const [how, setHow] = useState<"mail" | "self">("mail");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const turn = useRef(0);
  const problemRef = useRef<HTMLDivElement>(null);

  const change = (patch: Partial<Typed>, asks = true) => {
    const next = { ...v, ...patch };
    setV(next);
    setFailed(null);
    if (!asks) return;
    clearTimeout(timer.current);
    const mine = ++turn.current;
    const wish = wishOf(next, form);
    if (!wish) return setSeen(null);
    timer.current = setTimeout(() => {
      look(async () => {
        const r = await previewQuoteAction(wish).catch(() => null);
        // an answer to what was typed before is no answer to what is there now
        if (r && mine === turn.current)
          setSeen(r.ok ? { ok: true, view: r } : { ok: false, code: r.code });
      });
    }, 300);
  };
  const submit = (by: "mail" | "self") => {
    const wish = wishOf(v, form);
    setHow(by);
    const missing = !wish ? "dates" : !v.name.trim() ? "guest" : null;
    if (!wish || missing) return refuse(missing ?? "failed");
    clearTimeout(timer.current);
    turn.current++;
    go(async () => {
      // it goes to the quote by itself when it worked
      const r = (await saveQuoteAction({
        ...wish,
        guest: {
          name: v.name,
          surname: v.surname,
          email: v.email.trim() || null,
          phone: v.phone.trim() || null,
        },
        language: v.language,
        words: v.words,
        keepFree: v.keepFree,
        remind: v.remind,
        how: by,
      }).catch(() => ({ ok: false as const, code: "failed" }))) as
        { ok: boolean; code?: string } | undefined;
      if (r && !r.ok) refuse(r.code ?? "failed");
    });
  };
  const refuse = (code: string) => {
    setFailed(code);
    requestAnimationFrame(() => problemRef.current?.focus());
  };

  const home = form.homes.find((h) => h.ratePlanId === v.ratePlanId);
  const view = seen?.ok ? seen.view : null;
  const code = seen && !seen.ok ? seen.code : null;
  const currency = view?.quote.currency ?? home?.currency ?? "EUR";
  const cur = (minor: number) => money(minor, currency, locale);
  const priceText =
    "typed" in v.price
      ? v.price.typed
      : view
        ? minorToDecimal(view.quote.roomMinor, view.quote.currency)
        : "";
  const extras = home ? (form.extras[home.propertyId] ?? []) : [];
  const say = (key: string): string =>
    t.has(`problems.${key as "dates"}`) ? t(`problems.${key as "dates"}`) : t("problems.failed");
  const taken = view !== null && view.taken.length > 0;
  const changing = form.quote !== null;
  const guest = [v.name, v.surname].join(" ").trim();
  const date = (name: "arrival" | "departure", label: string, min: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`date-${name}`}>{label}</Label>
      <input
        id={`date-${name}`}
        data-testid={`date-${name}`}
        type="date"
        required
        value={v[name]}
        min={min}
        onChange={(e) => change({ [name]: e.target.value })}
        aria-describedby={`${id}-dates`}
        aria-invalid={code === "dates" || undefined}
        className={cn(controlClasses, "h-10.5 tabular-nums")}
      />
    </div>
  );
  const field = (
    name: "name" | "surname" | "email" | "phone",
    type: "text" | "email" | "tel",
    required = false,
  ) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{t(`form.${name}`)}</Label>
      <Input
        id={`${id}-${name}`}
        type={type}
        dir={type === "text" ? "auto" : "ltr"}
        className={type === "text" ? undefined : "text-start rtl:text-right"}
        required={required}
        autoComplete="off"
        spellCheck={false}
        maxLength={name === "email" ? 200 : 80}
        value={v[name]}
        onChange={(e) => change({ [name]: e.target.value }, false)}
        aria-invalid={
          (failed === "guest" && name === "name") || (failed === "no_address" && name === "email")
            ? true
            : undefined
        }
        data-testid={`quote-${name}`}
      />
    </div>
  );
  return (
    <form
      className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
      data-testid="quote-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit("mail");
      }}
    >
      <div className="flex min-w-0 flex-col gap-5">
        <Card title={t("form.where")} className="flex flex-col gap-4">
          <Select
            label={t("form.home")}
            value={v.ratePlanId}
            onChange={(ratePlanId) => change({ ratePlanId, extras: {} })}
            options={form.homes.map((h) => ({
              value: h.ratePlanId,
              label: t("form.sleeps", { home: h.name, n: h.sleeps }),
            }))}
            testId="quote-home"
          />
          <div className={grid}>
            {date("arrival", t("form.arrival"), form.today)}
            {date("departure", t("form.departure"), v.arrival ? nextDay(v.arrival) : form.today)}
            {(["adults", "children"] as const).map((name) => (
              <div key={name} className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-${name}`}>{t(`form.${name}`)}</Label>
                <Input
                  id={`${id}-${name}`}
                  type="number"
                  inputMode="numeric"
                  min={name === "adults" ? 1 : 0}
                  max={50}
                  value={v[name]}
                  onChange={(e) => change({ [name]: e.target.value })}
                  data-testid={`quote-${name}`}
                />
              </div>
            ))}
          </div>
          {/* the answer to the dates is read out as it changes (WCAG 4.1.3) */}
          <div id={`${id}-dates`} aria-live="polite" aria-atomic="true">
            <Dates
              view={view}
              code={code}
              pending={looking}
              others={(view?.others ?? []).flatMap((o) => {
                const h = form.homes.find((x) => x.roomTypeId === o.roomTypeId);
                return h ? [{ ...o, home: h }] : [];
              })}
              onPick={(ratePlanId) => change({ ratePlanId, extras: {} })}
            />
          </div>
        </Card>

        <Card title={t("form.price")} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2.5">
            <Label htmlFor={`${id}-price`}>
              {view
                ? t("form.nights", { n: view.nights, currency })
                : t("form.nightsBefore", { currency })}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={`${id}-price`}
                inputMode="decimal"
                autoComplete="off"
                className="w-36 tabular-nums"
                value={priceText}
                onChange={(e) => change({ price: { typed: e.target.value } })}
                aria-describedby={`${id}-price-hint`}
                aria-invalid={code === "price" || undefined}
                data-testid="quote-price"
              />
              {OFFS.map((off) => {
                const on = "off" in v.price && v.price.off === off;
                return (
                  <button
                    key={off}
                    type="button"
                    aria-pressed={on}
                    onClick={() => change({ price: { off } })}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-[13px] font-semibold pointer-coarse:py-2.5",
                      on
                        ? "border-accent bg-selected text-accent-soft-foreground"
                        : "border-border-control hover:bg-default",
                    )}
                    data-testid={`price-off-${String(off)}`}
                  >
                    {off === 0
                      ? t("form.asSite")
                      : t("form.off", { percent: percentBps(off * 100, locale) })}
                  </button>
                );
              })}
            </div>
            <p id={`${id}-price-hint`} className="min-h-5 text-[13px] text-muted">
              {code === "price" ? (
                <span className="text-danger">{say("price")}</span>
              ) : view ? (
                <PriceHint view={view} cur={cur} locale={locale} />
              ) : (
                t("form.priceHint")
              )}
            </p>
          </div>
          {extras.length > 0 ? (
            <fieldset className="flex flex-col">
              <legend className="mb-1 text-sm font-semibold">{t("form.extras")}</legend>
              {extras.map((e) => (
                <div
                  key={e.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border/70 py-2.5 text-sm"
                >
                  <span className="min-w-0">
                    <bdi className="font-medium">{e.name}</bdi>{" "}
                    <span className="text-muted">
                      {t(`form.per.${e.per}`, { price: cur(e.priceMinor) })}
                    </span>
                  </span>
                  <Select
                    size="sm"
                    aria-label={e.name}
                    value={v.extras[e.id] ?? "no"}
                    onChange={(x) => {
                      const { [e.id]: gone, ...rest } = v.extras;
                      void gone;
                      change({
                        extras: x === "charged" || x === "free" ? { ...rest, [e.id]: x } : rest,
                      });
                    }}
                    options={(["no", "charged", "free"] as const).map((x) => ({
                      value: x,
                      label: t(`form.extra.${x}`),
                    }))}
                    testId="quote-extra"
                  />
                </div>
              ))}
            </fieldset>
          ) : null}
          <Select
            label={t("form.pay")}
            value={v.pay}
            onChange={(pay) => change({ pay })}
            disabled={!form.takesMoney}
            options={[...new Set([...PAYS, v.pay])].map((x) => ({
              value: x,
              label: /^\d+$/.test(x)
                ? t("form.payPart", { percent: percentBps(Number(x) * 100, locale) })
                : t(`form.pays.${x as "all"}`),
            }))}
            description={
              form.takesMoney ? (
                t("form.payHint")
              ) : (
                <>
                  {t("form.noPayments")}{" "}
                  <Link
                    href="/settings/integrations"
                    className="font-semibold text-accent hover:underline"
                  >
                    {t("form.connect")}
                  </Link>
                </>
              )
            }
            testId="quote-pay"
          />
        </Card>

        <Card title={t("form.guest")} className="flex flex-col gap-4">
          <div className={grid}>
            {field("name", "text", true)}
            {field("surname", "text")}
            {field("email", "email")}
            {field("phone", "tel")}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-words`}>{t("form.words")}</Label>
            <Textarea
              id={`${id}-words`}
              rows={3}
              maxLength={1000}
              placeholder={t("form.wordsExample")}
              value={v.words}
              onChange={(e) => change({ words: e.target.value }, false)}
              aria-describedby={`${id}-words-hint`}
              className="[unicode-bidi:plaintext]"
              data-testid="quote-words"
            />
            <p id={`${id}-words-hint`} className="text-[13px] text-muted">
              {t("form.wordsHint")}
            </p>
          </div>
          <Select
            label={t("form.language")}
            value={v.language}
            onChange={(language) => change({ language }, false)}
            options={languages.map((l) => ({ value: l.code, label: l.name }))}
            className="sm:max-w-60"
            testId="quote-language"
          />
        </Card>

        <Card title={t("form.howLong")} className="flex flex-col gap-4">
          <Select
            label={t("form.goodFor")}
            value={v.days}
            onChange={(days) => change({ days })}
            options={[
              ...(changing ? [{ value: "keep", label: t("form.asItIs") }] : []),
              ...DAYS.map((n) => ({
                value: String(n),
                label: n === 0 ? t("form.today") : t("form.days", { n }),
              })),
            ]}
            className="sm:max-w-60"
            testId="quote-days"
          />
          <Tick
            checked={v.keepFree}
            onChange={(keepFree) => change({ keepFree }, false)}
            title={t("form.keepFree")}
            hint={t(v.keepFree ? "form.keepFreeOn" : "form.keepFreeOff")}
            testId="quote-keep"
          />
          {/* nobody is reminded of something they got this morning */}
          {v.days === "0" ? null : (
            <Tick
              checked={v.remind}
              onChange={(remind) => change({ remind }, false)}
              title={t("form.remind")}
              hint={t("form.remindHint")}
              testId="quote-remind"
            />
          )}
        </Card>
      </div>

      <Card
        title={guest ? t("sees.of", { guest }) : t("sees.title")}
        className="flex flex-col gap-4 lg:sticky lg:top-20"
      >
        <div className="text-sm">
          <span className="block font-semibold">
            <bdi>{home?.name}</bdi>
          </span>
          <span className="text-[13px] text-muted">
            {view && v.arrival && v.departure ? (
              <Dots
                parts={[
                  stay(v.arrival, v.departure, locale),
                  words.people(Number(v.adults) || 1, Number(v.children) || 0),
                ]}
              />
            ) : (
              t("sees.pickDates")
            )}
          </span>
        </div>
        {view ? (
          <div className={cn("flex flex-col gap-3 transition-opacity", looking && "opacity-60")}>
            <QuoteSums
              quote={view.quote}
              listMinor={view.siteOn ? view.listMinor : null}
              words={words.sums(view.nights)}
              money={cur}
            />
            <p className="text-[13px] text-muted" data-testid="quote-until">
              {taken
                ? t("sees.taken")
                : `${t("sees.until", { when: words.moment(view.validUntil, view.timezone) })} ${t(v.keepFree ? "sees.kept" : "sees.notKept")}`}
            </p>
          </div>
        ) : null}
        <div ref={problemRef} tabIndex={-1} className="outline-none" aria-live="assertive">
          {failed ? (
            <Alert live={false} data-testid="quote-problem" data-code={failed}>
              {say(failed)}
            </Alert>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            size="lg"
            fullWidth
            disabled={busy || taken || (code !== null && AT_DATES.has(code))}
            data-testid="quote-send"
          >
            {busy && how === "mail"
              ? t("form.saving")
              : t(changing ? "form.sendChange" : "form.send")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            fullWidth
            disabled={busy || taken || (code !== null && AT_DATES.has(code))}
            onClick={() => submit("self")}
            data-testid="quote-self"
          >
            {busy && how === "self"
              ? t("form.saving")
              : t(changing ? "form.selfChange" : "form.self")}
          </Button>
          <LinkButton href={back} variant="ghost" fullWidth>
            {t("form.cancel")}
          </LinkButton>
        </div>
        <p className="text-[13px] text-muted">{t(changing ? "form.sameLink" : "form.later")}</p>
      </Card>
    </form>
  );
}

function Tick({
  checked,
  onChange,
  title,
  hint,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  title: string;
  hint: string;
  testId: string;
}) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className={box}
        data-testid={testId}
      />
      <span>
        <span className="font-semibold">{title}</span>
        <span className="block text-[13px] text-muted">{hint}</span>
      </span>
    </label>
  );
}

/** "€103 a night · 10% less than your direct price (€400)" */
function PriceHint({
  view,
  cur,
  locale,
}: {
  view: QuotePreview;
  cur: (minor: number) => string;
  locale: string;
}) {
  const t = useTranslations("quotes");
  const { roomMinor } = view.quote;
  const night = t("form.aNight", { price: cur(Math.round(roomMinor / view.nights)) });
  if (view.listMinor === null || view.listMinor === 0) return <>{night}</>;
  const bps = Math.round((Math.abs(roomMinor - view.listMinor) * 10_000) / view.listMinor);
  const site = cur(view.listMinor);
  return (
    <Dots
      parts={[
        night,
        bps < 50
          ? t("form.likeSite")
          : t(roomMinor < view.listMinor ? "form.below" : "form.above", {
              percent: percentBps(Math.round(bps / 100) * 100, locale),
              price: site,
            }),
      ]}
    />
  );
}

/** Whether the nights are there, and what the listing's own rules say to them. */
function Dates({
  view,
  code,
  pending,
  others,
  onPick,
}: {
  view: QuotePreview | null;
  code: string | null;
  pending: boolean;
  others: Array<QuotePreview["others"][number] & { home: Form["homes"][number] }>;
  onPick: (ratePlanId: string) => void;
}): ReactNode {
  const t = useTranslations("quotes");
  const locale = useLocale();
  const dim = cn("transition-opacity", pending && "opacity-60");
  if (code === "dates")
    return (
      <p className="text-sm text-danger" data-testid="quote-dates" data-state="dates">
        {t("problems.dates")}
      </p>
    );
  if (!view) return null;
  if (view.taken.length > 0)
    return (
      <div
        className={cn(
          "flex flex-col gap-3 rounded-control border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning-soft-foreground",
          dim,
        )}
        data-testid="quote-dates"
        data-state="taken"
      >
        <p>
          <strong>{t("dates.taken", { n: view.taken.length })}</strong>{" "}
          <bdi>{view.taken.map((d) => dayMonth(d, locale)).join(", ")}</bdi>
        </p>
        {others.length > 0 ? (
          <div>
            <p className="mb-2">{t("dates.others")}</p>
            <ul className="flex flex-wrap gap-2">
              {others.map((o) => (
                <li key={o.roomTypeId}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onPick(o.home.ratePlanId)}
                    data-testid="other-home"
                  >
                    <Dots
                      parts={[
                        o.home.name,
                        o.priceMinor === null ? null : money(o.priceMinor, o.currency, locale),
                      ]}
                    />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p>{t("dates.noOthers")}</p>
        )}
      </div>
    );
  if (view.refusals.length === 0)
    return (
      <p
        className={cn("text-sm text-accent-soft-foreground", dim)}
        data-testid="quote-dates"
        data-state="free"
      >
        {t("dates.free", { n: view.nights })}
      </p>
    );
  return (
    <div
      className={cn("rounded-control bg-default px-4 py-3 text-sm", dim)}
      data-testid="quote-dates"
      data-state="refused"
    >
      <p>{t("dates.refused")}</p>
      <ul className="my-1 list-disc ps-5">
        {view.refusals.map((r) => (
          <li key={r.code}>{t(`dates.why.${r.code as "price"}`, { n: r.n ?? 0 })}</li>
        ))}
      </ul>
      <p className="font-semibold">{t("dates.allTheSame")}</p>
    </div>
  );
}
