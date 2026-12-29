import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import {
  Card,
  cn,
  DataTable,
  EmptyState,
  LinkButton,
  PageHeader,
  SubmitButton,
} from "@/components/ui";
import { agoText, fetchedStanding, problemText, toFinish } from "@/lib/calendar-links";
import type { CalendarLinkView } from "@/server/calendar-links";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../auto-refresh";
import { checkCalendarAction, loadCalendarLinks } from "./calendars.actions";
import { LinkIds, SiteName, StandingChip } from "./parts";

export async function generateMetadata() {
  const t = await getTranslations("calendarLinks");
  return { title: t("title") };
}

/**
 * Calendars of sites that have no connection (spec 06 §6.7a, persona: the owner-operator). A link
 * works in two directions, and the one people forget is theirs: every line says for both sides when
 * the calendar was last read.
 */
export default async function LinkedCalendarsPage() {
  const [view, t, tc] = await Promise.all([
    guard(() => loadCalendarLinks()),
    getTranslations("calendarLinks"),
    getTranslations("channels"),
  ]);
  const none = view.links.length === 0;
  const add = view.mayLink ? (
    <LinkButton href="/channels/calendars/new" variant="primary" data-testid="add-calendar">
      {t("add")}
    </LinkButton>
  ) : null;
  return (
    <div className="flex flex-col gap-5" data-testid="calendar-links">
      <PageHeader
        title={tc("title")}
        titleOnPhone={false}
        description={t("lead")}
        actions={none ? null : add}
      />
      {none ? (
        <Card>
          <EmptyState
            title={t("none.title")}
            description={<span className="block max-w-[640px]">{t("none.body")}</span>}
            action={
              add ? (
                <span className="flex flex-wrap gap-2">
                  {add}
                  <LinkButton href="/channels/new">{t("none.connect")}</LinkButton>
                </span>
              ) : null
            }
          />
        </Card>
      ) : (
        <>
          <DataTable
            rowTestId="calendar-link"
            rowKey={(_, i) => view.links[i]!.id}
            columns={[
              t("columns.listing"),
              t("columns.from"),
              t("columns.to"),
              { label: "", align: "end" },
            ]}
            rows={view.links.map((l) => [
              <Listing key="listing" link={l} />,
              <Theirs key="from" link={l} />,
              <Ours key="to" link={l} />,
              l.may.check ? <Check key="check" link={l} /> : null,
            ])}
          />
          <p className="text-xs text-muted">{t("every", { n: view.everyMinutes })}</p>
          <AutoRefresh everyMs={60_000} />
        </>
      )}
    </div>
  );
}

const pageOf = (l: CalendarLinkView, at = "") => `/channels/calendars/${l.id}${at}`;

async function Listing({ link: l }: { link: CalendarLinkView }) {
  const t = await getTranslations("calendarLinks");
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <Link href={pageOf(l)} className="font-semibold hover:underline" data-row>
        <bdi>{l.listing}</bdi>
      </Link>
      <span className="flex flex-wrap items-center gap-2 text-sm">
        <SiteName site={l.site} name={l.name} />
        <StandingChip standing={l.standing} label={t(`standing.${l.standing}`)} />
      </span>
    </span>
  );
}

/** Their guests, on our calendar: when it was read, and what is in it. */
async function Theirs({ link: l }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  return (
    <span className="flex flex-col gap-0.5">
      {l.problem ? (
        <span className="text-danger">{problemText(l.problem, l.name, t)}</span>
      ) : (
        <span>
          {l.readAt ? t("read", { ago: agoText(l.readAt, new Date(), locale, t) }) : t("neverRead")}
        </span>
      )}
      <span className="text-xs text-muted">
        {t("stays", { n: l.ahead.stays })}
        {l.ahead.closed > 0 ? ` · ${t("closed", { n: l.ahead.closed })}` : null}
      </span>
      {l.doubleBooked > 0 ? (
        <Link href={pageOf(l, "#nights")} className="font-semibold text-danger hover:underline">
          {t("clashes", { n: l.doubleBooked })}
        </Link>
      ) : null}
    </span>
  );
}

/** Ours, on their calendar: a site that never came for it can still sell what is taken here. */
async function Ours({ link: l }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const now = new Date();
  const fetched = fetchedStanding(l, now);
  return (
    <span className="flex flex-col gap-0.5" data-fetched={fetched}>
      <span
        className={cn(
          toFinish(fetched) && "text-warning-soft-foreground",
          fetched === "optional" && "text-muted",
        )}
      >
        {t(`fetched.${fetched}`, {
          site: l.name,
          ago: l.fetchedAt ? agoText(l.fetchedAt, now, locale, t) : "",
        })}
      </span>
      {fetched === "never" ? (
        <Link href={pageOf(l, "#to")} className="font-semibold text-accent hover:underline">
          {t("finish")}
        </Link>
      ) : null}
    </span>
  );
}

async function Check({ link }: { link: CalendarLinkView }) {
  const t = await getTranslations("calendarLinks");
  return (
    <form action={checkCalendarAction}>
      <LinkIds link={link} />
      <SubmitButton
        size="sm"
        variant="outline"
        pendingLabel={t("checking")}
        aria-label={`${t("check")}: ${link.name}, ${link.listing}`}
        testId="check-calendar"
      >
        {t("check")}
      </SubmitButton>
    </form>
  );
}
