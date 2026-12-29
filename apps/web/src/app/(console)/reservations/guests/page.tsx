import { getLocale, getTranslations } from "next-intl/server";
import { GUEST_ORDERS, GUEST_PILLS, type GuestListRow } from "@pms/db";
import Link from "@/components/link";
import { QuerySelect } from "@/components/nav-select";
import {
  Alert,
  AnchorButton,
  Button,
  Card,
  Chip,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  Stat,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
  cn,
} from "@/components/ui";
import { asWritten, channelLabel, commas, figure, percent } from "@/lib/format";
import { GUESTS_SHOWN, guestAddress, guestHref, guestWords } from "@/lib/guest-address";
import { guard } from "@/server/guard";
import { ChannelDot } from "../words";
import { loadGuests } from "./guests.actions";
import { cameOf, fromWords, nameOf, whenWords, worthWords, type T } from "./words";

export async function generateMetadata() {
  const t = await getTranslations("guests");
  return { title: t("title") };
}

const pillClass = (active: boolean) =>
  cn(
    "inline-flex h-8.5 items-center rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap",
    active
      ? "bg-foreground text-background"
      : "border border-border bg-surface text-muted hover:text-foreground",
  );

/**
 * Everybody who booked (spec 08 §8.12, design canvas November 2026): who came back, who may be
 * written to, who is not wanted again. Persona: `property_manager`, `reservations_agent`. Names are
 * open as on the reservation list; an address or a number is only on the guest's own page, on demand.
 */
