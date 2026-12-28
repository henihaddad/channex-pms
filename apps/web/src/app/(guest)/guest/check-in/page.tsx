import type React from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import {
  COUNTRIES,
  countryOf,
  Id,
  personFrom,
  type CheckInStep,
  type KnownGuest,
  type PersonState,
  type StayPerson,
  type Town,
} from "@pms/core";
import { asSystem, type AgreementCopy } from "@pms/db";
import {
  asksFor,
  checkInRepo,
  guestPortal,
  MOST_GUESTS,
  rulesFor,
  townChoices,
  type RulesForStay,
} from "@pms/jobs";
import {
  AUTHORITY_NAMES,
  personName,
  stepLabel,
  type SayCheckIn,
} from "@/components/check-in-text";
import type { TownInput } from "@/components/check-in-form";
import Link from "@/components/link";
import { RulesText, Signature } from "@/components/rules-text";
import { Brand, SiteFooter, SiteHeader, SiteLink, SiteMain } from "@/components/site";
import { Alert, buttonClasses, cn, ConfirmSubmit, SubmitButton } from "@/components/ui";
import { clock, day, daysFrom } from "@/lib/format";
import { orgBrand } from "@/server/booking-engine";
import { afterwards, here } from "@/server/check-in";
import { container } from "@/server/container";
import { currentGuest } from "@/server/guest-session";
import { localWhen } from "../when";
import { ArrivalForm } from "./arrival-form";
import { removePersonAction, savePartyAction } from "./check-in.actions";
import { NamesForm } from "./names-form";
import { PersonForm, type CountryName } from "./person-form";
import { RulesForm } from "./rules-form";

type Portal = NonNullable<Awaited<ReturnType<typeof guestPortal>>>;
interface Query {
  token?: string;
  step?: string;
  guest?: string;
  list?: string;
  check?: string;
  problem?: string;
  language?: string;
}

export async function generateMetadata() {
  const t = await getTranslations("checkIn");
  return { title: t("title") };
}

const UUID = /^[0-9a-f-]{36}$/;
const tick = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="shrink-0">
    <path
      d="M3 8.5l3.2 3.2L13 5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * The online check-in (spec 10 §10.6a; persona: the guest before the stay): what this listing
 * and the law of its country ask, one step at a time, each with its own address. Everything is
 * a form that is saved on the server, so it works on any phone, can be left half done, and
 * never loses what was typed.
 */
