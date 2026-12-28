import { Suspense } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AUTOPILOT_LANGUAGES, AUTOPILOT_TOPICS, type AutopilotTopic } from "@pms/core";
import { AutopilotIcon } from "@/components/autopilot-bubbles";
import {
  reasonTexts,
  sourcesText,
  thingTitle,
  writeHref,
  type Sourced,
} from "@/components/autopilot-text";
import { May } from "@/components/doors";
import Link from "@/components/link";
import type { Say } from "@/components/smart-pricing-text";
import { Card, Chip, cn, EmptyState, LinkButton, PageHeader, Stat } from "@/components/ui";
import { clock, dateThere, day } from "@/lib/format";
import { LOOK_BACK_DAYS, type AutopilotOverview } from "@/server/autopilot";
import { guard } from "@/server/guard";
import { loadAutopilot, loadLookBack } from "./autopilot.actions";
import { Ladder } from "./ladder";
import { Listings } from "./listings";
import { LookBack } from "./look-back";
import { RulesForm } from "./rules-form";
import { TryIt } from "./try-it";

export async function generateMetadata() {
  const t = await getTranslations("autopilot");
  return { title: t("title") };
}

/**
 * The inbox autopilot (spec 09 §9.11): how far it may go, what it did and why, what it would
 * have done last month, and what is missing from the guide. The proof comes before the switch
 * matters: nothing here has to be believed.
 */
