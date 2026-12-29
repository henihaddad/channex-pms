import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Card, Chip, cn, EmptyState, LinkButton, PageHeader, Stat } from "@/components/ui";
import { ClientMessages } from "@/components/client-messages";
import { OperationsPreview } from "@/components/previews";
import { Dotted } from "@/components/dotted";
import { CleansCard } from "@/components/today/cleans-card";
import { guard } from "@/server/guard";
import { day } from "@/lib/format";
import { placeName } from "@/lib/place";
import { AddButton, Assigning } from "./assignee";
import { DaysView, ListView, PeopleView } from "./board-views";
import { loadWeekBoard } from "./operations.actions";

export async function generateMetadata() {
  const t = await getTranslations("operations");
  return { title: t("board.title") };
}

const shift = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const VIEWS = ["board", "list", "cleaner"] as const;
type View = (typeof VIEWS)[number];

/**
 * Operations (design canvas board): four days of turnover cards with who does each one, the
 * week's numbers on top, the open issues below. List and By cleaner show the same seven days.
 */
export default async function OperationsPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; view?: string }>;
}) {
  const { date: qd, view: qv } = await searchParams;
  const view: View = VIEWS.includes(qv as View) ? (qv as View) : "board";
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const locale = await getLocale();
  const w = await guard(() => loadWeekBoard(qd && ISO.test(qd) ? qd : null));
  const { today, from } = w;

  const days = Array.from({ length: 4 }, (_, i) => shift(from, i));
  const cleans = w.tasks.filter((x) => x.type !== "inspection");
  const unassigned = cleans.filter(
    (x) => !x.assigneeId && x.state !== "done" && x.state !== "inspected",
  );
  const inspections = w.tasks.filter((x) => x.type === "inspection");
  const inspectionsLeft = inspections.filter(
    (x) => x.state !== "inspected" && x.state !== "done",
  ).length;
  const openIssues = w.issues.filter((i) => i.state !== "closed");
  const href = (p: Record<string, string>) => {
    const q = new URLSearchParams({
      ...(qd ? { date: qd } : {}),
      ...(view !== "board" ? { view } : {}),
      ...p,
    });
    if (q.get("view") === "board") q.delete("view");
    const s = q.toString();
    return `/operations${s ? `?${s}` : ""}`;
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={tb("title")} description={tb("lead")} titleOnPhone={false} />

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={tb("week")}
          value={
            <span className={unassigned.length ? "text-warning" : undefined}>{cleans.length}</span>
          }
          hint={
            unassigned.length ? tb("weekUnassigned", { n: unassigned.length }) : tb("allAssigned")
          }
        />
        <Stat
          label={tb("issuesOpen")}
          value={String(openIssues.length)}
          hint={
            openIssues.length > 0
              ? tb("repairsNobody", { n: openIssues.filter((i) => !i.assigneeName).length })
              : tb("noIssues")
          }
        />
        <Stat
          label={tb("inspections")}
          value={String(inspections.length)}
          hint={
            inspections.length === 0
              ? tb("noneThisWeek")
              : inspectionsLeft
                ? tb("toDo", { n: inspectionsLeft })
                : tb("allPassed")
          }
        />
        <Stat
          label={tb("cleaners")}
          value={String(w.cleaners.length)}
          hint={
            w.cleaners.length
              ? `${w.cleaners
                  .slice(0, 3)
                  .map((n) => n.split(" ")[0])
                  .join(", ")}${w.cleaners.length > 3 ? `, +${w.cleaners.length - 3}` : ""}`
              : tb("noCleaners")
          }
        />
      </section>

      {w.escalations.length > 0 ? (
        <div
          className="rounded-card border border-warning/50 bg-warning-soft p-3 text-sm"
          data-testid="escalations"
        >
          {w.escalations.map((e) => (
            <p key={e.taskId}>
              {t("escalation", {
                place: e.place,
                level: t.has(`escalationLevel.${e.level}`)
                  ? t(`escalationLevel.${e.level}`)
                  : e.level,
                minutes: Math.max(0, e.minutesLeft),
              })}
            </p>
          ))}
        </div>
      ) : null}

      <ClientMessages
        namespaces={["today", "operations.board", "byLink.share", "byLink.errors", "perPlace"]}
      >
        {w.need ? <CleansCard need={w.need} /> : null}

        <Assigning
          board={{ places: w.places, people: w.people, regular: w.regular, me: w.me, today }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {VIEWS.map((v) => (
                <Link
                  key={v}
                  href={href({ view: v })}
                  className={cn(
                    "rounded-full border px-4 py-1.5 text-sm font-medium",
                    v === view
                      ? "border-foreground bg-foreground text-background"
                      : "border-default bg-surface hover:bg-default",
                  )}
                  aria-current={v === view ? "page" : undefined}
                >
                  {tb(`view.${v}`)}
                </Link>
              ))}
              <span className="inline-flex items-center rounded-full border sm:ms-2 border-default bg-surface p-0.5 text-sm">
                <Link
                  href={href({ date: shift(from, -7) })}
                  className="grid size-8 place-items-center rounded-full text-muted hover:bg-default pointer-coarse:size-11"
                  aria-label={tb("earlier")}
                >
                  <span aria-hidden="true">‹</span>
                </Link>
                <Link
                  href={href({ date: today })}
                  className="inline-flex min-h-8 items-center px-2 text-xs font-medium pointer-coarse:min-h-11"
                  data-testid="board-date"
                >
                  {from === today ? tb("today") : day(from, locale)}
                </Link>
                <Link
                  href={href({ date: shift(from, 7) })}
                  className="grid size-8 place-items-center rounded-full text-muted hover:bg-default pointer-coarse:size-11"
                  aria-label={tb("later")}
                >
                  <span aria-hidden="true">›</span>
                </Link>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href="/cleaner" variant="ghost" size="sm">
                {tb("cleanerPreview")}
              </LinkButton>
              {w.places.length > 0 ? <AddButton day={from > today ? from : today} /> : null}
            </div>
          </div>

          {w.tasks.length === 0 && view === "board" ? (
            <Card>
              <EmptyState
                title={t("emptyTitle")}
                description={t("empty")}
                preview={<OperationsPreview />}
              />
            </Card>
          ) : null}

          {view === "list" ? (
            <ListView board={w} />
          ) : view === "cleaner" ? (
            <PeopleView board={w} />
          ) : w.tasks.length > 0 ? (
            <DaysView board={w} days={days} />
          ) : null}
        </Assigning>
      </ClientMessages>

      <Card
        title={tb("issuesTitle")}
        actions={
          <LinkButton href="/maintenance" size="sm" variant="secondary">
            {tb("allRepairs")}
          </LinkButton>
        }
      >
        {w.issues.length === 0 ? (
          <p className="text-sm text-muted">{tb("noIssues")}</p>
        ) : (
          <ul className="-my-3 divide-y divide-default" data-testid="issues">
            {w.issues.map((i) => (
              <li
                key={i.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_9rem_7rem]"
              >
                <Link href={`/maintenance?issue=${i.id}`} className="font-medium hover:underline">
                  <bdi>{i.description}</bdi>
                </Link>
                <span className="col-start-1 row-start-2 text-xs text-muted">
                  <Dotted
                    parts={[
                      placeName(i.propertyTitle, i.unitName),
                      day(i.createdOn, locale),
                      tb(
                        `via.${i.reportedVia === "guest" || i.reportedVia === "cleaner" || i.reportedVia === "owner" ? i.reportedVia : "staff"}`,
                      ),
                    ]}
                  />
                </span>
                <span className="col-start-1 row-start-3 text-xs text-muted sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:text-sm">
                  {i.assigneeName ?? t("unassigned")}
                </span>
                <span className="col-start-2 row-span-3 row-start-1 justify-self-end sm:col-start-3 sm:row-span-2">
                  <Chip
                    size="sm"
                    color={
                      i.state === "closed" ? "success" : i.state === "open" ? "warning" : "info"
                    }
                  >
                    {tb(
                      `issue.${i.state === "assigned" || i.state === "in_progress" || i.state === "closed" ? i.state : "open"}`,
                    )}
                  </Chip>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