export default async function GuestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const said = await searchParams;
  const at = guestAddress(said);
  const [t, locale, v] = await Promise.all([
    getTranslations("guests"),
    getLocale(),
    guard(() => loadGuests(at)),
  ]);
  const { counts } = v;
  const erased = Number(said.erased);
  const file = guestWords({ ...at, limit: GUESTS_SHOWN });
  const row = { t, locale, today: v.today };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} />
      {said.erased !== undefined && Number.isInteger(erased) ? (
        <Alert tone="success" data-testid="guest-erased">
          {t("erased", { n: erased })}
        </Alert>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("tiles.all")}
          value={figure(counts.all, locale)}
          hint={t("tiles.since")}
          testId="all-guests"
        />
        <Stat
          label={t("tiles.returning")}
          value={figure(counts.returning, locale)}
          hint={t("tiles.share", {
            share: percent(counts.returning / Math.max(1, counts.all), { locale }),
          })}
          href={guestHref(at, { pill: "returning" })}
        />
        <Stat
          label={t("tiles.direct")}
          value={figure(counts.directAfterChannel, locale)}
          hint={t("tiles.directHint")}
        />
        <Stat
          label={t("tiles.news")}
          value={figure(counts.news, locale)}
          hint={t("tiles.newsHint")}
          href={guestHref(at, { pill: "news" })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2" data-testid="guest-pills">
        {GUEST_PILLS.map((pill) => (
          <Link
            key={pill}
            href={guestHref(at, { pill })}
            className={pillClass(at.pill === pill)}
            aria-current={at.pill === pill ? "true" : undefined}
            data-pill={pill}
          >
            {t(`pills.${pill}`)}
            <span className="font-normal tabular-nums">&nbsp;{figure(counts[pill], locale)}</span>
          </Link>
        ))}
        {v.can.export && counts.all > 0 ? (
          <AnchorButton
            href={`/api/v1/guests/export${file ? `?${file}` : ""}`}
            size="sm"
            className="ms-auto"
          >
            {t("export")}
          </AnchorButton>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <form method="get" className="flex w-full items-center gap-2 sm:w-auto" role="search">
          {at.pill !== "all" ? <input type="hidden" name="pill" value={at.pill} /> : null}
          {at.order !== "latest" ? <input type="hidden" name="order" value={at.order} /> : null}
          <Input
            // another list is another box, not what was typed for the one before
            key={at.q ?? ""}
            type="search"
            name="q"
            defaultValue={at.q}
            placeholder={t("search")}
            aria-label={t("search")}
            className="min-w-0 flex-1 sm:w-96"
          />
          <Button type="submit" variant="secondary">
            {t("searchGo")}
          </Button>
        </form>
        <QuerySelect
          name="order"
          label={t("sort")}
          value={at.order === "latest" ? "" : at.order}
          options={GUEST_ORDERS.map((o) => ({
            value: o === "latest" ? "" : o,
            label: t(`sorts.${o}`),
          }))}
          className="w-full sm:ms-auto sm:w-56"
          testId="guest-order"
        />
      </div>
      {v.doubles > 0 ? (
        <p className="text-sm text-muted" data-testid="guest-doubles">
          {t("doubles", { n: v.doubles })}{" "}
          <Link
            href="/reservations/guests/same"
            className="font-semibold text-accent hover:underline"
          >
            {t("doublesLook")}
          </Link>
        </p>
      ) : null}

      {v.rows.length === 0 ? (
        <Card>
          {counts.all === 0 ? (
            <EmptyState title={t("nobody.title")} description={t("nobody.hint")} />
          ) : (
            <EmptyState
              title={t("none.title")}
              description={t("none.hint")}
              action={
                <LinkButton href="/reservations/guests" data-testid="clear-filters">
                  {t("none.clear")}
                </LinkButton>
              }
            />
          )}
        </Card>
      ) : (
        <>
          <Table data-testid="guests-table" className="sm:min-w-[860px]" cards="phone">
            <THead>
              <Tr className="hover:bg-transparent">
                <Th>{t("col.guest")}</Th>
                <Th>{t("col.stays")}</Th>
                <Th>{t("col.when")}</Th>
                <Th>{t("col.worth")}</Th>
                <Th>{t("col.via")}</Th>
              </Tr>
            </THead>
            <TBody>
              {v.rows.map((g) => (
                <GuestRow key={g.id} g={g} {...row} />
              ))}
            </TBody>
          </Table>
          <p className="-mt-2 text-[13px] text-muted" data-testid="list-footer">
            {t("showing", { shown: v.rows.length, total: v.matching })}
            {v.rows.length < v.matching && v.rows.length === at.limit ? (
              <>
                {" · "}
                <Link
                  href={guestHref(at, { limit: at.limit + GUESTS_SHOWN })}
                  className="font-semibold text-accent hover:underline"
                  scroll={false}
                >
                  {t("more")}
                </Link>
              </>
            ) : null}
          </p>
        </>
      )}

      <Card title={t("winBack.title")} description={t("winBack.lead")}>
        <div className="flex flex-wrap items-center gap-3">
          {v.can.export && v.can.contact ? (
            <AnchorButton href="/api/v1/guests/export?pill=winBack">
              {t("winBack.open")}
            </AnchorButton>
          ) : null}
          <span className="text-sm text-muted">{t("winBack.audience", { n: counts.winBack })}</span>
        </div>
      </Card>
    </div>
  );
}

interface RowProps {
  g: GuestListRow;
  t: T;
  locale: string;
  today: string;
}

function GuestRow({ g, t, locale, today }: RowProps) {
  const { figures: f } = g;
  return (
    <Tr data-guest={g.id}>
      <Td card="title">
        <Link
          href={`/reservations/guests/${g.id}`}
          className="font-semibold text-foreground hover:underline"
          data-row
        >
          <bdi>{nameOf(g, t)}</bdi>
        </Link>
        <span className="block text-xs text-muted">{fromWords(g, t, locale)}</span>
        <Marks g={g} t={t} locale={locale} />
      </Td>
      <Td className="tabular-nums" label={t("col.stays")}>
        {figure(f.stays, locale)}
        <span className="block text-xs text-muted">{cameOf(f, t)}</span>
      </Td>
      <Td card="meta">
        <span className={f.here || f.next ? "font-semibold" : undefined}>
          {whenWords(f, today, t, locale)}
        </span>
        <span className="block text-xs text-muted">{places(g, t, locale)}</span>
      </Td>
      <Td className="whitespace-nowrap tabular-nums" card="aside">
        {worthWords(f, locale)}
      </Td>
      <Td label={t("col.via")}>
        <span className="flex flex-wrap gap-x-3 gap-y-0.5 max-sm:justify-end">
          {f.channels.map((c) => (
            <ChannelDot key={c} otaName={c}>
              {channelLabel(c, t("direct"))}
            </ChannelDot>
          ))}
          {f.channels.length === 0 ? "—" : null}
        </span>
      </Td>
    </Tr>
  );
}

/** What somebody here should know before they do anything for this guest. */
function Marks({ g, t, locale }: Omit<RowProps, "today">) {
  if (!g.barred && !g.note) return null;
  return (
    <span className="mt-1 flex max-w-md min-w-0 items-center gap-2 text-xs">
      {g.barred ? (
        <Chip size="sm" color="danger">
          {t("barred")}
        </Chip>
      ) : null}
      {g.note ? (
        <span className="min-w-0 truncate font-normal text-warning-soft-foreground">
          {t("note", { note: asWritten([g.note], locale) })}
        </span>
      ) : null}
    </span>
  );
}

/** "Alfama Loft, Baixa Studio and 2 more". */
function places(g: GuestListRow, t: T, locale: string): string {
  const named = commas(g.properties.slice(0, 2), locale);
  const more = g.properties.length - 2;
  return more > 0 ? t("andMore", { places: named, n: more }) : named;
}
