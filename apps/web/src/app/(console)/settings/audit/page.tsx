import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import { Card, EmptyState, LinkButton, SectionTitle } from "@/components/ui";
import { activityKeys, isArea } from "@/lib/activity";
import { clock, day, shortStay } from "@/lib/format";
import { guard } from "@/server/guard";
import type { ActivityEntry } from "@/server/activity";
import { loadActivity } from "./audit.actions";
import { ActivityFilters, CheckLog } from "./filters";

export async function generateMetadata() {
  const t = await getTranslations("audit");
  return { title: t("title") };
}

/**
 * Who did what, and to what, in words (spec 02 §2.6, spec 13). Persona: `org_owner` and
 * `org_admin` asking "who changed this price?", finance checking who approved a payout.
 */
export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const t = await getTranslations("audit");
  const locale = await getLocale();
  const before = /^\d{1,15}$/.test(sp.before ?? "") ? Number(sp.before) : undefined;
  const area = isArea(sp.area) ? sp.area : undefined;
  const opened = sp.opened === "1";
  const who = sp.who ?? "";
  const { entries, older, people, keys, zone } = await guard(() =>
    loadActivity({ who, area, opened, before }),
  );
  const what = (e: ActivityEntry) => {
    const key = activityKeys(e.action, e.kind).find((k) => t.has(`what.${k}`));
    return key ? t(`what.${key}`) : t("what.other");
  };
  const by = ({ who: w }: ActivityEntry) =>
    w.type === "user"
      ? (w.name ?? t("somebody"))
      : w.type === "key" || w.type === "app"
        ? t(w.type === "app" ? "viaApp" : "viaKey", { name: w.name ?? "" })
        : t(w.type === "support" ? "support" : w.type === "guest" ? "guest" : "itself");
  const days = new Map<string, ActivityEntry[]>();
  for (const e of entries) {
    const date = new Date(e.at).toLocaleDateString("en-CA", { timeZone: zone });
    days.set(date, [...(days.get(date) ?? []), e]);
  }
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries({ who, area, opened: opened ? "1" : "" }))
    if (v) query.set(k, v);
  const at = (seq: number | null) => {
    const q = new URLSearchParams(query);
    if (seq !== null) q.set("before", String(seq));
    return q.size > 0 ? `/settings/audit?${q.toString()}` : "/settings/audit";
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <SectionTitle>{t("title")}</SectionTitle>
        <p className="max-w-prose text-sm text-muted">{t("lead")}</p>
      </div>
      <ClientMessages namespaces={["audit"]}>
        <ActivityFilters who={who} area={area ?? ""} opened={opened} people={people} keys={keys} />
        {entries.length === 0 ? (
          <Card>
            <EmptyState title={t("emptyTitle")} description={t("empty")} />
          </Card>
        ) : (
          [...days].map(([date, list]) => (
            <Card key={date} title={day(date, locale)}>
              <ul className="-my-3 divide-y divide-border text-sm">
                {list.map((e) => (
                  <li
                    key={e.seq}
                    data-testid="activity"
                    data-action={e.action}
                    className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3 py-3 sm:grid-cols-[3.25rem_minmax(0,1fr)_minmax(0,14rem)]"
                  >
                    <time dateTime={e.at} className="text-muted tabular-nums">
                      {clock(e.at, zone, locale)}
                    </time>
                    <span className="min-w-0 wrap-anywhere">
                      <Dotted
                        parts={[
                          <span key="what" className="font-medium">
                            {what(e)}
                          </span>,
                          e.about && <Subject key="about" about={e.about} locale={locale} />,
                        ]}
                      />
                    </span>
                    <span className="col-start-2 min-w-0 text-muted wrap-anywhere sm:col-start-3 sm:text-end">
                      <bdi>{by(e)}</bdi>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ))
        )}
        {(older !== null || before !== undefined) && (
          <nav className="flex flex-wrap gap-2" aria-label={t("pages")}>
            {before !== undefined && <LinkButton href={at(null)}>{t("newest")}</LinkButton>}
            {older !== null && (
              <LinkButton href={at(older)} data-testid="activity-older">
                {t("older")}
              </LinkButton>
            )}
          </nav>
        )}
        <Card title={t("checkTitle")} description={t("checkLead")}>
          <CheckLog />
        </Card>
      </ClientMessages>
    </div>
  );
}

function Subject({
  about,
  locale,
}: {
  about: NonNullable<ActivityEntry["about"]>;
  locale: string;
}) {
  const dates =
    about.from && about.to
      ? shortStay(about.from, about.to, locale)
      : about.day
        ? day(about.day, locale)
        : null;
  const words = (
    <>
      {about.name && <bdi>{about.name}</bdi>}
      {about.name && dates && ", "}
      {dates}
    </>
  );
  return about.href ? (
    <Link href={about.href} className="hover:underline">
      {words}
    </Link>
  ) : (
    <span>{words}</span>
  );
}
