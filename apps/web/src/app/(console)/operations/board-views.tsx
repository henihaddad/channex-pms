import { getLocale, getTranslations } from "next-intl/server";
import { runningOut, stillToDo } from "@pms/core";
import type { TaskRow } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { CameraIcon } from "@/components/photos";
import { Card, Chip, cn, SubmitButton, Table, TBody, Td, Th, THead, Tr } from "@/components/ui";
import { asWritten, comesAt, day } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { WeekBoard } from "@/server/cleaning-board";
import { endOf } from "@/server/today/cleans";
import { WhoSaidNo } from "@/components/today/said-no";
import { AddButton, Assignee } from "./assignee";
import { taskStateAction } from "./operations.actions";
import { SendDay } from "./send-day";

type Tone = "warning" | "default" | "info" | "success";

/** Where a task stands, in the words on the design's pills. */
function status(x: TaskRow): { key: string; tone: Tone } {
  if (x.state === "inspected") return { key: "inspected", tone: "success" };
  if (x.state === "done") return { key: "done", tone: "success" };
  if (x.state === "on_site") return { key: "inProgress", tone: "info" };
  if (x.state === "cancelled") return { key: "cancelled", tone: "default" };
  if (!x.assigneeId) return { key: "needsCleaner", tone: "warning" };
  if (x.state === "accepted") return { key: "accepted", tone: "default" };
  return { key: "scheduled", tone: "default" };
}
export const placeOf = (x: TaskRow) => placeName(x.propertyTitle, x.unitName);

/** The place, which opens everything there is about this clean (OPS-20). */
const PageOf = ({ task: x, className }: { task: TaskRow; className?: string }) => (
  <Link href={`/operations/cleans/${x.id}`} className={cn("hover:underline", className)}>
    <bdi>{placeOf(x)}</bdi>
  </Link>
);

/** What has come from the phone: how much of the list is ticked while they are at it, and photos. */
async function FromThePhone({ task, board }: { task: TaskRow; board: WeekBoard }) {
  const t = await getTranslations("operations.board");
  const tl = await getTranslations("operations.clean.list");
  const ticked = board.soFar[task.id];
  const n = task.photos.length;
  const parts = [
    ticked && ticked.total > 0 ? <span data-testid="so-far">{tl("count", ticked)}</span> : null,
    n > 0 ? (
      <span className="inline-flex items-center gap-1" data-testid="photo-count">
        <CameraIcon className="size-4" />
        {t("photos", { n })}
      </span>
    ) : null,
  ].filter((x) => x !== null);
  return parts.length > 0 ? (
    <Link
      href={`/operations/cleans/${task.id}`}
      className="mt-2 inline-flex flex-wrap items-center gap-x-1.5 text-xs text-muted hover:underline"
    >
      <Dotted parts={parts} />
    </Link>
  ) : null;
}

export async function StateChip({ task }: { task: TaskRow }) {
  const t = await getTranslations("operations.board");
  const s = status(task);
  return (
    <Chip size="sm" color={s.tone} className="shrink-0">
      {t(`state.${s.key}`)}
    </Chip>
  );
}

/** "Same-day turnover · 11:00 to 14:30"; only the beginning where nothing presses that day. */
export async function What({ task: x }: { task: TaskRow }) {
  const t = await getTranslations("operations.board");
  const end = endOf(x);
  return (
    <>
      {t(`type.${x.type}`)} ·{" "}
      <bdi dir="ltr" className="whitespace-nowrap">
        {end ? `${x.windowFrom} – ${end}` : x.windowFrom}
      </bdi>
      {x.type === "inspection" && x.arrivalTime && !x.expectedAt && x.nextArrival === x.date
        ? ` ${t("arrival", { time: x.arrivalTime })}`
        : null}
    </>
  );
}

/**
 * The guests who sleep there next: at what hour on the day itself, once they said so, else on which
 * day. Below it what the team wrote for the cleaner about the stays before and after (OPS-19).
 */
