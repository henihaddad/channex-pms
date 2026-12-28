import { getLocale, getTranslations } from "next-intl/server";
import { GUEST_ORDERS, GUEST_PILLS, type GuestListRow } from "@pms/db";
import Link from "@/components/link";
import { QuerySelect } from "@/components/query-select";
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
  pillClasses,
} from "@/components/ui";
import { asWritten, percent } from "@/lib/format";
import { GUESTS_SHOWN, guestAddress, guestHref, guestWords } from "@/lib/guest-address";
import { guard } from "@/server/guard";
import { ChannelDot } from "../words";
import { loadGuests } from "./guests.actions";
import { cameOf, fromWords, nameOf, whenWords, worthWords, type T } from "./words";

export async function generateMetadata() {
  const t = await getTranslations("guests");
  return { title: t("title") };
}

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
  const share = (n: number) =>
    counts.all > 0 ? percent(n / counts.all, { locale }) : percent(0, { locale });
  const erased = Number(said.erased);
  const file = guestWords({ ...at, limit: GUESTS_SHOWN });
  const row = { t, locale, today: v.today };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        actions={
          v.can.export && counts.all > 0 ? (
            <AnchorButton href={`/api/v1/guests/export${file ? `?${file}` : ""}`}>
              {t("export")}
            </AnchorButton>
          ) : null
        }
      />
      {said.erased !== undefined && Number.isInteger(erased) ? (
        <Alert tone="success" data-testid="guest-erased">
          {t("erased", { n: erased })}
        </Alert>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("tiles.all")}
          value={t("number", { n: counts.all })}
          hint={t("tiles.since")}
        />
        <Stat
          label={t("tiles.returning")}
          value={t("number", { n: counts.returning })}
          hint={t("tiles.share", { share: share(counts.returning) })}
          href={guestHref(at, { pill: "returning" })}
        />
        <Stat
          label={t("tiles.direct")}
          value={t("number", { n: counts.directAfterChannel })}
          hint={t("tiles.directHint")}
        />
        <Stat
          label={t("tiles.news")}
          value={t("number", { n: counts.news })}
          hint={t("tiles.newsHint")}
          href={guestHref(at, { pill: "news" })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2" data-testid="guest-pills">
        {GUEST_PILLS.map((pill) => (
          <Link
            key={pill}
            href={guestHref(at, { pill })}
            className={pillClasses(at.pill === pill)}
            aria-current={at.pill === pill ? "true" : undefined}
            data-pill={pill}
          >
            {t(`pills.${pill}`)}&nbsp;
            <span className="font-normal tabular-nums">{t("number", { n: counts[pill] })}</span>
          </Link>
        ))}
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
            className="w-full sm:w-80"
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
          className="w-full sm:ms-auto sm:w-52"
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
          <ul className="flex flex-col gap-2 md:hidden" data-testid="guests-cards">
            {v.rows.map((g) => (
              <GuestCard key={g.id} g={g} {...row} />
            ))}
          </ul>
          <div className="hidden md:block">
            <Table data-testid="guests-table" className="min-w-[860px]">
              <THead>
                <Tr className="hover:bg-transparent">
                  <Th>{t("col.guest")}</Th>
                  <Th>{t("col.stays")}</Th>
                  <Th>{t("col.when")}</Th>
                  <Th className="text-end">{t("col.worth")}</Th>
                  <Th>{t("col.via")}</Th>
                </Tr>
              </THead>
              <TBody>
                {v.rows.map((g) => (
                  <GuestRow key={g.id} g={g} {...row} />
                ))}
              </TBody>
            </Table>
          </div>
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
          <LinkButton href="/inbox/automation">{t("winBack.open")}</LinkButton>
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

/** What somebody here should know before they do anything for this guest. */
function Marks({ g, t, locale }: RowProps) {
  if (!g.barred && !g.note) return null;
  return (
    <span className="mt-1 flex max-w-md min-w-0 items-center gap-2 text-xs">
      {g.barred ? (
        <Chip size="sm" color="danger">
          {t("barred")}
        </Chip>
      ) : null}
      {g.note ? (
        <span className="truncate-name min-w-0 text-warning-soft-foreground">
          {t("note", { note: asWritten(locale, g.note) })}
        </span>
      ) : null}
    </span>
  );
}

const places = (g: GuestListRow, t: T, most = 2): string => {
  const more = g.properties.length - most;
  const named = g.properties.slice(0, most).join(", ");
  return more > 0 ? t("andMore", { places: named, n: more }) : named;
};

function Via({ g, t }: Pick<RowProps, "g" | "t">) {
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {g.figures.channels.map((c) => (
        <ChannelDot key={c} otaName={c} direct={t("direct")} />
      ))}
      {g.figures.channels.length === 0 ? "—" : null}
    </span>
  );
}

function GuestRow({ g, t, locale, today }: RowProps) {
  const { figures: f } = g;
  return (
    <Tr data-guest={g.id}>
      <Td>
        <Link
          href={`/reservations/guests/${g.id}`}
          className="font-semibold text-foreground hover:underline"
        >
          <bdi>{nameOf(g, t)}</bdi>
        </Link>
        <span className="block text-xs text-muted">{fromWords(g, t, locale)}</span>
        <Marks {...{ g, t, locale, today }} />
      </Td>
      <Td className="whitespace-nowrap tabular-nums">
        {t("number", { n: f.stays })}
        <span className="block text-xs text-muted">{cameOf(f, t, locale)}</span>
      </Td>
      <Td>
        <span className={f.here || f.next ? "font-semibold" : undefined}>
          {whenWords(f, today, t, locale)}
        </span>
        <span className="block text-xs text-muted">{places(g, t)}</span>
      </Td>
      <Td className="text-end tabular-nums">{worthWords(f, locale)}</Td>
      <Td>
        <Via g={g} t={t} />
      </Td>
    </Tr>
  );
}

function GuestCard({ g, t, locale, today }: RowProps) {
  const { figures: f } = g;
  return (
    <li>
      <Link
        href={`/reservations/guests/${g.id}`}
        className="flex flex-col gap-1 rounded-card border border-border bg-surface p-4 text-sm hover:bg-surface-secondary"
        data-guest={g.id}
      >
        <span className="flex items-baseline justify-between gap-2">
          <strong className="truncate-name min-w-0 font-semibold">{nameOf(g, t)}</strong>
          <span className="shrink-0 text-[13px] text-muted">{t("stays", { n: f.stays })}</span>
        </span>
        <span className="flex items-baseline justify-between gap-2 text-[13px]">
          <span className={f.here || f.next ? "font-semibold" : "text-muted"}>
            {whenWords(f, today, t, locale)}
          </span>
          <span className="shrink-0 tabular-nums">{worthWords(f, locale)}</span>
        </span>
        <Marks {...{ g, t, locale, today }} />
      </Link>
    </li>
  );
}