export default async function AutopilotPage() {
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadAutopilot()),
    getTranslations("autopilot"),
    getLocale(),
    getMessages(),
  ]);
  const { settings, listings } = view;
  if (listings.length === 0)
    return (
      <div className="space-y-5">
        <PageHeader title={t("title")} description={t("lead")} />
        <Card>
          <EmptyState
            title={t("noListings.title")}
            description={t("noListings.body")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("noListings.action")}
              </LinkButton>
            }
          />
        </Card>
      </div>
    );

  const covered = Object.fromEntries(
    AUTOPILOT_TOPICS.map((topic) => [
      topic,
      listings.filter((l) => l.topics.includes(topic)).length,
    ]),
  ) as Record<AutopilotTopic, number>;
  const active = listings.some((l) => l.mode !== "off");
  // the language most guides are written in: that is where "write it" should open
  const written = listings.flatMap((l) => l.languages);
  const guideLocale =
    [...new Set(written)].sort(
      (a, b) => written.filter((x) => x === b).length - written.filter((x) => x === a).length,
    )[0] ??
    AUTOPILOT_LANGUAGES.find((l) => l === locale) ??
    "en";

  return (
    <div className="space-y-5" data-testid="autopilot">
      <PageHeader title={t("title")} description={t("lead")} />
      {/* the root layout sends only a few namespaces to the client; these parts need their own */}
      <NextIntlClientProvider
        locale={locale}
        messages={{
          autopilot: messages.autopilot,
          guides: { sections: (messages.guides as { sections: Record<string, string> }).sections },
        }}
      >
        <Ladder settings={settings} drafts={view.stats.drafts} />
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex min-w-0 flex-col gap-5">
            {active || view.log.length > 0 ? <Log view={view} /> : null}
            <Suspense
              fallback={
                <Card title={t("back.title", { days: LOOK_BACK_DAYS })}>
                  <p className="text-sm text-muted">{t("back.loading")}</p>
                </Card>
              }
            >
              <Past
                guideLocale={guideLocale}
                // once it answers for real, the log is the better proof
                rehearsal={settings.mode !== "send" || view.log.length < ENOUGH_LOG}
              />
            </Suspense>
            <Listings listings={listings} guideLocale={guideLocale} />
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            <TryIt
              listings={listings.map((l) => ({
                id: l.id,
                title: l.title,
                early: l.topics.includes("early_check_in"),
              }))}
              guideLocale={guideLocale}
            />
            <Card title={t("promise.title")}>
              <ul className="flex flex-col gap-2.5 text-sm">
                {(["words", "person", "steps", "log"] as const).map((k) => (
                  <li key={k} className="flex gap-2.5">
                    <AutopilotIcon name="done" size={16} className="mt-0.5 text-accent" />
                    <span>{t(`promise.${k}`)}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <RulesForm settings={settings} covered={covered} listings={listings.length} />
          </div>
        </div>
      </NextIntlClientProvider>
    </div>
  );
}

const ENOUGH_LOG = 20;

/** The look-back and its list of gaps read a month of messages: the page does not wait for them. */
async function Past({ guideLocale, rehearsal }: { guideLocale: string; rehearsal: boolean }) {
  const [data, t, locale] = await Promise.all([
    guard(() => loadLookBack()),
    getTranslations("autopilot"),
    getLocale(),
  ]);
  return (
    <>
      {rehearsal ? <LookBack data={data} days={LOOK_BACK_DAYS} guideLocale={guideLocale} /> : null}
      {data.messages > 0 ? (
        <Card title={t("missing.title")} description={t("missing.sub")}>
          {data.missing.length === 0 ? (
            <p className="text-sm text-muted">{t("missing.none")}</p>
          ) : (
            <ul className="divide-y divide-border" data-testid="autopilot-missing">
              {data.missing.map((m) => {
                const [first] = m.listings;
                return first ? (
                  <li
                    key={`${m.topic}:${m.subject ?? ""}`}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0"
                  >
                    <span className="min-w-0 flex-1 basis-52">
                      <span className="block text-sm font-semibold">
                        {thingTitle(m, t as unknown as Say, locale)}
                      </span>
                      <span className="block text-xs text-muted">
                        {t("missing.asked", { n: m.count })} · <bdi>{first.title}</bdi>
                        {m.listings.length > 1
                          ? ` ${t("missing.more", { n: m.listings.length - 1 })}`
                          : ""}
                      </span>
                    </span>
                    <May do="property:publish_content">
                      <LinkButton href={writeHref(first.id, m.topic, guideLocale)} size="sm">
                        {t("missing.write")}
                      </LinkButton>
                    </May>
                  </li>
                ) : null;
              })}
            </ul>
          )}
        </Card>
      ) : null}
    </>
  );
}

const TONE = {
  waiting: "accent",
  ready: "accent",
  held: "default",
  sent: "success",
  used: "success",
  stopped: "warning",
  passed: "default",
  closed: "default",
} as const;

/** Every message with what became of it and why: the promise of the page, kept in the open. */
async function Log({ view }: { view: AutopilotOverview }) {
  const [t, tg, locale] = await Promise.all([
    getTranslations("autopilot"),
    getTranslations("guides"),
    getLocale(),
  ]);
  const say = t as unknown as Say;
  const { byState, wrong } = view.stats;
  const left = byState.held + byState.ready + byState.passed + byState.stopped;
  const from = (parts: readonly Sourced[]) =>
    t("thread.from", {
      sources: sourcesText(parts, say, (k) => tg(`sections.${k}`), locale),
    });
  return (
    <Card title={t("log.title")} description={t("log.sub", { days: LOOK_BACK_DAYS })}>
      {view.log.length === 0 ? (
        <p className="text-sm text-muted">{t("log.none")}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat
              label={t("log.counts.sent")}
              value={String(byState.sent)}
              hint={wrong > 0 ? `${String(wrong)} ${t("log.counts.wrong")}` : undefined}
              testId="log-sent"
            />
            <Stat label={t("log.counts.used")} value={String(byState.used)} testId="log-used" />
            <Stat label={t("log.counts.held")} value={String(left)} testId="log-left" />
            <Stat label={t("log.counts.closed")} value={String(byState.closed)} />
          </div>
          <ul
            className="scrollbar mt-4 max-h-[30rem] divide-y divide-border overflow-y-auto"
            data-testid="autopilot-log"
          >
            {view.log.map((d) => {
              const [why] = reasonTexts(d.reasons, say, locale);
              const good = d.state === "sent" || d.state === "used" || d.state === "waiting";
              return (
                <li key={d.id} className="py-3 first:pt-0" data-testid="autopilot-log-row">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="text-sm">
                      <Link
                        href={`/inbox?view=all&thread=${d.threadId}`}
                        className="font-semibold hover:underline"
                      >
                        <bdi>{d.guestName ?? t("back.open")}</bdi>
                      </Link>
                      <span className="text-xs text-muted">
                        {" "}
                        · <bdi>{d.propertyTitle}</bdi> · {day(dateThere(d.at, d.timezone), locale)},{" "}
                        {clock(d.at, d.timezone, locale)}
                      </span>
                    </span>
                    <Chip size="sm" color={d.wrong ? "danger" : TONE[d.state]}>
                      {t(`log.states.${d.state}`)}
                      {d.wrong ? ` · ${t("log.wrong")}` : d.edited ? ` · ${t("log.edited")}` : ""}
                    </Chip>
                  </div>
                  <p className="mt-1 truncate text-sm text-muted">
                    <bdi>{d.question}</bdi>
                  </p>
                  {d.state !== "closed" ? (
                    <p className={cn("mt-0.5 text-xs", good ? "text-muted" : "text-foreground")}>
                      {good && d.parts.length > 0 ? from(d.parts) : why}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}
