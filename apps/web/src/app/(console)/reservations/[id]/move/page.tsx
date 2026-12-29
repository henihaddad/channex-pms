import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Alert, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { soldHere } from "@pms/core";
import {
  channelLabel,
  listed,
  money,
  nightRuns,
  nightsBetween,
  stay as stayDates,
} from "@/lib/format";
import { isOurs } from "@/lib/clash";
import { placeName } from "@/lib/place";
import { guard } from "@/server/guard";
import type { MoveView } from "@/server/moves";
import { ClashCard } from "./clash-card";
import { loadMove } from "./move.actions";
import { MoveForm, type PlaceCard } from "./move-form";

type Params = Promise<{ id: string }>;
type Search = Promise<{ room?: string; to?: string }>;

const move = cache((bookingId: string, bookingRoomId: string | undefined) =>
  guard(() => loadMove({ bookingId, ...(bookingRoomId ? { bookingRoomId } : {}) })),
);

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Search;
}) {
  const [{ id }, { room }, t] = await Promise.all([
    params,
    searchParams,
    getTranslations("reservations"),
  ]);
  const v = await move(id, room);
  return { title: t("move.title", { name: v.guest?.first ?? t("guest") }) };
}

/**
 * Move a stay (spec 08 §8.4b, personas: property manager, front desk). What is wrong now on top,
 * where the guest could go instead, the likely choice first, and what the move changes before
 * anybody presses the button.
 */
export default async function MovePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Search;
}) {
  const [{ id }, { room, to }, tr, t, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("reservations"),
    getTranslations("reservations.move"),
    getLocale(),
  ]);
  const v = await move(id, room);
  const { stay, nights } = v;
  const name = v.guest?.first ?? tr("guest");
  const from = placeName(stay.propertyTitle, stay.roomTypeTitle);
  const back = `/reservations/${stay.bookingId}`;
  const total = nightsBetween(stay.arrivalDate, stay.departureDate);
  const left = nights ? nightsBetween(nights.from, nights.to) : 0;
  return (
    <div className="flex flex-col gap-5" data-testid="move-page">
      <PageHeader
        title={t("title", { name })}
        tabs={false}
        crumb={[
          { href: "/reservations", label: tr("title") },
          { href: back, label: v.guest?.short ?? tr("reservation") },
          { label: tr("actions.move") },
        ]}
        description={
          <Dotted
            parts={[
              from,
              stayDates(stay.arrivalDate, stay.departureDate, locale),
              tr("nights", { n: total }),
              channelLabel(stay.otaName, tr("direct")),
            ]}
          />
        }
      />
      {stay.propertyKind === "single_unit" ? null : (
        <Link href={`${back}#rooms`} className="w-fit text-sm font-semibold text-accent underline">
          {t("sameKind")}
        </Link>
      )}
      {v.rooms.length > 1 ? (
        <Card title={t("whichRoom")}>
          <div className="flex flex-wrap gap-2">
            {v.rooms.map((r) => (
              <LinkButton
                key={r.id}
                href={`${back}/move?room=${r.id}`}
                variant={r.id === stay.bookingRoomId ? "soft" : "outline"}
                size="sm"
                aria-current={r.id === stay.bookingRoomId ? "true" : undefined}
              >
                {r.title}
              </LinkButton>
            ))}
          </div>
        </Card>
      ) : null}
      {v.clash ? (
        <ClashCard
          clash={v.clash}
          bookingRoomId={stay.bookingRoomId}
          timezone={stay.timezone}
          words={{ guest: tr("guest"), direct: tr("direct") }}
          canMove={v.canMove}
          t={t}
          locale={locale}
        />
      ) : null}
      {v.problem || !nights ? (
        <Alert
          tone="info"
          live={false}
          data-testid="move-problem"
          title={t(`problem.${v.problem ?? "over"}`, { nights: "" })}
        >
          <LinkButton
            className="mt-2"
            size="sm"
            href={v.problem === "unmapped" ? "/reservations/unmapped" : back}
          >
            {v.problem === "unmapped" ? tr("unmappedQueue") : t("back")}
          </LinkButton>
        </Alert>
      ) : !v.canMove ? (
        <Alert tone="info" live={false}>
          {t("readOnly", { place: stay.propertyTitle })}
        </Alert>
      ) : (
        <>
          {left < total ? (
            <Alert tone="info" live={false} data-testid="move-staying">
              {t("staying", { name, slept: total - left, left })}
            </Alert>
          ) : null}
          {v.places.length === 0 ? (
            <Card>
              <EmptyState
                data-testid="move-none"
                title={t("none.title", { n: left })}
                description={t("none.hint", { name })}
                action={
                  <LinkButton href={`/calendar?from=${nights.from}`}>
                    {t("none.calendar")}
                  </LinkButton>
                }
              />
            </Card>
          ) : (
            <Choice v={v} nights={nights} left={left} to={to} from={from} name={name} />
          )}
        </>
      )}
    </div>
  );
}

