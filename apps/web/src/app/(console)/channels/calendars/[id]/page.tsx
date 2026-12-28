import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  agoText,
  fetchedStanding,
  guideFor,
  guideSteps,
  leftOutLines,
  problemText,
  type SayLinks,
} from "@/components/calendar-link-text";
import { CalendarNightsList } from "@/components/calendar-nights";
import { CopyField } from "@/components/copy-field";
import { May, ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import {
  Alert,
  Card,
  ConfirmSubmit,
  EmptyState,
  LinkButton,
  PageHeader,
  SubmitButton,
} from "@/components/ui";
import type { CalendarLinkPage, CalendarLinkView } from "@/server/calendar-links";
import { guard } from "@/server/guard";
import { notFound } from "next/navigation";
import { AutoRefresh } from "../../../auto-refresh";
import {
  checkCalendarAction,
  loadCalendarLink,
  pauseCalendarAction,
  removeCalendarAction,
} from "../calendars.actions";
import { StandingChip } from "../parts";
import { TakeClosed } from "./take-closed";

/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadCalendarLink(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const page = await load((await params).id);
  return { title: page ? `${page.link.name} · ${page.link.listing}` : "" };
}

/**
 * One calendar link (spec 06 §6.7a): what is wrong with it first, then its two directions side
 * by side, then every range of nights in it and what that range does here.
 */
export default async function CalendarLinkDetails({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sp, t] = await Promise.all([
    params,
    searchParams,
    getTranslations("calendarLinks"),
  ]);
  const page = await load(id);
  if (!page) notFound();
  const { link } = page;
  return (
    <div className="flex flex-col gap-5" data-testid="calendar-link-page">
      <PageHeader
        tabs={false}
        crumb={[{ href: "/channels/calendars", label: t("title") }, { label: link.name }]}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              <bdi>{link.name}</bdi> · <bdi>{link.listing}</bdi>
            </span>
            <StandingChip standing={link.standing} label={t(`standing.${link.standing}`)} />
          </span>
        }
        actions={
          <May do="channel:update_settings">
            <form action={checkCalendarAction}>
              <Ids link={link} />
              <SubmitButton
                variant="secondary"
                pendingLabel={t("checking")}
                testId="check-calendar"
              >
                {t("check")}
              </SubmitButton>
            </form>
          </May>
        }
      />
      {sp.new && !link.fetchedAt ? (
        <Alert tone="success" title={t("saved.title", { site: link.name })}>
          {t("saved.body", { site: link.name })}
        </Alert>
      ) : null}
      <Trouble link={link} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
        <From page={page} />
        <To link={link} />
      </div>
      <InIt page={page} />
      <Remove link={link} />
      <AutoRefresh everyMs={60_000} />
    </div>
  );
}

const Ids = ({ link }: { link: CalendarLinkView }) => (
  <>
    <input type="hidden" name="linkId" value={link.id} />
    <input type="hidden" name="propertyId" value={link.propertyId} />
  </>
);

/** What needs somebody: a calendar that cannot be read, one that is suddenly empty, a clash. */
async function Trouble({ link }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const say = t as unknown as SayLinks;
  const site = link.name;
  const ago = link.readAt ? agoText(link.readAt, new Date(), locale, say) : null;
  return (
    <>
      {link.ahead.clashes > 0 ? (
        <Alert live={false} title={t("clash.title", { n: link.ahead.clashes, site })}>
          <Link
            href="/reservations/double-bookings"
            closed="gone"
            className="font-semibold underline"
          >
            {t("clash.open")}
          </Link>
        </Alert>
      ) : null}
      {link.standing === "failing" ? (
        <Alert live={false} title={t("failing.title", { site })} data-testid="link-failing">
          <p>
            {link.problem ? `${problemText(link.problem, site, say)} ` : ""}
            {ago ? `${t("failing.worked", { ago })} ` : ""}
            {t("failing.body", { site })}
          </p>
          <Link
            href={`/channels/calendars/new?link=${link.id}`}
            closed="gone"
            className="mt-1 inline-block font-semibold underline"
          >
            {t("failing.address")}
          </Link>
        </Alert>
      ) : null}
      {link.standing === "empty" ? (
        <Alert
          tone="warning"
          live={false}
          title={t("empty.title", { site })}
          data-testid="link-empty"
        >
          <p>{t("empty.body", { site })}</p>
          <May do="channel:update_settings">
            <form action={checkCalendarAction} className="mt-2">
              <Ids link={link} />
              <input type="hidden" name="believeEmpty" value="yes" />
              <SubmitButton
                size="sm"
                variant="secondary"
                pendingLabel={t("empty.believing")}
                testId="believe-empty"
              >
                {t("empty.believe")}
              </SubmitButton>
            </form>
          </May>
        </Alert>
      ) : null}
      {link.standing === "paused" ? (
        <Alert tone="warning" live={false} title={t("paused.title")} data-testid="link-paused">
          {t("paused.body", { site })}
        </Alert>
      ) : null}
      {link.connected ? (
        <Alert tone="info" live={false} title={t("connected.title", { site })}>
          {t("connected.body")}
        </Alert>
      ) : null}
    </>
  );
}

