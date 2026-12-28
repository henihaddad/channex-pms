import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { siteChannel } from "@pms/core";
import { agoText, type SayLinks } from "@/components/calendar-link-text";
import { May } from "@/components/doors";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { Alert, Card, Chip, cn, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { channelColour, channelName } from "@/lib/channels";
import { dateThere, dayMonth, money, nightsBetween, stay } from "@/lib/format";
import type { DoubleCase, DoubleParty, Kept, Place, WayOut } from "@/server/double-bookings";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../auto-refresh";
import { Act } from "./act";
import { CopyLetter } from "./copy-letter";
import { loadDoubleBookings } from "./double-bookings.actions";

export async function generateMetadata() {
  const t = await getTranslations("doubleBookings");
  return { title: t("title") };
}

/**
 * Two stays, one bed (spec 08 §8.11a; persona: the owner-operator, on the worst morning of the
 * year). Who came last is said first, then where else they could sleep, then the words for the
 * letter nobody likes to write. Every step can be taken back until the guest has said yes.
 */
export default async function DoubleBookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadDoubleBookings({ move: sp.move ?? null })),
    getTranslations("doubleBookings"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <div className="flex flex-col gap-5" data-testid="double-bookings">
      <PageHeader title={t("title")} description={t("lead")} />
      <NextIntlClientProvider
        locale={locale}
        messages={{ doubleBookings: messages.doubleBookings }}
      >
        {view.cases.length === 0 ? (
          <Card>
            <EmptyState
              title={t("none.title")}
              description={<span className="block max-w-[640px]">{t("none.body")}</span>}
              action={<LinkButton href="/channels/calendars">{t("none.links")}</LinkButton>}
              data-testid="no-double-bookings"
            />
          </Card>
        ) : (
          view.cases.map((c) => <Case key={c.key} c={c} />)
        )}
        {view.stillKept.length > 0 ? <StillKept rows={view.stillKept} /> : null}
      </NextIntlClientProvider>
      <AutoRefresh everyMs={60_000} active={view.cases.length > 0} />
    </div>
  );
}

/** Rooms of a hotel fill up: the ones who came long before are a number, not a wall of cards. */
const SHOWN = 4;

async function Case({ c }: { c: DoubleCase }) {
  const [t, locale] = await Promise.all([getTranslations("doubleBookings"), getLocale()]);
  const hidden = Math.max(0, c.parties.length - SHOWN);
  const parties = c.parties.slice(hidden);
  const movers = new Set(c.ways.map((w) => w.partyId));
  const twin = c.parties.find((p) => p.maybeSame && p.calendar);
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <bdi>{c.title}</bdi>
          <Chip size="sm" color={c.left ? "default" : "danger"}>
            {c.left ? t("leave.done") : t("missing", { n: c.missing })}
          </Chip>
        </span>
      }
      description={<Dots parts={[stay(c.from, c.to, locale), t("nights", { n: c.nights })]} />}
      className="flex flex-col gap-5"
      data-testid="double-case"
    >
      {hidden > 0 ? (
        <p className="-mb-2 text-sm text-muted">{t("party.others", { n: hidden })}</p>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        {parties.map((p) => (
          <Party
            key={p.id}
            p={p}
            at={c}
            moving={movers.has(p.id)}
            choice={c.parties.filter((x) => x.kind !== "block").length > 1}
          />
        ))}
      </div>
      {c.ways.map((w) => (
        <Way key={w.partyId} w={w} p={c.parties.find((p) => p.id === w.partyId)!} />
      ))}
      {c.keptToo.map(({ partyId, kept }) => {
        const p = c.parties.find((x) => x.id === partyId)!;
        return <KeptPlace key={kept.blockId} k={kept} p={p} guest={who(p, t)} />;
      })}
      <div className="flex flex-col gap-4 border-t border-border pt-4 sm:flex-row sm:gap-8">
        {twin ? (
          <May do="booking:modify">
            {" "}
            <Aside
              hint={t("same.hint", {
                guest: twin.maybeSame!.guest || t("aGuest"),
                site: twin.calendar!.name,
              })}
            >
              <Act
                act="same"
                input={{
                  propertyId: twin.calendar!.propertyId,
                  entryId: twin.id,
                  bookingId: twin.maybeSame!.bookingId,
                }}
                testId="same-guest"
              >
                {t("same.button")}
              </Act>
            </Aside>
          </May>
        ) : null}
        {c.left ? null : (
          <Aside hint={t("leave.hint")}>
            <Act act="leave" input={{ key: c.key }} testId="leave-as-is">
              {t("leave.button")}
            </Act>
          </Aside>
        )}
      </div>
    </Card>
  );
}