async function Guests({ task: x }: { task: TaskRow }) {
  const t = await getTranslations("operations.board");
  const locale = await getLocale();
  let next: string | null = null;
  if (x.type !== "mid_stay" && x.nextArrival) {
    if (x.nextArrival > x.date) next = t("nextOn", { day: day(x.nextArrival, locale) });
    else if (x.expectedAt) next = t("expected", comesAt(x.expectedAt));
  }
  return (
    <span className="flex flex-col text-xs text-muted">
      {next ? <span className="mt-1">{next}</span> : null}
      {x.told.map((n) => (
        <span key={n.id} className="mt-1 line-clamp-3 wrap-anywhere" data-testid="told">
          {t("told", { note: asWritten([n.body], locale) })}
        </span>
      ))}
    </span>
  );
}

/** Who does it: a choice while that can still change, a name once the clean has begun. */
async function Who({ task: x, board }: { task: TaskRow; board: WeekBoard }) {
  const t = await getTranslations("operations.board");
  const open = x.state === "planned" || x.state === "assigned" || x.state === "accepted";
  if (!open || board.people.length === 0)
    return <span dir="auto">{x.assigneeName ?? t("nobodyYet")}</span>;
  return (
    <>
      <Assignee
        clean={{ taskId: x.id, place: placeOf(x), date: x.date }}
        cleanerId={x.assigneeId}
        cleanerName={x.assigneeName}
        saidNo={x.declined.map((n) => n.by)}
        accepted={x.state === "accepted"}
        added={x.addedBy !== null}
      />
      {x.assigneeId === null ? <WhoSaidNo said={x.declined} /> : null}
    </>
  );
}

