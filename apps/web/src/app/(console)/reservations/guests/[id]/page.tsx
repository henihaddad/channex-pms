import { cache } from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Money, nobodyCame } from "@pms/core";
import Link from "@/components/link";
import {
  Alert,
  Card,
  Description,
  LinkButton,
  PageHeader,
  Stat,
  SubmitButton,
} from "@/components/ui";
import { dayMonthYearInText, dayThere, dotted, instant, money } from "@/lib/format";
import { guard } from "@/server/guard";
import type { GuestStayLine } from "@/server/guests";
import { ChannelDot } from "../../words";
import { guestNewsAction, loadGuest } from "../guests.actions";
import { SameGuests } from "../same";
import { asSide, cameOf, fromWords, nameOf, worthWords } from "../words";
import { Barred } from "./barred";
import { BarForm, ReachGuest } from "./forms";
import { barWords, sameWords, type GuestPart } from "./part";
import { Stays } from "./stays";
import { GuestNotes, GuestReviews, GuestTalks } from "./written";

/** One load per request, for the title and the page. */
const guest = cache((id: string) => guard(() => loadGuest(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const [t, v] = [await getTranslations("guests"), await guest((await params).id)];
  return { title: `${nameOf(v.guest, t)} · ${t("one.kind")}` };
}

/**
 * One guest (spec 08 §8.12; persona: `property_manager`, `reservations_agent`): every stay they
 * booked with whichever channel, what was written about them, how to reach them, and whether they are
 * wanted back. A row that was joined to somebody opens that person.
 */
export default async function GuestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, said, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("guests"),
    getLocale(),
  ]);
  const v = await guest(id);
  if (v.guest.id !== id) redirect(`/reservations/guests/${v.guest.id}`);
  const on = (iso: string) =>
    dayMonthYearInText(iso.length > 10 ? dayThere(instant(iso), v.timezone) : iso, v.today, locale);
  const part: GuestPart = { v, t, locale, on };
  const name = nameOf(v.guest, t);
  const head = {
    crumb: [{ href: "/reservations/guests", label: t("title") }, { label: name }],
    tabs: false,
  };
  if (v.erasedAt)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader {...head} title={name} />
        <Alert tone="default" live={false} data-testid="guest-is-erased">
          {t("one.erased", { date: on(v.erasedAt) })}
        </Alert>
        <Stays {...part} />
      </div>
    );
  const [talk] = v.talks ?? [];
  const { figures: f } = v.guest;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        {...head}
        title={<bdi>{name}</bdi>}
        description={
          dotted(
            locale,
            fromWords(v.guest, t, locale),
            f.first && t("one.since", { date: on(f.first) }),
          ) || undefined
        }
        actions={
          <>
            {talk ? (
              <LinkButton href={`/inbox?view=all&thread=${talk.threadId}`}>
                {t("one.openTalk")}
              </LinkButton>
            ) : null}
            {v.can.book ? (
              <LinkButton
                href={`/reservations/new?guestId=${v.guest.id}`}
                variant={v.barring ? "secondary" : "primary"}
                data-testid="book-guest"
              >
                {t("one.book")}
              </LinkButton>
            ) : null}
          </>
        }
      />
      <Parted {...part} theirs={said.parted} />
      {v.barring ? <Barred {...part} barring={v.barring} /> : null}
      <Figures {...part} />
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:items-start xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
          <Stays {...part} className="max-lg:order-3" />
          <GuestNotes {...part} className="max-lg:order-4" />
          <GuestReviews {...part} className="max-lg:order-5" />
          <GuestTalks {...part} className="max-lg:order-6" />
        </div>
        <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
          <Same {...part} />
          <Reach {...part} />
          {v.can.change && !v.barring ? (
            <Card title={t("bar.title")} description={t("bar.lead")} className="max-lg:order-7">
              <details>
                <summary
                  className="cursor-pointer text-sm font-semibold text-danger"
                  data-testid="open-bar"
                >
                  {t("bar.open")}
                </summary>
                <div className="mt-3">
                  <BarForm id={v.guest.id} words={barWords(t)} />
                </div>
              </details>
            </Card>
          ) : null}
          <TheirData {...part} />
        </div>
      </div>
    </div>
  );
}

/** Said once, on the page somebody lands on after stays have left it. */
function Parted({ t, theirs }: GuestPart & { theirs: string | undefined }) {
  if (!theirs || !/^[0-9a-f-]{36}$/.test(theirs)) return null;
  return (
    <Alert tone="success" data-testid="guest-parted">
      {t("split.done")}{" "}
      <Link href={`/reservations/guests/${theirs}`} className="font-semibold underline">
        {t("split.see")}
      </Link>
    </Alert>
  );
}