const Aside = ({ children, hint }: { children: ReactNode; hint: string }) => (
  <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
    {children}
    <p className="text-xs text-muted">{hint}</p>
  </div>
);

type Say = Awaited<ReturnType<typeof getTranslations<"doubleBookings">>>;

/** "Rafael Sousa", or "the guest from Vrbo" when only Vrbo knows who it is. */
const who = (p: DoubleParty, t: Say): string =>
  p.calendar ? t("guestFrom", { site: p.calendar.name }) : p.booking?.guest || t("aGuest");

/** "Booked 4 min ago" for what just happened, "Booked on 3 Nov" for the rest. */
function whenText(p: DoubleParty, timeZone: string, t: Say, locale: string): string {
  const now = new Date();
  const key = p.kind === "booking" ? "booked" : p.kind === "calendar" ? "seen" : "closed";
  return now.getTime() - Date.parse(p.at) < 36 * 3_600_000
    ? t(`party.${key}Ago`, { ago: agoText(p.at, now, locale, t as unknown as SayLinks) })
    : t(`party.${key}On`, { date: dayMonth(dateThere(p.at, timeZone), locale) });
}

async function Party({
  p,
  at,
  moving,
  choice,
}: {
  p: DoubleParty;
  /** The home that both of them want. */
  at: Pick<DoubleCase, "title" | "timezone">;
  moving: boolean;
  /** More than one guest: it is the host's to say who moves. */
  choice: boolean;
}) {
  const [t, reason, locale] = await Promise.all([
    getTranslations("doubleBookings"),
    getTranslations("operations.blockReason"),
    getLocale(),
  ]);
  const b = p.booking;
  const channel = b
    ? { name: channelName(b.otaName), colour: channelColour(b.otaName) }
    : p.calendar
      ? {
          name: t("party.calendar", { site: p.calendar.name }),
          colour: channelColour(siteChannel(p.calendar.site) ?? "other"),
        }
      : null;
  const href = b
    ? `/reservations/${b.id}`
    : p.calendar
      ? `/channels/calendars/${p.calendar.linkId}`
      : "/operations/blocks";
  const name = b
    ? b.guest || t("aGuest")
    : p.calendar
      ? p.calendar.summary || t("guestFrom", { site: p.calendar.name })
      : reason.has(p.closed!.reason as "maintenance")
        ? reason(p.closed!.reason as "maintenance")
        : t("party.closed");
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-control border p-4 text-sm",
        moving ? "border-accent bg-selected" : "border-border",
      )}
      data-testid="double-party"
      data-kind={p.kind}
      data-last={p.last}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-muted">
          {channel ? (
            <>
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: channel.colour }}
              />
              <bdi className="truncate">{channel.name}</bdi>
            </>
          ) : (
            t("party.closed")
          )}
        </span>
        {p.last ? (
          <Chip size="sm" color="warning">
            {t("party.cameLast")}
          </Chip>
        ) : null}
      </div>
      <Link href={href} className="truncate text-base font-bold hover:underline">
        <bdi>{name}</bdi>
      </Link>
      <p>
        <Dots parts={[stay(p.from, p.to, locale), t("nights", { n: p.nights })]} />
      </p>
      <p className="text-muted">
        <Dots
          parts={[
            p.listing === at.title ? null : p.listing,
            b && b.adults + b.children > 0 ? t("guests", { n: b.adults + b.children }) : null,
            b?.paidMinor != null ? money(b.paidMinor, b.currency, locale) : null,
            whenText(p, at.timezone, t, locale),
          ]}
        />
      </p>
      {choice && !moving && p.kind !== "block" ? (
        <Link
          href={`/reservations/double-bookings?move=${p.id}`}
          scroll={false}
          className="mt-1 self-start font-semibold text-accent hover:underline"
          data-testid="move-instead"
        >
          {t("party.instead")}
        </Link>
      ) : null}
    </div>
  );
}