export default async function GuestCheckInPage({ searchParams }: { searchParams: Promise<Query> }) {
  const sp = await searchParams;
  if (sp.token) redirect(`/api/v1/guest/enter?to=check-in&token=${encodeURIComponent(sp.token)}`);
  const guest = await currentGuest();
  if (!guest) redirect("/guest");
  const [t, locale, messages, c, org] = await Promise.all([
    getTranslations("checkIn"),
    getLocale(),
    getMessages(),
    container(),
    orgBrand(guest.orgId),
  ]);
  const data = await asSystem(c.db.db, guest.orgId, async (tx) => {
    const p = await guestPortal(c, tx, guest.orgId, guest.bookingId);
    if (!p) return null;
    const asked = asksFor(p.checkIn, "rules");
    return {
      p,
      rules: asked ? await rulesFor(c, tx, p.checkIn, sp.language ?? locale) : null,
      signed: await checkInRepo(c, tx, guest.orgId).agreement(guest.bookingId),
    };
  });
  if (!data || data.p.status === "cancelled") redirect("/guest");
  const { p, rules, signed } = data;
  const { progress } = p.checkIn.view;
  if (progress.steps.length === 0) redirect("/guest");
  const wanted = progress.steps.find((s) => s.step === sp.step)?.step;
  if (!wanted && (sp.step === "done" || !sp.step) && !progress.done)
    redirect(here({ step: progress.next, ...(sp.problem ? { problem: sp.problem } : {}) }));
  const step: CheckInStep | "done" = wanted ?? "done";
  const at = progress.steps.findIndex((s) => s.step === step);
  const city = p.property.address.city;
  return (
    <>
      <SiteHeader brand={<Brand name={org.name} />}>
        <SiteLink href="/guest" pill>
          {t("back")}
        </SiteLink>
      </SiteHeader>
      <SiteMain id="main" className="flex max-w-[680px] flex-col gap-5 pt-6 pb-16 sm:pt-9">
        <header>
          <p className="text-xs font-semibold tracking-[0.08em] text-accent uppercase">
            <bdi>{[p.property.title, city].filter(Boolean).join(" · ")}</bdi>
          </p>
          <h1 className="mt-1 font-display text-[26px] leading-tight font-extrabold tracking-[-0.025em] sm:text-[32px]">
            {step === "done" ? t("done.title") : t("title")}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t("dates", {
              arrival: day(p.arrivalDate, locale),
              departure: day(p.departureDate, locale),
              nights: p.nights,
            })}
          </p>
        </header>
        {progress.steps.length > 1 ? (
          <nav aria-label={t("stepsLabel")}>
            <ol className="grid auto-cols-fr grid-flow-col gap-2">
              {progress.steps.map((s, i) => (
                <li key={s.step}>
                  <Link
                    href={here({ step: s.step })}
                    aria-current={s.step === step ? "step" : undefined}
                    data-testid={`step-${s.step}`}
                    data-done={s.done}
                    className={cn(
                      "flex min-h-11 items-center gap-1.5 border-t-4 pt-1.5 text-[13px] leading-tight",
                      s.done ? "border-accent" : i === at ? "border-accent/40" : "border-border",
                      s.step === step
                        ? "font-semibold text-foreground"
                        : "text-muted hover:text-foreground",
                    )}
                  >
                    {s.done ? <span className="text-accent">{tick}</span> : null}
                    <span>
                      <span className="sr-only">{t("stepN", { n: i + 1 })} </span>
                      {stepLabel(s.step, t as unknown as SayCheckIn)}
                      {s.done ? <span className="sr-only"> ({t("stepDone")})</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        {sp.problem ? <Problem code={sp.problem} host={org.name} /> : null}
        <NextIntlClientProvider locale={locale} messages={{ checkIn: messages.checkIn }}>
          {step === "arrival" ? (
            <Arrival p={p} check={sp.check === "1"} />
          ) : step === "guests" ? (
            <Guests p={p} host={org.name} sp={sp} />
          ) : step === "rules" ? (
            <Rules p={p} host={org.name} rules={rules} signed={signed} problem={sp.problem} />
          ) : (
            <Done
              p={p}
              host={org.name}
              signed={signed}
              today={c.clock.today(p.property.timezone).toString()}
            />
          )}
        </NextIntlClientProvider>
      </SiteMain>
      <SiteFooter
        left={<span>© {org.name}</span>}
        right={
          <span>
            {t("poweredBy")} <strong className="font-semibold text-accent">OTAbridge</strong>
          </span>
        }
      />
    </>
  );
}

const PROBLEMS = [
  "not_found",
  "not_asked",
  "forgotten",
  "too_many",
  "rules_changed",
  "not_signed",
] as const;
async function Problem({ code, host }: { code: string; host: string }) {
  const t = await getTranslations("checkIn");
  const known = PROBLEMS.find((x) => x === code);
  if (!known) return null;
  return (
    <Alert tone="warning" live data-testid="check-in-problem">
      {t(`refused.${known}`, { host, most: MOST_GUESTS })}
    </Alert>
  );
}

/** One white card with the question of the step as its title. */
function Step({
  title,
  above,
  children,
}: {
  title: React.ReactNode;
  above?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-5 rounded-2xl border border-border bg-surface p-5 sm:p-7">
      <div className="flex flex-col gap-1">
        {above}
        <h2 className="font-display text-xl font-bold text-foreground">{title}</h2>
      </div>
      {children}
    </section>
  );
}

const link = "underline underline-offset-2 hover:text-foreground";

// ---- arrival ---------------------------------------------------------------------------------

async function Arrival({ p, check }: { p: Portal; check: boolean }) {
  const t = await getTranslations("checkIn");
  const { stay } = p.checkIn.row;
  const early = p.offers.some((o) => o.kind === "early_check_in" && o.state === "open");
  return (
    <Step title={t("arrival.title")}>
      <ArrivalForm
        time={stay.arrivalTime?.slice(0, 5) ?? null}
        unknown={stay.arrivalUnknown && stay.arrivalTime === null}
        preferences={p.checkIn.row.preferences}
        check={check}
        hint={
          <>
            {t("arrival.from", { time: clock(p.property.checkInTime) })}{" "}
            {early ? (
              <Link href="/guest#offer-early_check_in" className={link}>
                {t("arrival.early")}
              </Link>
            ) : null}
          </>
        }
      />
    </Step>
  );
}

// ---- guests ----------------------------------------------------------------------------------

/** Who gets the answers, how long they are kept, and that nobody wants a copy of a passport. */
async function Why({ p, host, open }: { p: Portal; host: string; open: boolean }) {
  const t = await getTranslations("checkIn");
  const { authority } = p.checkIn.view;
  if (authority === null)
    return <p className="text-[13px] leading-relaxed text-muted">{t("why.names", { host })}</p>;
  return (
    <details
      open={open}
      className="group rounded-control bg-accent-soft/50 px-4 py-3 text-[13px] leading-relaxed"
    >
      <summary className="cursor-pointer font-semibold text-accent-soft-foreground">
        {t("why.title")}
      </summary>
      <ul className="mt-2 flex list-disc flex-col gap-1 ps-4 text-foreground">
        <li>{t(`why.${authority}`)}</li>
        <li>{t("why.sees", { host })}</li>
        <li>{t(`why.kept_${authority}`)}</li>
        <li>{t("why.noCopy")}</li>
      </ul>
    </details>
  );
}

async function Guests({ p, host, sp }: { p: Portal; host: string; sp: Query }) {
  const t = await getTranslations("checkIn");
  const say = t as unknown as SayCheckIn;
  const { view } = p.checkIn;
  const { people, coming, authority } = view;
  if (view.forgotten)
    return (
      <Step title={t("guests.title")}>
        <p className="text-sm text-muted">
          {authority && p.checkIn.row.filing
            ? t("forgottenSent", { authority: AUTHORITY_NAMES[authority] })
            : t("forgotten")}
        </p>
      </Step>
    );
  if (authority === null) {
    const rows = Array.from({ length: coming }, (_, i) => {
      const known = people[i]?.person;
      return {
        // a name the booking knows has no id of its own yet
        id: known && UUID.test(known.id) ? known.id : Id.next(),
        firstName: known?.firstName ?? "",
        surname: known?.surname ?? "",
      };
    });
    return (
      <Step title={t("guests.title")}>
        <Why p={p} host={host} open />
        <NamesForm rows={rows} most={MOST_GUESTS} check={sp.check === "1"} />
      </Step>
    );
  }
  const alone = coming === 1 && !sp.list;
  const wanted = sp.guest ?? (alone ? (people[0]?.person.id ?? "new") : null);
  const state = people.find((x) => x.person.id === wanted) ?? null;
  if (state || (wanted === "new" && people.length < coming))
    return <OneGuest p={p} host={host} state={state} check={sp.check === "1"} />;

  // whoever booked is there by name before they have filled anything in
  const known = nextKnown(p.checkIn.row.stay.known, people) ?? null;
  const nameOf = (i: number): string =>
    personName(people[i]?.person ?? (i === people.length ? named(known) : null), i + 1, say);
  const open = people.find((x) => x.problems.length > 0);
  const next = open
    ? { href: here({ step: "guests", guest: open.person.id }), n: people.indexOf(open) }
    : people.length < coming
      ? { href: here({ step: "guests", guest: "new" }), n: people.length }
      : null;
  const count = (to: number, sign: string, label: string, off: boolean) => (
    <SubmitButton
      variant="secondary"
      name="coming"
      value={String(to)}
      disabled={off}
      aria-label={label}
      pendingLabel="…"
      className="size-11 p-0 text-lg"
      testId={to > coming ? "more-guests" : "fewer-guests"}
    >
      {sign}
    </SubmitButton>
  );
  return (
    <Step title={t("guests.title")}>
      <Why p={p} host={host} open={people.length === 0} />
      <form action={savePartyAction} className="flex flex-wrap items-center justify-between gap-3">
        <input type="hidden" name="step" value="guests" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{t("guests.count")}</p>
          <p className="text-[13px] text-muted">{t("guests.countHint")}</p>
        </div>
        <div className="flex items-center gap-3">
          {count(coming - 1, "−", t("guests.fewer"), coming <= Math.max(1, people.length))}
          <output
            className="min-w-6 text-center text-lg font-bold tabular-nums"
            data-testid="coming"
          >
            {coming}
          </output>
          {count(coming + 1, "+", t("guests.more"), coming >= MOST_GUESTS)}
        </div>
      </form>
      {authority === "alloggiati" && coming > 1 ? (
        <form action={savePartyAction} className="flex flex-col gap-2">
          <input type="hidden" name="step" value="guests" />
          <p className="text-sm font-semibold">{t("guests.party")}</p>
          <div className="flex flex-wrap gap-2">
            {(["family", "group"] as const).map((x) => (
              <button
                key={x}
                type="submit"
                name="party"
                value={x}
                aria-pressed={view.stay.party === x}
                className={cn(
                  "min-h-11 rounded-control border px-4 text-sm",
                  view.stay.party === x
                    ? "border-accent bg-selected font-semibold ring-1 ring-accent"
                    : "border-border-control hover:bg-surface-secondary",
                )}
              >
                {t(`guests.${x}`)}
              </button>
            ))}
          </div>
        </form>
      ) : null}
      <ul className="flex flex-col divide-y divide-border rounded-control border border-border">
        {Array.from({ length: coming }, (_, i) => {
          const x = people[i];
          const left = x?.problems.length ?? 0;
          return (
            <li key={x?.person.id ?? i}>
              <Link
                href={here({ step: "guests", guest: x?.person.id ?? "new" })}
                data-testid="guest-row"
                data-complete={x !== undefined && left === 0}
                className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5 hover:bg-surface-secondary"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">
                    <bdi>{nameOf(i)}</bdi>
                  </span>
                  <span
                    className={cn(
                      "flex items-center gap-1 text-[13px]",
                      x && left === 0
                        ? "text-success-soft-foreground"
                        : left > 0
                          ? "text-warning-soft-foreground"
                          : "text-muted",
                    )}
                  >
                    {x && left === 0 ? tick : null}
                    {!x
                      ? t("guests.empty")
                      : left > 0
                        ? t("guests.left", { n: left })
                        : t("guests.complete")}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold text-accent">
                  {x && left === 0 ? t("change") : t("fillIn")}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Link
          href={next?.href ?? afterwards(p.checkIn, "guests")}
          className={buttonClasses("primary", "lg")}
          data-testid="next-guest"
        >
          {next ? t("guests.fill", { name: nameOf(next.n) }) : t("continue")}
        </Link>
        <Link href="/guest" className={buttonClasses("ghost", "lg")}>
          {t("finishLater")}
        </Link>
      </div>
    </Step>
  );
}

/** Somebody the booking already names, who has not filled anything in yet. */
function nextKnown(
  known: readonly KnownGuest[],
  people: readonly PersonState[],
): KnownGuest | undefined {
  const plain = (x: Pick<KnownGuest, "firstName" | "surname">) =>
    `${x.firstName ?? ""} ${x.surname ?? ""}`.trim().toLowerCase();
  const there = new Set(people.map((s) => plain(s.person)));
  return known.find((k) => !there.has(plain(k)));
}

const named = (k: KnownGuest | null): Pick<StayPerson, "firstName" | "surname"> => ({
  firstName: k?.firstName ?? null,
  surname: k?.surname ?? null,
});

async function OneGuest({
  p,
  host,
  state,
  check,
}: {
  p: Portal;
  host: string;
  state: PersonState | null;
  check: boolean;
}) {
  const [t, locale, c] = await Promise.all([getTranslations("checkIn"), getLocale(), container()]);
  const say = t as unknown as SayCheckIn;
  const { view, row } = p.checkIn;
  const { people, coming } = view;
  const known = row.stay.known;
  const person = state?.person ?? personFrom(Id.next(), nextKnown(known, people));
  const n = (state ? people.indexOf(state) : people.length) + 1;
  const towns: Partial<Record<TownInput, readonly Town[]>> = {};
  for (const x of state?.problems ?? [])
    if (x.problem === "town")
      towns[x.field as TownInput] = await townChoices(person, x.field as TownInput);
  const others = coming > people.length || people.some((x) => x !== state && x.problems.length > 0);
  const name = personName(person, n, say);
  return (
    <Step
      title={name}
      above={
        coming > 1 ? (
          <p className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
            <span>{t("guests.nOf", { n, of: coming })}</span>
            <Link href={here({ step: "guests", list: true })} className={link}>
              {t("guests.all")}
            </Link>
          </p>
        ) : null
      }
    >
      <Why p={p} host={host} open={people.length === 0 && coming === 1} />
      <PersonForm
        // remounted with what has been saved, also when the answers were sent back
        key={c.sha256Hex(JSON.stringify([person, check])).slice(0, 16)}
        person={person}
        n={n}
        people={people.map((x) => x.person)}
        stay={view.stay}
        check={check}
        towns={towns}
        countries={countryNames(locale)}
        often={oftenFor(
          view.people.map((x) => x.person),
          known,
          countryOf(view.authority!),
        )}
        months={monthNames(locale)}
        last={!others && view.progress.steps.every((s) => s.done || s.step === "guests")}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-4 text-[13px] text-muted">
        {coming > 1 ? (
          <form action={removePersonAction} className="max-sm:w-full sm:-ms-3">
            <input type="hidden" name="step" value="guests" />
            <input type="hidden" name="id" value={state?.person.id ?? ""} />
            {state ? (
              <ConfirmSubmit
                variant="ghost"
                className="max-sm:w-full"
                title={t("guests.removeTitle", { name })}
                body={t("guests.removeBody")}
                confirmLabel={t("guests.removeConfirm")}
                cancelLabel={t("guests.removeCancel")}
                pendingLabel={t("saving")}
                testId="remove-guest"
              >
                {t("guests.notComing")}
              </ConfirmSubmit>
            ) : (
              <SubmitButton
                variant="ghost"
                size="sm"
                className="max-sm:w-full"
                testId="remove-guest"
              >
                {t("guests.notComing")}
              </SubmitButton>
            )}
          </form>
        ) : (
          <Link
            href={here({ step: "guests", list: true })}
            className={link}
            data-testid="not-alone"
          >
            {t("guests.notAlone")}
          </Link>
        )}
      </div>
    </Step>
  );
}

const countryLists = new Map<string, readonly CountryName[]>();
/** Every country by its name in the guest's language; the browser's own names could differ. */
function countryNames(locale: string): readonly CountryName[] {
  let list = countryLists.get(locale);
  if (!list) {
    const names = new Intl.DisplayNames([locale === "en" ? "en-GB" : locale], { type: "region" });
    const order = new Intl.Collator(locale);
    list = COUNTRIES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
      order.compare(a.name, b.name),
    );
    countryLists.set(locale, list);
  }
  return list;
}
const monthNames = (locale: string): string[] => {
  const name = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
  return Array.from({ length: 12 }, (_, i) => name.format(new Date(Date.UTC(2026, i, 1))));
};
/** The countries of the others, of the booking and of the listing. */
const oftenFor = (
  people: readonly StayPerson[],
  known: readonly KnownGuest[],
  home: string,
): string[] => [
  ...new Set(
    [
      ...people.map((x) => x.nationality),
      ...people.map((x) => x.residenceCountry),
      ...known.map((x) => x.residenceCountry ?? null),
      home,
    ].filter((x) => x !== null),
  ),
];

// ---- rules -----------------------------------------------------------------------------------

async function Rules({
  p,
  host,
  rules,
  signed,
  problem,
}: {
  p: Portal;
  host: string;
  rules: RulesForStay | null;
  signed: AgreementCopy | null;
  problem: string | undefined;
}) {
  const [t, locale] = await Promise.all([getTranslations("checkIn"), getLocale()]);
  const { view, settings } = p.checkIn;
  const done = view.progress.steps.some((s) => s.step === "rules" && s.done);
  if (done && signed)
    return (
      <Step title={t("rules.title")}>
        <p className="flex items-center gap-2 rounded-control bg-success-soft px-4 py-3 text-sm text-success-soft-foreground">
          {tick}
          {t("rules.signedOn", {
            name: signed.signer,
            when: localWhen(signed.signedAt, p.property.timezone, locale),
          })}
        </p>
        <RulesText text={signed.text} locale={signed.locale} />
        {signed.signature ? (
          <Signature
            path={signed.signature}
            label={t("rules.signatureOf", { name: signed.signer })}
          />
        ) : null}
        <Link
          href={afterwards(p.checkIn, "rules")}
          className={cn(buttonClasses("primary", "lg"), "self-start")}
        >
          {t("continue")}
        </Link>
      </Step>
    );
  if (!rules) return null;
  const languages = Object.keys(settings.rules.texts);
  const named = new Intl.DisplayNames([locale], { type: "language" });
  const head = view.people.find((x) => x.head)?.person ?? p.checkIn.row.stay.known[0];
  return (
    <Step title={t("rules.title")}>
      {view.signedBefore ? <Alert tone="warning">{t("rules.newDates")}</Alert> : null}
      <p className="text-[13px] leading-relaxed text-muted">{t("rules.intro", { host })}</p>
      {languages.length > 1 ? (
        <nav aria-label={t("rules.languages")} className="flex flex-wrap gap-2 text-[13px]">
          {languages.map((l) => (
            <Link
              key={l}
              href={`${here({ step: "rules" })}&language=${l}`}
              lang={l}
              aria-current={l === rules.locale ? "true" : undefined}
              className={cn(
                "inline-flex min-h-9 items-center rounded-full border px-3",
                l === rules.locale
                  ? "border-accent bg-selected font-semibold"
                  : "border-border-control hover:bg-surface-secondary",
              )}
            >
              {new Intl.DisplayNames([l], { type: "language" }).of(l) ?? named.of(l) ?? l}
            </Link>
          ))}
        </nav>
      ) : null}
      <RulesText text={rules.text} locale={rules.locale} />
      <RulesForm
        key={rules.hash}
        language={rules.locale}
        hash={rules.hash}
        signer={[head?.firstName, head?.surname].filter(Boolean).join(" ")}
        draw={settings.rules.draw}
        problem={problem === "not_signed"}
      />
    </Step>
  );
}

// ---- done ------------------------------------------------------------------------------------

async function Done({
  p,
  host,
  signed,
  today,
}: {
  p: Portal;
  host: string;
  signed: AgreementCopy | null;
  today: string;
}) {
  const [t, locale] = await Promise.all([getTranslations("checkIn"), getLocale()]);
  const say = t as unknown as SayCheckIn;
  const { view, row } = p.checkIn;
  const { access } = p;
  const time = row.stay.arrivalTime?.slice(0, 5) ?? null;
  const checkInTime = clock(p.property.checkInTime);
  const tooEarly = time !== null && time < checkInTime && daysFrom(today, p.arrivalDate) >= 0;
  const early = p.offers.some((o) => o.kind === "early_check_in" && o.state === "open");
  const step = (s: CheckInStep, value: React.ReactNode, act: string) => (
    <div key={s} className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <dt className="text-[13px] text-muted">{stepLabel(s, say)}</dt>
        <dd className="text-sm font-medium">{value}</dd>
      </div>
      <Link
        href={here({ step: s, ...(s === "guests" ? { list: true } : {}) })}
        className="shrink-0 py-1 text-[13px] font-semibold text-accent hover:underline"
        aria-label={`${act}: ${stepLabel(s, say)}`}
      >
        {act}
      </Link>
    </div>
  );
  return (
    <section
      className="flex flex-col gap-5 rounded-2xl border border-border bg-surface p-5 sm:p-7"
      data-testid="check-in-done"
    >
      <div className="flex items-start gap-3 rounded-control bg-success-soft px-4 py-3 text-success-soft-foreground">
        <span className="mt-0.5">{tick}</span>
        <div className="text-sm">
          <p className="font-semibold">{t("done.all")}</p>
          <p className="mt-0.5">
            {access.state === "revealed"
              ? t("done.codeNow")
              : access.state === "hidden"
                ? t("done.codeFrom", {
                    when: localWhen(access.opensAt, p.property.timezone, locale),
                  })
                : t("done.codeNone", { host })}
          </p>
        </div>
      </div>
      {tooEarly ? (
        <Alert tone="warning">
          {t("done.tooEarly", { time, from: checkInTime })}{" "}
          <Link href={early ? "/guest#offer-early_check_in" : "/guest#messages"} className={link}>
            {early ? t("arrival.early") : t("done.write", { host })}
          </Link>
        </Alert>
      ) : null}
      <dl className="divide-y divide-border border-y border-border">
        {view.progress.steps.map(({ step: s }) =>
          s === "arrival"
            ? step(s, time ? t("done.arrive", { time }) : t("arrival.unknownYet"), t("change"))
            : s === "guests"
              ? step(
                  s,
                  view.forgotten ? (
                    t("done.deleted")
                  ) : (
                    <bdi>
                      {view.people
                        .map((x, i) => personName(x.person, i + 1, say))
                        .join(say("comma"))}
                    </bdi>
                  ),
                  view.forgotten ? t("read") : t("change"),
                )
              : step(
                  s,
                  signed
                    ? t("rules.signedOn", {
                        name: signed.signer,
                        when: localWhen(signed.signedAt, p.property.timezone, locale),
                      })
                    : null,
                  t("read"),
                ),
        )}
      </dl>
      {view.authority && !view.forgotten ? (
        <p className="text-[13px] leading-relaxed text-muted">
          {t("why.sees", { host })} {t(`why.kept_${view.authority}`)}
        </p>
      ) : null}
      <Link
        href="/guest"
        className={cn(buttonClasses("primary", "lg"), "self-start max-sm:w-full")}
      >
        {t("back")}
      </Link>
    </section>
  );
}
