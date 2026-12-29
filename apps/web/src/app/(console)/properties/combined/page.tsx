import { getLocale, getTranslations } from "next-intl/server";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Alert, Card, LinkButton, PageHeader } from "@/components/ui";
import { clashNames, isOurs } from "@/lib/clash";
import { listed, nightRuns } from "@/lib/format";
import { NIGHTS_AHEAD, type Combination, type CombinedPlace } from "@/server/combined";
import { guard } from "@/server/guard";
import { loadCombined } from "./combined.actions";
import { House } from "./house";
import { nameOf } from "./words";

export async function generateMetadata() {
  const t = await getTranslations("properties.combined");
  return { title: t("title") };
}

/**
 * Listings that are the same rooms (spec 06 §6.2a, personas: property manager, owner-operator):
 * every house drawn as the ways it is sold, how often one closed another, houses at one address
 * nobody has linked, and the double bookings that need a hand.
 */
export default async function CombinedPage() {
  const [t, tr, tp, locale] = await Promise.all([
    getTranslations("properties.combined"),
    getTranslations("reservations"),
    getTranslations("properties"),
    getLocale(),
  ]);
  const v = await guard(() => loadCombined());
  /** Rooms of one guesthouse go by their own names below the name of the house. */
  const oneHouse = (c: Combination) => c.parts.every((p) => p.propertyId === c.whole.propertyId);
  const facts = (p: CombinedPlace, name: string) => (
    <span key={p.id} className="flex min-w-0 flex-col gap-0.5">
      <Link href={`/properties/${p.propertyId}`} className="text-sm font-semibold hover:underline">
        <bdi>{name}</bdi>
      </Link>
      <span className="text-xs text-muted">
        <Dotted
          parts={[
            p.count > 1 ? t("card.takes", { units: p.units, count: p.count }) : null,
            t("card.sleeps", { n: p.sleeps }),
            p.taken > 0 ? t("card.closed", { n: p.taken }) : null,
          ]}
        />
      </span>
    </span>
  );
  const words = (bold: string, more: string) => (
    <span className="flex flex-col text-start text-xs">
      <strong className="font-semibold">{bold}</strong>
      <span className="text-muted">{more}</span>
    </span>
  );
  const create = v.canCreate ? (
    <LinkButton href="/properties/combined/edit" variant="primary" data-testid="combine-new">
      {t("new")}
    </LinkButton>
  ) : null;
  const nothing = v.combinations.length === 0;
  return (
    <div className="flex flex-col gap-5" data-testid="combined-page">
      <PageHeader
        title={tp("title")}
        titleOnPhone={false}
        description={t("lead")}
        actions={nothing ? null : create}
      />

      {v.clashes.length > 0 ? (
        <Alert live={false} title={t("clash.title", { n: v.clashes.length })}>
          <ul className="mt-2 flex flex-col gap-2">
            {v.clashes.slice(0, 5).map((c) => {
              const last = c.stays.findLast(isOurs) ?? c.stays.at(-1)!;
              return (
                <li key={c.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span>
                    {t("clash.row", {
                      names: listed(
                        clashNames(c.stays, {
                          guest: tr("guest"),
                          from: (site) => tr("move.clash.guestOf", { site }),
                        }),
                        locale,
                      ),
                      nights: nightRuns(c.nights, locale),
                    })}
                  </span>
                  <LinkButton
                    size="sm"
                    variant="danger"
                    href={
                      isOurs(last)
                        ? `/reservations/${last.bookingId}/move?room=${last.bookingRoomId}`
                        : `/channels/calendars/${last.link.id}`
                    }
                  >
                    {t("clash.go")}
                  </LinkButton>
                </li>
              );
            })}
          </ul>
        </Alert>
      ) : null}

      {nothing ? (
        <Card className="items-center px-6 py-12 text-center sm:px-8">
          <House
            aria-hidden="true"
            className="mx-auto w-[420px] max-w-full"
            whole={words(t("empty.whole"), t("card.sleeps", { n: 10 }))}
            parts={[
              words(t("empty.up"), t("card.sleeps", { n: 6 })),
              words(t("empty.down"), t("card.sleeps", { n: 4 })),
            ]}
          />
          <h2 className="mt-5 font-display text-xl font-bold">{t("empty.title")}</h2>
          <p className="mx-auto mt-2 max-w-[480px] text-sm leading-relaxed text-muted">
            {t("empty.body")}
          </p>
          <div className="mt-4">
            {create ?? <p className="text-sm text-muted">{t("empty.few")}</p>}
          </div>
        </Card>
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {v.combinations.map((c) => {
              const name = (p: CombinedPlace) => (oneHouse(c) ? p.title : nameOf(p));
              return (
                <li key={c.whole.id}>
                  <Card
                    title={oneHouse(c) ? <bdi>{c.whole.propertyTitle}</bdi> : undefined}
                    className="flex h-full flex-col gap-3"
                    data-testid="combination"
                    data-room-type-id={c.whole.id}
                  >
                    <House
                      whole={
                        <span className="flex items-start justify-between gap-3">
                          {facts(c.whole, name(c.whole))}
                          {c.canChange ? (
                            <LinkButton
                              size="sm"
                              variant="outline"
                              href={`/properties/combined/edit?whole=${c.whole.id}`}
                              aria-label={`${t("card.change")}: ${nameOf(c.whole)}`}
                            >
                              {t("card.change")}
                            </LinkButton>
                          ) : null}
                        </span>
                      }
                      parts={c.parts.map((p) => facts(p, name(p)))}
                    />
                    {c.canChange ? null : (
                      <p className="text-xs text-muted">{t("card.readOnly")}</p>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted">{t("card.ahead", { days: NIGHTS_AHEAD })}</p>
        </>
      )}

      {v.sameAddress.length > 0 ? (
        <Card title={t("same.title")} description={t("same.lead")}>
          <ul className="flex flex-col divide-y divide-border" data-testid="same-address">
            {v.sameAddress.map((g) => {
              const names = listed(g.map(nameOf), locale);
              return (
                <li
                  key={g[0]!.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm first:pt-0 last:pb-0"
                >
                  <span className="min-w-0 flex-1 basis-60">
                    <bdi className="font-semibold">{names}</bdi>
                    {g[0]!.city ? <span className="text-muted"> · {g[0]!.city}</span> : null}
                  </span>
                  <LinkButton
                    size="sm"
                    href={`/properties/combined/edit?whole=${g[0]!.id}${g
                      .slice(1)
                      .map((p) => `&part=${p.id}`)
                      .join("")}`}
                    aria-label={t("same.goLabel", { names })}
                  >
                    {t("same.go")}
                  </LinkButton>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
