import { cache } from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Money, nobodyCame } from "@pms/core";
import { Changes } from "@/components/changes";
import { ClientMessages } from "@/components/client-messages";
import Link from "@/components/link";
import { Alert, Card, Description, LinkButton, PageHeader, Stat } from "@/components/ui";
import { channelLabel, commas, dateThere, dayMonthNear, figure, money } from "@/lib/format";
import { guard } from "@/server/guard";
import type { GuestStayLine } from "@/server/guests";
import { ChannelDot } from "../../words";
import { loadGuest } from "../guests.actions";
import { SameGuests } from "../same";
import { asSide, cameOf, fromWords, nameOf, worthWords } from "../words";
import { Barred } from "./barred";
import { BarGuest, GuestNews, ReachGuest } from "./forms";
import { GuestNotes } from "./notes";
import type { GuestPart } from "./part";
import { Parted } from "./parted";
import { Stays } from "./stays";
import { GuestReviews, GuestTalks } from "./written";

/** One load per request, for the title and the page. */
const guest = cache((id: string) => guard(() => loadGuest(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const [t, v] = [await getTranslations("guests"), await guest((await params).id)];
  return { title: `${nameOf(v.guest, t)} · ${t("one.kind")}` };
}

/** What of the texts the parts of this page that work in the browser read. */
const TEXTS = [
  ...["same", "search", "searchGo", "none", "split", "bar", "reach", "notes"].map(
    (part) => `guests.${part}`,
  ),
  "perPlace",
];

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
  const [{ id }, { parted }, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("guests"),
    getLocale(),
  ]);
  const v = await guest(id);
  if (v.guest.id !== id) redirect(`/reservations/guests/${v.guest.id}`);
  const on = (iso: string) =>
    dayMonthNear(iso.length > 10 ? dateThere(iso, v.zone) : iso, v.today, locale);
  const part: GuestPart = { v, t, locale, on };
  const name = nameOf(v.guest, t);
  const head = {
    title: <bdi>{name}</bdi>,
    crumb: [{ href: "/reservations/guests", label: t("title") }, { label: name }],
    tabs: false,
  };
  if (v.erasedAt)
    return (
      <div className="flex flex-col gap-5">
        <PageHeader {...head} />
        <Alert tone="info" live={false} data-testid="guest-is-erased">
          {t("one.erased", { date: on(v.erasedAt) })}
        </Alert>
        <Stays {...part} />
      </div>
    );
  const { first } = v.guest.figures;
  const about = [fromWords(v.guest, t, locale), first && t("one.since", { date: on(first) })];
  const [talk] = v.talks ?? [];
  return (
    <ClientMessages namespaces={TEXTS}>
      <Changes>
        <div className="flex flex-col gap-5">
          <PageHeader
            {...head}
            description={about.filter(Boolean).join(" · ")}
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
          {parted && v.can.change ? <Parted here={v.guest.id} theirs={parted} /> : null}
          {v.barring ? <Barred {...part} barring={v.barring} /> : null}
          <Figures {...part} />
          <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:items-start xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
            <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
              <Stays {...part} className="max-lg:order-3" />
              <Notes {...part} className="max-lg:order-4" />
              <GuestReviews {...part} className="max-lg:order-5" />
              <GuestTalks {...part} className="max-lg:order-6" />
            </div>
            <div className="flex min-w-0 flex-col gap-5 max-lg:contents">
              <Same {...part} className="max-lg:order-1" />
              <Reach {...part} className="max-lg:order-2" />
              {v.can.change && !v.barring ? (
                <Card title={t("bar.title")} className="max-lg:order-7">
                  <p className="mb-3 text-sm text-muted">{t("bar.lead")}</p>
                  <BarGuest id={v.guest.id} />
                </Card>
              ) : null}
              <TheirData {...part} className="max-lg:order-8" />
            </div>
          </div>
        </div>
      </Changes>
    </ClientMessages>
  );
}

/** A stay that happened, happens or will. */
const comes = (s: GuestStayLine) => s.status !== "cancelled" && !nobodyCame(s.stayStates);