/** The amounts and sentences of the form, in the reader's language. */
async function Choice({
  v,
  nights,
  left,
  to,
  from,
  name,
}: {
  v: MoveView;
  nights: NonNullable<MoveView["nights"]>;
  left: number;
  to: string | undefined;
  from: string;
  name: string;
}) {
  const [t, tr, locale] = await Promise.all([
    getTranslations("reservations.move"),
    getTranslations("reservations"),
    getLocale(),
  ]);
  const { stay, clash } = v;
  const channel = channelLabel(stay.otaName, tr("direct"));
  const pays = money(v.amountMinor, stay.currency, locale);
  const against = (p: MoveView["places"][number]): string | null => {
    if (p.priceMinor === null || p.currency !== stay.currency || v.amountMinor <= 0) return null;
    const more = p.priceMinor - v.amountMinor;
    if (Math.abs(more) * 100 < v.amountMinor) return t("where.even", { name });
    return t(more > 0 ? "where.more" : "where.less", {
      name,
      amount: money(Math.abs(more), p.currency, locale),
    });
  };
  const places = v.places.map((p, i): PlaceCard => {
    const place = placeName(p.propertyTitle, p.roomTypeTitle);
    const tooSmall = p.maxOccupancy < stay.guests;
    return {
      roomTypeId: p.roomTypeId,
      name: place,
      facts: [
        p.city,
        t("where.sleeps", { n: p.maxOccupancy }),
        p.left > 1 ? t("where.left", { n: p.left }) : null,
      ]
        .filter(Boolean)
        .join(" · "),
      best: i === 0 && !tooSmall ? t("where.best") : null,
      sameProperty: p.propertyId === stay.propertyId ? t("where.same") : null,
      tooSmall: tooSmall ? t("where.small", { n: stay.guests }) : null,
      price:
        p.priceMinor === null
          ? t("where.noPrice")
          : t("where.asks", { amount: money(p.priceMinor, p.currency, locale) }),
      against: against(p),
      effect: t(p.left > 1 ? "effects.oneLess" : "effects.closes", { place }),
      go: t("go", { place }),
    };
  });
  const others =
    clash?.stays.filter((s) => !(isOurs(s) && s.bookingRoomId === stay.bookingRoomId)) ?? [];
  const wanted = places.find((p) => p.roomTypeId === to) ?? places.find((p) => p.best);
  return (
    <MoveForm
      stay={stay}
      places={places}
      chosen={wanted?.roomTypeId ?? null}
      old={{
        kept: t("effects.kept", { from }),
        left:
          clash?.kind === "closed"
            ? t("effects.kept", { from })
            : others.length > 0
              ? t("effects.other", {
                  from,
                  names: listed(
                    [
                      ...new Set(
                        others.map((s) =>
                          s.link
                            ? t("clash.guestOf", { site: s.link.name })
                            : (s.guest?.first ?? tr("guest")),
                        ),
                      ),
                    ],
                    locale,
                  ),
                })
              : t("effects.free", { from }),
      }}
      always={[
        t("effects.pays", { name, amount: pays }),
        t("effects.follows"),
        ...(nights.from > stay.arrivalDate ? [t("effects.oldKey")] : []),
        soldHere(stay.otaName)
          ? t("effects.tell", { name })
          : t("effects.tellOta", { name, channel, from }),
      ]}
      labels={{
        where: t("where.title"),
        lead: t("where.lead", {
          n: left,
          nights: nightRuns(datesOf(nights), locale),
        }),
        search: t("where.search"),
        nothing: t("where.nothing", { query: "{query}" }),
        effects: t("effects.title"),
        pick: t("effects.pick"),
        goNone: t("goNone"),
        going: t("going"),
        keepClosed: t("keepClosed", { from }),
        keepClosedHint: t("keepClosedHint"),
      }}
    />
  );
}

function datesOf(n: NonNullable<MoveView["nights"]>): string[] {
  const out: string[] = [];
  for (let at = Date.parse(n.from); at < Date.parse(n.to); at += 86_400_000)
    out.push(new Date(at).toISOString().slice(0, 10));
  return out;
}