async function From({ page: { link, everyMinutes } }: { page: CalendarLinkPage }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const say = t as unknown as SayLinks;
  const site = link.name;
  const left = leftOutLines(link.left, say);
  const paused = link.standing === "paused";
  return (
    <Card title={t("from.title", { site })} className="flex flex-col gap-4" data-testid="from-site">
      <p className="text-sm text-muted">
        {link.readAt
          ? t("from.every", {
              n: everyMinutes,
              ago: agoText(link.readAt, new Date(), locale, say),
            })
          : t("neverRead")}
      </p>
      {link.tellsApart === false ? (
        <p className="text-sm">{t("from.sameWords", { site })}</p>
      ) : (
        <ReadOnly unless="channel:update_settings">
          <TakeClosed
            linkId={link.id}
            propertyId={link.propertyId}
            on={link.takeClosed}
            labels={{
              label: t("from.takeClosed", { site }),
              hint: t("from.takeClosedHint"),
              saved: t("from.saved"),
              failed: t("from.notSaved"),
            }}
          />
        </ReadOnly>
      )}
      {left.length > 0 ? (
        <div className="text-sm text-muted">
          <p>{t("leftOut.title")}</p>
          <ul className="mt-1 list-disc ps-5">
            {left.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <May do="channel:update_settings">
          <form action={pauseCalendarAction}>
            <Ids link={link} />
            <input type="hidden" name="paused" value={paused ? "no" : "yes"} />
            <SubmitButton size="sm" variant="secondary" testId="pause-calendar">
              {t(paused ? "from.resume" : "from.pause")}
            </SubmitButton>
          </form>
        </May>
        <LinkButton size="sm" href={`/channels/calendars/new?link=${link.id}`}>
          {t("from.changeAddress")}
        </LinkButton>
      </div>
    </Card>
  );
}

const TO_TONE = { fine: "text-muted", late: "text-warning-soft-foreground", never: "" } as const;

async function To({ link }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const say = t as unknown as SayLinks;
  const site = link.name;
  const now = new Date();
  const fetched = fetchedStanding(link.fetchedAt, now);
  const guide = guideFor(link.site);
  return (
    <Card
      id="to"
      title={t("to.title", { site })}
      className="flex scroll-mt-24 flex-col gap-4"
      data-testid="to-site"
      data-fetched={fetched}
    >
      {fetched === "never" ? (
        <Alert tone="warning" live={false}>
          {t("to.never", { site })}
        </Alert>
      ) : (
        <p className={`text-sm ${TO_TONE[fetched]}`}>
          {t(`to.${fetched}`, { site, ago: agoText(link.fetchedAt!, now, locale, say) })}
        </p>
      )}
      {link.address ? (
        <>
          <CopyField
            label={t("to.address", { site })}
            value={link.address}
            copy={t("to.copy")}
            copied={t("to.copied")}
            testId="our-address"
          />
          <details open={fetched === "never"} className="text-sm">
            <summary className="cursor-pointer font-semibold text-accent">{t("to.where")}</summary>
            <ol className="mt-2 flex list-decimal flex-col gap-1 ps-5">
              {guideSteps("give", guide, say).map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="mt-2 text-muted">{t(`guide.rhythm.${guide}`)}</p>
          </details>
          <p className="text-sm text-muted">{t("to.private", { site })}</p>
        </>
      ) : (
        <p className="text-sm">{t("to.notReady")}</p>
      )}
    </Card>
  );
}

async function InIt({ page: { link, nights } }: { page: CalendarLinkPage }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const site = link.name;
  return (
    <Card title={t("nights.title")} data-testid="link-nights">
      {nights.length === 0 ? (
        <EmptyState title={t("nights.none")} description={t("nights.noneHint", { site })} />
      ) : (
        <CalendarNightsList
          nights={nights}
          site={site}
          say={t as unknown as SayLinks}
          locale={locale}
        />
      )}
    </Card>
  );
}

async function Remove({ link }: { link: CalendarLinkView }) {
  const t = await getTranslations("calendarLinks");
  const site = link.name;
  return (
    <May do="channel:delete">
      <Card title={t("remove.title")} description={t("remove.body", { site })}>
        <form action={removeCalendarAction}>
          <Ids link={link} />
          <ConfirmSubmit
            title={t("remove.ask", { site })}
            body={t("remove.askBody", { site })}
            confirmLabel={t("remove.confirm")}
            cancelLabel={t("remove.cancel")}
            testId="remove-calendar"
          >
            {t("remove.button")}
          </ConfirmSubmit>
        </form>
      </Card>
    </May>
  );
}