async function TaskCard({ task: x, board }: { task: TaskRow; board: WeekBoard }) {
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const escalation = board.escalations.find((e) => e.taskId === x.id);
  const restock = runningOut(x.progress);
  return (
    <div
      className={cn(
        "rounded-card border bg-surface p-4",
        escalation ? "border-warning/60" : "border-default",
      )}
      data-task={x.id}
      data-state={x.state}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-sans text-sm leading-snug font-semibold">
          <PageOf task={x} />
        </h3>
        <StateChip task={x} />
      </div>
      <p className="mt-1 text-sm text-muted">
        <What task={x} />
      </p>
      <Guests task={x} />
      {escalation ? (
        <p className="mt-1 text-xs font-medium text-warning">
          {escalation.minutesLeft > 0
            ? t("countdown", { minutes: escalation.minutesLeft })
            : t("overdue")}
        </p>
      ) : null}
      <div className="mt-2.5 text-sm">
        <Who task={x} board={board} />
      </div>
      {restock.length > 0 ? (
        <p className="mt-2 text-xs text-muted">{tb("restock", { items: restock.join(", ") })}</p>
      ) : null}
      <FromThePhone task={x} board={board} />
      {x.state === "done" && board.people.length > 0 ? (
        <form action={taskStateAction} className="mt-2">
          <input type="hidden" name="taskId" value={x.id} />
          <input type="hidden" name="state" value="inspected" />
          <SubmitButton variant="secondary" size="sm">
            {t("inspect")}
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

/** Four days side by side, one card per clean. */
export async function DaysView({ board, days }: { board: WeekBoard; days: readonly string[] }) {
  const t = await getTranslations("operations.board");
  const locale = await getLocale();
  return (
    <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {days.map((d) => {
        const mine = board.tasks.filter((x) => x.date === d);
        return (
          <div key={d} className="flex flex-col gap-3" data-lane={d}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-sans text-sm font-medium">
                {d === board.today ? `${t("today")} · ` : ""}
                {day(d, locale)} · {mine.length}
              </h2>
              {board.places.length > 0 && d >= board.today ? <AddButton day={d} lane /> : null}
            </div>
            {mine.length === 0 ? (
              <p className="text-sm text-muted">{t("nothing")}</p>
            ) : (
              mine.map((x) => <TaskCard key={x.id} task={x} board={board} />)
            )}
          </div>
        );
      })}
    </section>
  );
}

/** The same seven days as a table. */
export async function ListView({ board }: { board: WeekBoard }) {
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const locale = await getLocale();
  if (board.tasks.length === 0)
    return (
      <Card>
        <p className="text-sm text-muted">{t("noTurnovers")}</p>
      </Card>
    );
  return (
    <Table data-testid="task-list" dense cards="phone">
      <THead>
        <Tr className="hover:bg-transparent">
          {["col.day", "col.task", "col.what", "cleaner", "col.status"].map((k) => (
            <Th key={k} scope="col">
              {tb(k)}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {board.tasks.map((x) => (
          <Tr key={x.id} data-task={x.id} data-state={x.state}>
            <Td className="whitespace-nowrap" card="meta">
              {day(x.date, locale)}
            </Td>
            <Td className="font-medium" card="title">
              <PageOf task={x} />
            </Td>
            <Td className="text-muted" card="meta">
              <What task={x} />
              <Guests task={x} />
            </Td>
            <Td className="sm:min-w-44" card="wide">
              <Who task={x} board={board} />
            </Td>
            <Td card="aside">
              <StateChip task={x} />
            </Td>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}

/** Each person's week, every day in the order that works best (OPS-2), with the way in between. */
export async function PeopleView({ board }: { board: WeekBoard }) {
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const locale = await getLocale();
  // by who they are: two people can have the same name
  const people = [
    ...new Map(board.tasks.map((x) => [x.assigneeId, x.assigneeName ?? ""] as const)),
  ].sort(([a, x], [b, y]) => (a === null ? -1 : b === null ? 1 : x.localeCompare(y)));
  const place = (x: TaskRow) => board.stops[x.id]?.n ?? 99;
  if (people.length === 0) return <p className="text-sm text-muted">{t("noTurnovers")}</p>;
  return (
    <section className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
      {people.map(([id, name]) => {
        const mine = board.tasks.filter((x) => x.assigneeId === id);
        return (
          <Card
            key={id ?? "none"}
            title={`${id === null ? tb("nobodyYet") : name} · ${String(mine.length)}`}
          >
            <div className="flex flex-col gap-4" data-person={name}>
              {[...new Set(mine.map((x) => x.date))].map((d) => {
                const list = mine
                  .filter((x) => x.date === d)
                  .sort((a, b) => place(a) - place(b) || a.windowTo.localeCompare(b.windowTo));
                const late = list.filter((x) => board.stops[x.id]?.late).length;
                return (
                  <section key={d}>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-sans text-xs font-semibold text-muted">
                        {day(d, locale)}
                      </h3>
                      {id !== null &&
                      board.links.includes(id) &&
                      d >= board.today &&
                      list.some(stillToDo) ? (
                        <SendDay who={{ id, name }} date={d} />
                      ) : null}
                    </div>
                    {late > 0 && id !== null ? (
                      <p className="mt-1 text-xs font-medium text-warning">
                        {tb("tooFull", { n: late })}
                      </p>
                    ) : null}
                    <ol className="mt-1 flex flex-col text-sm">
                      {list.map((x) => {
                        const stop = board.stops[x.id];
                        return (
                          <li key={x.id} data-task={x.id} data-state={x.state}>
                            {stop?.travel ? (
                              <p className="ps-14 text-xs text-muted">
                                {tb("way", { n: stop.travel })}
                              </p>
                            ) : null}
                            <div className="flex items-start gap-3 py-1.5">
                              <span className="w-11 shrink-0 tabular-nums" dir="ltr">
                                {stop?.start ?? x.windowFrom}
                              </span>
                              <span className="min-w-0 flex-1">
                                <PageOf task={x} className="font-medium" />
                                <span className="block text-xs text-muted">
                                  <What task={x} />
                                </span>
                                <Guests task={x} />
                              </span>
                              <StateChip task={x} />
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                );
              })}
            </div>
          </Card>
        );
      })}
    </section>
  );
}
