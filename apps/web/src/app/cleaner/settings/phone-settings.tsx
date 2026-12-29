import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { setLocaleAction } from "@/app/(console)/shell.actions";
import { loadNoticeChoices } from "@/app/notices.actions";
import Link from "@/components/link";
import { NoticeSettings } from "@/components/notices/settings";
import { Card, buttonClasses } from "@/components/ui";
import { languageName } from "@/lib/format";
import { through } from "@/lib/link";
import { guard } from "@/server/guard";
import { currentLink } from "@/server/link";

/** What reaches a cleaner or a technician, their language, and below it how they came in. */
export async function PhoneSettings({
  languages,
  children,
}: {
  languages: readonly string[];
  children: ReactNode;
}) {
  const [t, tn, tNav, locale, link, { choices, nowIso }] = await Promise.all([
    getTranslations("cleaner"),
    getTranslations("noticeSettings"),
    getTranslations("nav"),
    getLocale(),
    currentLink(),
    guard(() => loadNoticeChoices()),
  ]);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-5 bg-background p-3 pb-10 text-sm">
      <header className="flex min-h-11 items-center gap-2">
        <Link
          href={through(link?.key ?? null, "/cleaner")}
          aria-label={t("settings.back")}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-default hover:bg-default/70"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-5 rtl:-scale-x-100"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <h1 className="text-lg font-bold">{t("settings.title")}</h1>
      </header>
      <section className="flex flex-col gap-3" aria-labelledby="my-notifications">
        <div>
          <h2 id="my-notifications" className="font-semibold">
            {tn("title")}
          </h2>
          <p className="text-muted">{tn("lead")}</p>
        </div>
        <NoticeSettings choices={choices} nowIso={nowIso} />
      </section>
      <Card title={tNav("language")}>
        <form action={setLocaleAction} className="flex flex-wrap gap-2">
          {languages.map((l) => (
            <button
              key={l}
              type="submit"
              name="locale"
              value={l}
              aria-pressed={l === locale}
              className={buttonClasses(l === locale ? "soft" : "outline", "md")}
            >
              {languageName(l, l)}
            </button>
          ))}
        </form>
      </Card>
      {children}
    </main>
  );
}