/** The way out for one guest: another home, kept free first, then the letter, then the change. */
async function Way({ w, p }: { w: WayOut; p: DoubleParty }) {
  const t = await getTranslations("doubleBookings");
  const guest = who(p, t);
  const b = p.booking;
  if (w.moved)
    return (
      <Alert
        tone="success"
        live={false}
        title={t("way.movedTitle", { guest, title: w.moved.title })}
        data-testid="way-moved"
      >
        <p>
          {b?.ours ? t("way.movedOurs") : t("way.channel", { channel: channelName(b?.otaName) })}
        </p>
        {b?.ours ? (
          <May do="booking:cancel">
            {" "}
            <div className="mt-2">
              <Act
                act="end"
                input={{ propertyId: b.propertyId, claimId: p.id, bookingId: b.id }}
                variant="danger"
                pending={t("way.ending")}
                confirm={{
                  title: t("way.endAsk", { guest, title: p.listing }),
                  body: t("way.endBody"),
                  yes: t("way.endConfirm"),
                  no: t("way.endKeep"),
                }}
                testId="end-here"
              >
                {t("way.end")}
              </Act>
            </div>
          </May>
        ) : null}
      </Alert>
    );
  return (
    <section className="flex flex-col gap-4" data-testid="way-out">
      {w.kept.map((k) => (
        <KeptPlace key={k.blockId} k={k} p={p} guest={guest} />
      ))}
      {w.kept.length > 0 ? null : (
        <div>
          <h3 className="font-bold">{t("way.title", { guest })}</h3>
          <p className="mt-0.5 text-sm text-muted">
            {w.places.length > 0 ? (
              <May do="block:manage" otherwise={t("way.introRead")}>
                {t("way.intro")}
              </May>
            ) : b ? (
              t("way.noneFor", { n: Math.max(1, b.adults + b.children) })
            ) : (
              t("way.none")
            )}
          </p>
          {w.places.length > 0 ? (
            <ul className="mt-2 divide-y divide-border">
              {w.places.map((x) => (
                <PlaceRow key={x.roomTypeId} x={x} p={p} />
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {w.letter ? (
        <div>
          <h3 className="font-bold">{t("way.letterTitle", { site: p.calendar!.name })}</h3>
          <p className="mt-0.5 mb-3 text-sm text-muted">
            {w.kept.length === 0 && w.places.length > 0 ? (
              <May do="block:manage" otherwise={t("way.letterBody")}>
                {t("way.letterBodyKeep")}
              </May>
            ) : (
              t("way.letterBody")
            )}
          </p>
          <CopyLetter text={w.letter} copy={t("way.copy")} copied={t("way.copied")} />
        </div>
      ) : null}
      {b && w.kept.length === 0 ? (
        <Act
          act="write"
          input={{ propertyId: b.propertyId, bookingId: b.id, offer: null }}
          testId="write-dates"
        >
          {t("way.writeDates", { guest })}
        </Act>
      ) : null}
    </section>
  );
}

async function PlaceRow({ x, p }: { x: Place; p: DoubleParty }) {
  const [t, locale] = await Promise.all([getTranslations("doubleBookings"), getLocale()]);
  const near =
    x.near === "same_house"
      ? t("way.sameHouse")
      : x.city
        ? t(x.near === "same_town" ? "way.sameTown" : "way.in", { city: x.city })
        : null;
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
      data-testid="free-home"
    >
      <div className="min-w-0 flex-1 basis-64 text-sm">
        <p className="truncate font-semibold">
          <bdi>{x.title}</bdi>
        </p>
        <p className="text-muted">
          <Dots
            parts={[
              near,
              x.booked === null
                ? t("way.sleeps", { n: x.sleeps })
                : t("way.smaller", { n: x.sleeps, booked: x.booked }),
              x.priceMinor === null
                ? null
                : t("way.price", { price: money(x.priceMinor, x.currency, locale) }),
              difference(x, p, t, locale),
            ]}
          />
        </p>
      </div>
      <Act
        act="keep"
        input={{ propertyId: x.propertyId, claimId: p.id, roomTypeId: x.roomTypeId }}
        pending={t("way.keeping")}
        variant="primary"
        testId="keep-free"
      >
        {t("way.keep")}
      </Act>
    </li>
  );
}

/** What the change is worth, against what the guest pays now. */
function difference(x: Place, p: DoubleParty, t: Say, locale: string): string | null {
  const paid = p.booking?.paidMinor;
  if (x.priceMinor === null || paid == null || p.booking?.currency !== x.currency) return null;
  const diff = x.priceMinor - paid;
  if (diff === 0) return t("way.samePrice");
  return t(diff > 0 ? "way.more" : "way.less", {
    diff: money(Math.abs(diff), x.currency, locale),
  });
}

async function KeptPlace({ k, p, guest }: { k: Kept; p: DoubleParty; guest: string }) {
  const [t, locale] = await Promise.all([getTranslations("doubleBookings"), getLocale()]);
  const b = p.booking;
  const book = b
    ? `/reservations/new?${new URLSearchParams({
        propertyId: k.propertyId,
        roomTypeId: k.roomTypeId,
        arrivalDate: k.from,
        departureDate: k.to,
        guest: b.guest,
        adults: String(Math.max(1, b.adults)),
        children: String(b.children),
        kept: k.blockId,
        ...(b.paidMinor === null ? {} : { total: String(b.paidMinor) }),
      }).toString()}`
    : null;
  return (
    <div
      className="flex flex-col gap-3 rounded-control border border-success/40 bg-success-soft/40 p-4 text-sm"
      data-testid="kept-home"
    >
      <div>
        <h3 className="text-base font-bold">{t("way.keptTitle", { title: k.title, guest })}</h3>
        <p className="mt-0.5">
          {t("way.keptBody", {
            stay: `${stay(k.from, k.to, locale)} · ${t("nights", { n: nightsBetween(k.from, k.to) })}`,
          })}
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {b ? (
          <Act
            act="write"
            input={{ propertyId: b.propertyId, bookingId: b.id, offer: k.roomTypeId }}
            variant="primary"
            testId="write-to-guest"
          >
            {t("way.write", { guest })}
          </Act>
        ) : null}
        {b?.ours && book ? (
          <LinkButton size="sm" href={book} data-testid="book-there">
            {t("way.book")}
          </LinkButton>
        ) : null}
        <Act act="letGo" input={{ propertyId: k.propertyId, blockId: k.blockId }} testId="let-go">
          {t("way.letGo")}
        </Act>
      </div>
      {b ? (
        <May do="message:send">
          {" "}
          <p className="text-muted">
            {t("way.writeHint")}{" "}
            {b.ours ? t("way.ours") : t("way.channel", { channel: channelName(b.otaName) })}
          </p>
        </May>
      ) : null}
    </div>
  );
}

/** Nights that nobody can sell and nobody needs: easily forgotten, and money. */
async function StillKept({ rows }: { rows: readonly Kept[] }) {
  const [t, locale] = await Promise.all([getTranslations("doubleBookings"), getLocale()]);
  return (
    <Card title={t("still.title")} description={t("still.body")} data-testid="still-kept">
      <ul className="divide-y divide-border">
        {rows.map((k) => (
          <li key={k.blockId} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p className="min-w-0 text-sm">
              <bdi className="font-semibold">{k.title}</bdi>{" "}
              <span className="text-muted">
                <Dots
                  parts={[
                    stay(k.from, k.to, locale),
                    k.guest ? t("still.for", { guest: k.guest }) : null,
                  ]}
                />
              </span>
            </p>
            <Act
              act="letGo"
              input={{ propertyId: k.propertyId, blockId: k.blockId }}
              testId="let-go"
            >
              {t("way.letGo")}
            </Act>
          </li>
        ))}
      </ul>
    </Card>
  );
}