/** What a stay of theirs is worth on average, to the currency's own whole unit. */
function perStay(totalMinor: number, stays: number, currency: string): number {
  const unit = 10 ** Money.exponent(currency);
  return Math.round(totalMinor / stays / unit) * unit;
}

/** The four figures somebody wants before they pick up the phone. */
function Figures({ v, t, locale, on }: GuestPart) {
  const { figures: f, rating, properties } = v.guest;
  const [first] = f.value;
  const each =
    first && f.value.length === 1 && f.stays > 1
      ? t("one.each", {
          amount: money(
            perStay(first.amountMinor, f.stays, first.currency),
            first.currency,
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
        value={figure(f.stays, locale)}
        hint={cameOf(f, t)}
        testId="guest-stays"
      />
      <Stat label={t("col.worth")} value={worthWords(f, locale)} hint={each} testId="guest-worth" />
      <Stat {...when} hint={commas(properties.slice(0, 3), locale)} testId="guest-when" />
      <Stat
        label={t("col.via")}
        value={
          <span className="flex flex-wrap gap-x-4 gap-y-1 font-sans text-sm leading-snug font-semibold tracking-normal">
            {f.channels.length === 0 ? "—" : null}
            {f.channels.map((c) => (
              <ChannelDot key={c} otaName={c}>
                {channelLabel(c, t("direct"))}
              </ChannelDot>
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

function Notes({ v, t, on, className }: GuestPart) {
  return (
    <GuestNotes
      id={v.guest.id}
      can={v.can.note}
      notes={v.notes.map(({ id, guestId, text, author, at, stay }) => ({
        ...{ id, guestId, text, author, when: on(at) },
        about: stay && {
          words: t("notes.onStay", { place: stay.propertyTitle, date: on(stay.arrivalDate) }),
          href: `/reservations/${stay.bookingId}`,
        },
      }))}
      {...(className ? { className } : {})}
    />
  );
}

/** Who may be this person as well. It is there for as long as it holds a question. */
function Same({ v, t, locale, className }: GuestPart) {
  if (!v.can.change) return null;
  const me = asSide(v.guest, v.today, t, locale);
  return (
    <SameGuests
      title={t("same.maybe")}
      pairs={v.maybe.map((m) => ({
        one: me,
        other: asSide(m.guest, v.today, t, locale),
        by: t(`same.by.${m.by}`),
      }))}
      {...(className ? { className } : {})}
    />
  );
}

/** How to reach them, and whether they want to hear from us. */
function Reach({ v, t, on, className }: GuestPart) {
  const { hasEmail, hasPhone } = v.guest;
  const { agreedOn, refusedOn } = v.news;
  const refused = refusedOn !== null && (agreedOn === null || refusedOn >= agreedOn);
  const news = refused
    ? t("reach.refused", { date: on(refusedOn) })
    : agreedOn
      ? t("reach.agreed", { date: on(agreedOn) })
      : t("reach.neverAsked");
  return (
    <Card title={t("reach.title")} className={className} data-testid="reach-guest">
      <div className="text-sm">
        {v.can.contact ? (
          <ReachGuest id={v.guest.id} />
        ) : (
          <p className="text-muted">{t(hasEmail || hasPhone ? "reach.onFile" : "reach.nothing")}</p>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/70 pt-3">
          <span className="min-w-0 flex-1 basis-40" data-testid="guest-news">
            {news}
            {agreedOn && !refused && !hasEmail ? (
              <Description className="mt-0.5">{t("reach.noAddress")}</Description>
            ) : null}
          </span>
          {v.can.change && (refused || agreedOn) ? (
            <GuestNews id={v.guest.id} refused={refused} />
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** What a guest may ask for (spec 13 §13.3), and until when they are kept. */
function TheirData({ v, t, on, className }: GuestPart) {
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
    <Card title={t("data.title")} className={className} data-testid="guest-data">
      <p className="text-sm text-muted">
        {how}{" "}
        {kept === null && !v.barring && v.can.erase ? (
          <Link
            href="/settings/organization#guest-data"
            className="font-semibold text-accent hover:underline"
          >
            {t("data.decide")}
          </Link>
        ) : null}
      </p>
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