/** The four figures somebody wants before they pick up the phone. */
function Figures({ v, t, locale, on }: GuestPart) {
  const { figures: f, rating, properties } = v.guest;
  const [first] = f.value;
  const each =
    f.value.length === 1 && f.stays > 1
      ? t("one.each", {
          amount: money(
            perStay(first!.amountMinor, f.stays, first!.currency),
            first!.currency,
            locale,
          ),
        })
      : undefined;
  const now = v.stays.find(
    (s) => comes(s) && s.arrivalDate <= v.today && s.departureDate > v.today,
  );
  const when = now
    ? { label: t("one.until"), value: on(now.departureDate) }
    : f.next
      ? { label: t("one.arrives"), value: on(f.next) }
      : { label: t("one.last"), value: f.left ? on(f.left) : t("one.notYet") };
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="guest-figures">
      <Stat
        label={t("col.stays")}
        value={t("number", { n: f.stays })}
        hint={cameOf(f, t, locale)}
        testId="guest-stays"
      />
      <Stat label={t("col.worth")} value={worthWords(f, locale)} hint={each} testId="guest-worth" />
      <Stat {...when} hint={properties.slice(0, 3).join(", ")} testId="guest-when" />
      <Stat
        label={t("col.via")}
        value={
          <span className="flex flex-wrap gap-x-4 gap-y-1 font-sans text-sm leading-snug font-semibold tracking-normal">
            {f.channels.length === 0 ? "—" : null}
            {f.channels.map((c) => (
              <ChannelDot key={c} otaName={c} direct={t("direct")} />
            ))}
          </span>
        }
        hint={
          f.directAfterChannel
            ? t("one.directSince")
            : rating !== null
              ? t("one.rating", { rating: rating / 2 })
              : undefined
        }
      />
    </div>
  );
}

/** A stay that happened, happens or will. */
const comes = (s: GuestStayLine) => s.status !== "cancelled" && !nobodyCame(s.stayStates);

/** What a stay of theirs is worth on average, to the currency's own whole unit. */
function perStay(totalMinor: number, stays: number, currency: string): number {
  const unit = 10 ** Money.exponent(currency);
  return Math.round(totalMinor / stays / unit) * unit;
}

/** Who may be this person as well. It is there for as long as it holds a question or an answer. */
function Same({ v, t, locale }: GuestPart) {
  if (!v.can.change) return null;
  const me = asSide(v.guest, v.today, t, locale);
  return (
    <Card
      title={t("same.maybe")}
      className="max-lg:order-1 has-[[data-testid=same-guests]:empty]:hidden"
      data-testid="same-card"
    >
      <SameGuests
        pairs={v.maybe.map((m) => ({
          one: me,
          other: asSide(m.guest, v.today, t, locale),
          by: t(`same.by.${m.by}`),
        }))}
        words={sameWords(t)}
      />
    </Card>
  );
}

/** How to reach them, and whether they want to hear from us. */
function Reach({ v, t, on }: GuestPart) {
  const { hasEmail, hasPhone } = v.guest;
  const { agreedOn, refusedOn } = v.news;
  const refused = refusedOn !== null && (agreedOn === null || refusedOn >= agreedOn);
  const news = refused
    ? t("reach.refused", { date: on(refusedOn) })
    : agreedOn
      ? t("reach.agreed", { date: on(agreedOn) })
      : t("reach.neverAsked");
  return (
    <Card title={t("reach.title")} className="max-lg:order-2" data-testid="reach-guest">
      {v.can.contact ? (
        <ReachGuest
          id={v.guest.id}
          words={{
            show: t("reach.show"),
            showing: t("reach.showing"),
            none: t("reach.none"),
            lent: t("reach.lent"),
          }}
        />
      ) : (
        <p className="text-sm text-muted">
          {t(hasEmail || hasPhone ? "reach.onFile" : "reach.nothing")}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/70 pt-3 text-sm">
        <span className="min-w-0" data-testid="guest-news">
          {news}
          {agreedOn && !refused && !hasEmail ? (
            <Description className="mt-0.5">{t("reach.noAddress")}</Description>
          ) : null}
        </span>
        {v.can.change && (refused || agreedOn) ? (
          <form action={guestNewsAction}>
            <input type="hidden" name="guestId" value={v.guest.id} />
            <input type="hidden" name="news" value={refused ? "again" : "stop"} />
            <SubmitButton variant="secondary" size="sm" testId="change-news">
              {t(refused ? "reach.again" : "reach.stop")}
            </SubmitButton>
          </form>
        ) : null}
      </div>
    </Card>
  );
}

/** What a guest may ask for (spec 13 §13.3), and until when they are kept. */
function TheirData({ v, t, on }: GuestPart) {
  const { guests: kept, until } = v.kept;
  const how = v.barring
    ? t("data.whileBarred")
    : until && until > v.today
      ? t("data.until", { date: on(until) })
      : until
        ? t("data.tonight")
        : t(kept === "never" ? "data.byHand" : "data.undecided");
  const link = `/reservations/guests/${v.guest.id}`;
  return (
    <Card title={t("data.title")} className="max-lg:order-8" data-testid="guest-data">
      <p className="text-sm text-muted">{how}</p>
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {v.can.copy ? (
          <LinkButton href={`${link}/copy`} size="sm" data-testid="copy-guest">
            {t("data.copy")}
          </LinkButton>
        ) : null}
        {v.can.erase ? (
          <LinkButton href={`${link}/erase`} size="sm" variant="danger" data-testid="erase-guest">
            {t("data.erase")}
          </LinkButton>
        ) : null}
      </div>
      {v.can.erase ? null : <Description className="mt-2">{t("data.whoErases")}</Description>}
    </Card>
  );
}
