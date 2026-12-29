import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { CopyField } from "@/components/copy-field";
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
import {
  agoText,
  fetchedStanding,
  guideFor,
  guideSteps,
  leftOutLines,
  problemText,
  toFinish,
} from "@/lib/calendar-links";
import type { CalendarLinkPage, CalendarLinkView } from "@/server/calendar-links";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../../auto-refresh";
import {
  checkCalendarAction,
  loadCalendarLink,
  openNightsAction,
  pauseLinkAction,
  removeLinkAction,
} from "../calendars.actions";
import { NightsTable } from "../nights-table";
import { LinkIds, StandingChip } from "../parts";
import { LinkSettings } from "./link-settings";

/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadCalendarLink(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { link } = await load((await params).id);
  return { title: `${link.name} · ${link.listing}` };
}

/** How many ranges stand there at first; a guesthouse has them for two years ahead. */
const FIRST = 20;

/**
 * One linked calendar (spec 06 §6.7a, persona: the owner-operator): what is wrong with it first, then
 * its two directions side by side, then every range of nights in it and what that range does here.
 */
export default async function LinkedCalendarPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ new?: string }>;
}) {
  const [{ id }, sp, t, tc] = await Promise.all([
    params,
    searchParams,
    getTranslations("calendarLinks"),
    getTranslations("channels"),
  ]);
  const page = await load(id);
  const { link, nights } = page;
  const site = link.name;
  return (
    <div className="flex flex-col gap-5" data-testid="calendar-link-page">
      <PageHeader
        tabs={false}
        crumb={[
          { href: "/channels", label: tc("title") },
          { href: "/channels/calendars", label: t("title") },
          { label: site },
        ]}
        title={
          <>
            <bdi>{site}</bdi> · <bdi>{link.listing}</bdi>
          </>
        }
        actions={
          <>
            <StandingChip standing={link.standing} label={t(`standing.${link.standing}`)} />
            {link.may.check ? (
              <form action={checkCalendarAction}>
                <LinkIds link={link} />
                <SubmitButton
                  variant="secondary"
                  pendingLabel={t("checking")}
                  testId="check-calendar"
                >
                  {t("check")}
                </SubmitButton>
              </form>
            ) : null}
          </>
        }
      />
      {sp.new && !link.fetchedAt ? (
        <Alert tone="success" title={t("saved.title", { site })}>
          {t(link.sells ? "saved.body" : "saved.own", { site })}
        </Alert>
      ) : null}
      <Trouble link={link} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
        {/* until the site has come for our calendar, giving it to them is the next step */}
        {link.sells && !link.fetchedAt ? (
          <>
            <To link={link} />
            <From page={page} />
          </>
        ) : (
          <>
            <From page={page} />
            <To link={link} />
          </>
        )}
      </div>
      <Card
        id="nights"
        title={t("nights.title")}
        className="scroll-mt-24"
        data-testid="link-nights"
      >
        {nights.length === 0 ? (
          <EmptyState title={t("nights.none")} description={t("nights.noneHint", { site })} />
        ) : (
          <ClientMessages namespaces={["calendarLinks.nights"]}>
            <NightsTable
              nights={nights}
              site={site}
              rooms={link.rooms}
              first={FIRST}
              link={page.maySettle ? { id: link.id, propertyId: link.propertyId } : null}
            />
          </ClientMessages>
        )}
      </Card>
      {link.may.remove ? <Remove link={link} /> : null}
      <AutoRefresh everyMs={60_000} />
    </div>
  );
}

