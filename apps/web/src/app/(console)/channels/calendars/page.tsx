import { getLocale, getTranslations } from "next-intl/server";
import {
  agoText,
  fetchedStanding,
  problemText,
  type SayLinks,
} from "@/components/calendar-link-text";
import { May } from "@/components/doors";
import Link from "@/components/link";
import { Alert, Card, cn, EmptyState, LinkButton, PageHeader, SubmitButton } from "@/components/ui";
import type { CalendarLinkView } from "@/server/calendar-links";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../auto-refresh";
import { checkCalendarAction, loadCalendarLinks } from "./calendars.actions";
import { SiteName, StandingChip } from "./parts";

export async function generateMetadata() {
  const t = await getTranslations("calendarLinks");
  return { title: t("title") };
}

/**
 * Calendars shared with sites that have no connection (spec 06 §6.7a; persona: the
 * owner-operator). A link works in two directions, and the one people forget is theirs: every
 * line says for both sides when the calendar was last read.
 */
export default async function CalendarLinksPage() {
  const [view, t] = await Promise.all([
    guard(() => loadCalendarLinks()),
    getTranslations("calendarLinks"),
  ]);
  const add = (
    <LinkButton href="/channels/calendars/new" variant="primary" data-testid="add-calendar">
      {t("add")}
    </LinkButton>
  );
  return (
    <div className="flex flex-col gap-5" data-testid="calendar-links">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={view.links.length > 0 ? add : null}
      />
      {view.doubleBookings > 0 ? (
        <Alert live={false} title={t("double.title", { n: view.doubleBookings })}>
          {t("double.body")}{" "}
          <Link
            href="/reservations/double-bookings"
            closed="gone"
            className="font-semibold underline"
          >
            {t("double.open")}
          </Link>
        </Alert>
      ) : null}
      {view.links.length === 0 ? (
        <Card>
          <EmptyState
            title={t("none.title")}
            description={<span className="block max-w-[640px]">{t("none.body")}</span>}
            action={
              <span className="flex flex-wrap gap-2">
                {add}
                <LinkButton href="/channels/new">{t("none.connect")}</LinkButton>
              </span>
            }
          />
        </Card>
      ) : (
        <>
          <Card>
            <div
              className={cn(GRID, "hidden border-b border-border pb-2 lg:grid")}
              aria-hidden="true"
            >
              {(["listing", "from", "to"] as const).map((k) => (
                <span key={k} className="text-xs font-semibold text-muted">
                  {t(`columns.${k}`)}
                </span>
              ))}
            </div>
            <ul className="divide-y divide-border">
              {view.links.map((l) => (
                <Row key={l.id} link={l} />
              ))}
            </ul>
          </Card>
          <p className="text-sm text-muted">{t("every", { n: view.everyMinutes })}</p>
          <AutoRefresh everyMs={60_000} />
        </>
      )}
    </div>
  );
}

const GRID =
  "grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1fr)_7.5rem]";

async function Row({ link: l }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const say = t as unknown as SayLinks;
  const now = new Date();
  const fetched = fetchedStanding(l.fetchedAt, now);
  const ahead = [
    t("stays", { n: l.ahead.stays }),
    ...(l.ahead.closed > 0 ? [t("closed", { n: l.ahead.closed })] : []),
  ].join(" · ");
  return (
    <li
      className={cn(GRID, "py-4 first:pt-1 last:pb-1 lg:items-center")}
      data-testid="calendar-link"
      data-standing={l.standing}
      data-fetched={fetched}
    >
      <div className="min-w-0">
        <Link
          href={`/channels/calendars/${l.id}`}
          className="block truncate font-semibold hover:underline"
        >
          <bdi>{l.listing}</bdi>
        </Link>
        <span className="mt-1 flex flex-wrap items-center gap-2 text-sm">
          <SiteName site={l.site} name={l.name} />
          <StandingChip standing={l.standing} label={t(`standing.${l.standing}`)} />
        </span>
      </div>
      <Side label={t("columns.from")}>
        {l.problem ? (
          <span className="text-danger">{problemText(l.problem, l.name, say)}</span>
        ) : (
          <span>
            {l.readAt ? t("read", { ago: agoText(l.readAt, now, locale, say) }) : t("neverRead")}
          </span>
        )}
        <span className="text-muted">{ahead}</span>
        {l.ahead.clashes > 0 ? (
          <Link
            href="/reservations/double-bookings"
            className="font-semibold text-danger hover:underline"
          >
            {t("clashes", { n: l.ahead.clashes })}
          </Link>
        ) : null}
      </Side>
      <Side label={t("columns.to")}>
        <span className={cn(fetched !== "fine" && "text-warning-soft-foreground")}>
          {t(`fetched.${fetched}`, {
            site: l.name,
            ago: l.fetchedAt ? agoText(l.fetchedAt, now, locale, say) : "",
          })}
        </span>
        {fetched === "never" ? (
          <Link
            href={`/channels/calendars/${l.id}#to`}
            className="font-semibold text-accent hover:underline"
          >
            {t("finish")}
          </Link>
        ) : null}
      </Side>
      <May do="channel:update_settings">
        <form action={checkCalendarAction} className="lg:justify-self-end">
          <input type="hidden" name="linkId" value={l.id} />
          <input type="hidden" name="propertyId" value={l.propertyId} />
          <SubmitButton
            size="sm"
            variant="secondary"
            pendingLabel={t("checking")}
            testId="check-calendar"
          >
            {t("check")}
          </SubmitButton>
        </form>
      </May>
    </li>
  );
}

/** One direction of a link; a phone has no column heads, so it carries its own. */
function Side({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-sm">
      <span className="text-xs font-semibold text-muted lg:sr-only">{label}</span>
      {children}
    </div>
  );
}
