import { getLocale, getTranslations } from "next-intl/server";
import type { TaskRow } from "@pms/db";
import { Card, Chip, cn, SubmitButton } from "@/components/ui";
import { day } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { WeekBoard } from "@/server/cleaning-board";
import { endOf } from "@/server/today/cleans";
import { AddButton, Assignee } from "./assignee";
import { taskStateAction } from "./operations.actions";

type Tone = "warning" | "default" | "info" | "success";

/** Where a task stands, in the words on the design's pills. */
function status(x: TaskRow): { key: string; tone: Tone } {
  if (x.state === "inspected") return { key: "inspected", tone: "success" };
  if (x.state === "done") return { key: "done", tone: "success" };
  if (x.state === "on_site") return { key: "inProgress", tone: "info" };
  if (!x.assigneeId) return { key: "needsCleaner", tone: "warning" };
  if (x.state === "accepted") return { key: "accepted", tone: "default" };
  return { key: "scheduled", tone: "default" };
}
const placeOf = (x: TaskRow) => placeName(x.propertyTitle, x.unitName);

async function StateChip({ task }: { task: TaskRow }) {
  const t = await getTranslations("operations.board");
  const s = status(task);
  return (
    <Chip size="sm" color={s.tone} className="shrink-0">
      {t(`state.${s.key}`)}
    </Chip>
  );
}

/** "Same-day turnover · 11:00 to 14:30"; only the beginning where nothing presses that day. */
async function What({ task: x }: { task: TaskRow }) {
  const t = await getTranslations("operations.board");
  const end = endOf(x);
  return (
    <>
      {t(`type.${x.type}`)} ·{" "}
      <bdi dir="ltr" className="whitespace-nowrap">
        {end ? `${x.windowFrom} – ${end}` : x.windowFrom}
      </bdi>
      {x.type === "inspection" && x.arrivalTime
        ? ` ${t("arrival", { time: x.arrivalTime })}`
        : null}
    </>
  );
}

/** Who does it: a choice while that can still change, a name once the clean has begun. */
async function Who({ task: x, board }: { task: TaskRow; board: WeekBoard }) {
  const t = await getTranslations("operations.board");
  const open = x.state === "planned" || x.state === "assigned" || x.state === "accepted";
  if (!open || board.people.length === 0)
    return <span dir="auto">{x.assigneeName ?? t("nobodyYet")}</span>;
  return (
    <Assignee
      clean={{ taskId: x.id, place: placeOf(x), date: x.date }}
      cleanerId={x.assigneeId}
      cleanerName={x.assigneeName}
      accepted={x.state === "accepted"}
      added={x.addedBy !== null}
    />
  );
}

async function TaskCard({ task: x, board }: { task: TaskRow; board: WeekBoard }) {
  const t = await getTranslations("operations");
  const tb = await getTranslations("operations.board");
  const escalation = board.escalations.find((e) => e.taskId === x.id);
  const restock = x.progress
    .filter((p) => p.key.startsWith("restock:") && p.done)
    .map((p) => p.key.slice(8));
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
          <bdi>{placeOf(x)}</bdi>
        </h3>
        <StateChip task={x} />
      </div>
      <p className="mt-1 text-sm text-muted">
        <What task={x} />
      </p>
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
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="task-list">
          <thead className="text-start text-xs text-muted">
            <tr>
              {["col.day", "col.task", "col.what", "cleaner", "col.status"].map((k) => (
                <th key={k} scope="col" className="py-2 pe-3 text-start font-medium">
                  {tb(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {board.tasks.map((x) => (
              <tr
                key={x.id}
                className="border-t border-default"
                data-task={x.id}
                data-state={x.state}
              >
                <td className="py-2 pe-3 whitespace-nowrap">{day(x.date, locale)}</td>
                <td className="py-2 pe-3 font-medium">
                  <bdi>{placeOf(x)}</bdi>
                </td>
                <td className="py-2 pe-3 text-muted">
                  <What task={x} />
                </td>
                <td className="min-w-44 py-1.5 pe-3">
                  <Who task={x} board={board} />
                </td>
                <td className="py-2">
                  <StateChip task={x} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {board.tasks.length === 0 ? (
          <p className="py-3 text-sm text-muted">{t("noTurnovers")}</p>
        ) : null}
      </div>
    </Card>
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
                    <h3 className="font-sans text-xs font-semibold text-muted">{day(d, locale)}</h3>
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
                                <span className="font-medium" dir="auto">
                                  {placeOf(x)}
                                </span>
                                <span className="block text-xs text-muted">
                                  <What task={x} />
                                </span>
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
