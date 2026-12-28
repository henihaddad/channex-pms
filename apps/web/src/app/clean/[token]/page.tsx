import type { ReactNode } from "react";
import { headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import {
  baseUrl,
  CLEANER_LANGUAGES,
  cleanerLanguage,
  LocalDate,
  type CleanerLanguage,
} from "@pms/core";
import type { CleanerJob } from "@pms/jobs";
import { AutoRefresh } from "@/app/(console)/auto-refresh";
import { Hero, Sheet } from "@/app/(guest)/letter";
import { CopyButton } from "@/components/copy-button";
import { Brand, SiteHeader, SiteMain } from "@/components/site";
import { AnchorButton } from "@/components/ui";
import { RTL_LOCALES } from "@/i18n/request";
import { day } from "@/lib/format";
import { cleanPageAt, fromTheTeam } from "@/server/clean-link";
import { container } from "@/server/container";
import { asApp } from "@/lib/as-app";
import { phoneKey } from "@/server/phone";
import {
  CLEAN_WORDS,
  cleanerPhoneWords,
  cleanWords,
  LANGUAGE_NAMES,
} from "@/components/clean-words";
import { CleanerJobs, Language, OnThisPhone, Opened, type Group } from "./cleaner-page";
import { OutboxProvider } from "./outbox";

type Params = { params: Promise<{ token: string }> };

/** The languages of the browser, for an address that names nobody. */
async function theirLanguage(): Promise<CleanerLanguage> {
  const accept = (await headers()).get("accept-language") ?? "";
  const tag = accept
    .split(",")
    .map((x) => x.trim().slice(0, 2).toLowerCase())
    .find((x) => (CLEANER_LANGUAGES as readonly string[]).includes(x));
  return cleanerLanguage(tag);
}

/** A link in a chat unfolds with the host's name and nothing about the homes. */
export async function generateMetadata({ params }: Params) {
  const { token } = await params;
  const page = await cleanPageAt(token);
  const t = cleanWords(page ? cleanerLanguage(page.cleaner.language) : await theirLanguage());
  return {
    ...(page ? asApp(`/clean/${token}/app.webmanifest`, t("title")) : {}),
    title: page ? { absolute: `${t("title")} · ${page.host}` } : t("invalid.title"),
    robots: { index: false, follow: false },
    // the address is the key to the page: no other site is told it
    referrer: "same-origin" as const,
  };
}

const groupOf = (j: CleanerJob): Group =>
  j.date < j.today
    ? "late"
    : j.date === j.today
      ? "today"
      : j.date === LocalDate.parse(j.today).plusDays(1).toString()
        ? "tomorrow"
        : "later";

/**
 * The page of somebody who cleans and has no account (spec 08 §8.7a; persona: the cleaner): their
 * jobs, today's first, with the one next thing to press under each. It speaks their language,
 * whatever this browser is set to, and works on with what it has when the signal goes.
 */
export default async function CleanPage({ params }: Params) {
  const { token } = await params;
  const page = await cleanPageAt(token);
  if (!page) {
    const locale = await theirLanguage();
    const t = cleanWords(locale);
    return (
      <Frame locale={locale} skip={t("skip")} brand="OTAbridge">
        <Hero title={t("invalid.title")} testId="clean-invalid" />
        <Sheet>
          <p className="text-sm leading-relaxed text-muted">{t("invalid.line")}</p>
        </Sheet>
      </Frame>
    );
  }
  const { cleaner, host, jobs } = page;
  const locale = cleanerLanguage(cleaner.language);
  const t = cleanWords(locale);
  const [c, team, publicKey] = await Promise.all([container(), fromTheTeam(), phoneKey()]);
  const groups: Record<Group, CleanerJob[]> = { late: [], today: [], tomorrow: [], later: [] };
  for (const j of jobs) groups[groupOf(j)].push(j);
  const next = [...groups.tomorrow, ...groups.later][0];
  const feed = `${baseUrl(c.config.NEXT_PUBLIC_APP_URL)}/clean/${token}/calendar.ics`;
  const month = (iso: string) =>
    new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(
      new Date(`${iso}-15T00:00:00Z`),
    );
  const finished = page.finished.filter((x) => x.n > 0);
  return (
    <NextIntlClientProvider locale={locale} messages={{ clean: CLEAN_WORDS[locale] }}>
      <OutboxProvider>
        <Frame
          locale={locale}
          skip={t("skip")}
          brand={host}
          nav={
            <Language
              token={token}
              value={locale}
              options={CLEANER_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] }))}
            />
          }
        >
          {team ? null : <Opened token={token} />}
          <AutoRefresh everyMs={5 * 60_000} />
          <Hero
            eyebrow={t("hello", { name: cleaner.name })}
            title={t("today", { n: groups.today.length })}
            {...(groups.today.length === 0
              ? {
                  line: next
                    ? t("next", { date: day(next.date, locale), home: next.title })
                    : t("nothing"),
                }
              : {})}
            testId="clean-hero"
          />
          <CleanerJobs token={token} host={host} groups={groups} />
          {team ? null : (
            <OnThisPhone
              token={token}
              who={cleaner.id}
              publicKey={publicKey}
              title={t("phone.title")}
              words={cleanerPhoneWords(CLEAN_WORDS[locale])}
            />
          )}
          <Sheet>
            <div>
              <h2 className="text-[15px] font-bold">{t("calendar.title")}</h2>
              <p className="mt-1 text-sm leading-relaxed text-muted">{t("calendar.line")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <AnchorButton
                href={feed.replace(/^https?:/, "webcal:")}
                size="sm"
                data-testid="calendar-open"
              >
                {t("calendar.open")}
              </AnchorButton>
              <CopyButton
                value={feed}
                label={t("calendar.copy")}
                copied={t("calendar.copied")}
                testId="calendar-copy"
              />
            </div>
            <p className="text-xs leading-relaxed text-muted">{t("calendar.google")}</p>
          </Sheet>
          {finished.length > 0 ? (
            <p className="text-sm text-muted" data-testid="finished">
              {finished.map((x) => t("finished", { month: month(x.month), n: x.n })).join(" · ")}
            </p>
          ) : null}
          <p className="text-xs leading-relaxed text-muted">{t("foot")}</p>
        </Frame>
      </OutboxProvider>
    </NextIntlClientProvider>
  );
}

function Frame({
  locale,
  skip,
  brand,
  nav,
  children,
}: {
  locale: CleanerLanguage;
  skip: string;
  brand: string;
  nav?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      lang={locale}
      dir={RTL_LOCALES.has(locale) ? "rtl" : "ltr"}
      className="flex min-h-screen flex-col bg-background text-start"
      data-testid="clean-page"
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-10 focus:rounded-xl focus:bg-surface focus:p-2 focus:shadow-surface"
      >
        {skip}
      </a>
      <SiteHeader brand={<Brand name={brand} />}>{nav}</SiteHeader>
      <SiteMain id="main" className="flex max-w-[560px] flex-col gap-4 pt-6 pb-12 sm:pt-10">
        {children}
      </SiteMain>
    </div>
  );
}