/** What needs somebody: a double booking, and a calendar that is empty or cannot be read. */
async function Trouble({ link }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const site = link.name;
  return (
    <>
      {link.doubleBooked > 0 ? (
        <Alert live={false} title={t("clash.title", { n: link.doubleBooked, site })}>
          <Link href="#nights" className="font-semibold underline underline-offset-2">
            {t("clash.open")}
          </Link>
        </Alert>
      ) : null}
      {link.standing === "failing" ? (
        <Alert live={false} title={t("failing.title", { site })} data-testid="link-failing">
          <p>
            {[
              link.problem ? problemText(link.problem, site, t) : null,
              link.readAt
                ? t("failing.worked", { ago: agoText(link.readAt, new Date(), locale, t) })
                : null,
              t("failing.body", { site }),
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
          {link.may.move ? (
            <Link
              href={`/channels/calendars/new?link=${link.id}`}
              className="mt-1 inline-block font-semibold underline underline-offset-2"
            >
              {t("failing.address")}
            </Link>
          ) : null}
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
          {link.may.check ? (
            <form action={openNightsAction} className="mt-2">
              <LinkIds link={link} />
              <SubmitButton
                size="sm"
                variant="outline"
                pendingLabel={t("empty.believing")}
                testId="believe-empty"
              >
                {t("empty.believe")}
              </SubmitButton>
            </form>
          ) : null}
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

/** Their nights, here. */
async function From({ page: { link, everyMinutes } }: { page: CalendarLinkPage }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const site = link.name;
  const left = leftOutLines(link.left, t);
  const paused = link.standing === "paused";
  return (
    <Card title={t("from.title", { site })} className="flex flex-col gap-4" data-testid="from-site">
      <p className="text-sm text-muted">
        {link.readAt
          ? t("from.every", {
              n: everyMinutes,
              ago: agoText(link.readAt, new Date(), locale, t),
            })
          : t("neverRead")}
      </p>
      {link.rooms > 1 ? <p className="text-sm">{t("form.several", { n: link.rooms })}</p> : null}
      {link.may.check ? (
        <LinkSettings
          link={link}
          labels={{
            name: t("name"),
            nameHint: t("nameHint"),
            takeClosed: t("from.takeClosed", { site }),
            takeClosedHint: t("from.takeClosedHint"),
            sameWords: t("from.sameWords", { site }),
            save: t("from.save"),
            saving: t("from.saving"),
            saved: t("from.saved"),
          }}
        />
      ) : null}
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
      {link.may.check || link.may.move ? (
        <div className="flex flex-wrap gap-2 border-t border-border pt-4">
          {link.may.move ? (
            <LinkButton
              size="sm"
              variant="outline"
              href={`/channels/calendars/new?link=${link.id}`}
              data-testid="change-address"
            >
              {t("from.changeAddress")}
            </LinkButton>
          ) : null}
          {link.may.check ? (
            <form action={pauseLinkAction}>
              <LinkIds link={link} />
              <input type="hidden" name="paused" value={paused ? "no" : "yes"} />
              <SubmitButton size="sm" variant="ghost" testId="pause-calendar">
                {t(paused ? "from.resume" : "from.pause")}
              </SubmitButton>
            </form>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** Our nights, there: the half that only the other site can finish. */
async function To({ link }: { link: CalendarLinkView }) {
  const [t, locale] = await Promise.all([getTranslations("calendarLinks"), getLocale()]);
  const site = link.name;
  const now = new Date();
  const fetched = fetchedStanding(link, now);
  const guide = guideFor(link.site);
  const when = link.fetchedAt ? agoText(link.fetchedAt, now, locale, t) : "";
  return (
    <Card
      id="to"
      title={t("to.title", { site })}
      className="flex scroll-mt-24 flex-col gap-4"
      data-testid="to-site"
      data-fetched={fetched}
    >
      {toFinish(fetched) ? (
        <Alert tone="warning" live={false}>
          {t(`to.${fetched}`, { site, ago: when })}
        </Alert>
      ) : (
        <p className="text-sm text-muted">{t(`to.${fetched}`, { site, ago: when })}</p>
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
          <details open={toFinish(fetched)} className="text-sm">
            <summary className="cursor-pointer font-semibold text-accent">{t("to.where")}</summary>
            <ol className="mt-2 flex list-decimal flex-col gap-1 ps-5">
              {guideSteps("give", guide, t).map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="mt-2 text-muted">{t(`guide.rhythm.${guide}`)}</p>
          </details>
          <p className="text-xs text-muted">{t("to.private", { site })}</p>
        </>
      ) : (
        <p className="text-sm">{t("to.notReady")}</p>
      )}
    </Card>
  );
}

async function Remove({ link }: { link: CalendarLinkView }) {
  const t = await getTranslations("calendarLinks");
  const site = link.name;
  return (
    <Card
      title={t("remove.title")}
      description={t(link.sells ? "remove.body" : "remove.own", { site })}
      actions={
        <form action={removeLinkAction}>
          <LinkIds link={link} />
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
      }
    />
  );
}
