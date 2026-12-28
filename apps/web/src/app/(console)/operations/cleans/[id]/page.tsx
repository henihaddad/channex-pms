import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { May, ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import {
  Alert,
  Card,
  Chip,
  cn,
  PageHeader,
  Select,
  SubmitButton,
  TextareaField,
} from "@/components/ui";
import { opens } from "@/lib/console-map";
import { clock, day, longMoment } from "@/lib/format";
import type { CleanView } from "@/server/cleaning";
import { guard } from "@/server/guard";
import { myRights } from "@/server/my-rights";
import { currentSession } from "@/server/session";
import { ShareLink } from "../../cleaners/share";
import { CleanPhotos } from "../photos";
import {
  assignTaskAction,
  finishCleanAction,
  loadClean,
  saveCleanNoteAction,
  taskStateAction,
} from "../../operations.actions";

type Params = { params: Promise<{ id: string }> };
/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadClean(id)));

export async function generateMetadata({ params }: Params) {
  const v = await load((await params).id);
  return { title: `${v.title} · ${day(v.task.date, await getLocale())}` };
}

const OVER = ["done", "inspected", "cancelled"];
const TONE = {
  planned: "warning",
  assigned: "default",
  accepted: "default",
  on_site: "info",
  done: "success",
  inspected: "success",
  cancelled: "default",
} as const;

/**
 * One clean (spec 08 §8.7a; persona: the operations coordinator): who does it, what they ticked
 * and photographed, what they found, and what to tell them before they go.
 */
export default async function CleanPage({ params }: Params) {
  const [{ id }, t, tb, locale] = await Promise.all([
    params,
    getTranslations("cleaners.clean"),
    getTranslations("operations.board"),
    getLocale(),
  ]);
  const v = await load(id);
  const { task: x } = v;
  const over = OVER.includes(x.state);
  const hours =
    x.windowTo >= "23:00"
      ? t("hoursFrom", { from: x.windowFrom })
      : t("hours", { from: x.windowFrom, to: x.windowTo });
  return (
    <div className="flex flex-col gap-5" data-testid="clean" data-state={x.state}>
      <PageHeader
        tabs={false}
        crumb={[
          { href: `/operations?date=${x.date}`, label: tb("title") },
          { label: day(x.date, locale) },
        ]}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <bdi>{v.title}</bdi>
            <Chip color={TONE[x.state]}>{t(`state.${x.state}`)}</Chip>
          </span>
        }
        description={[day(x.date, locale), hours, tb(`type.${x.type}`)].join(" · ")}
        actions={<Next view={v} />}
      />
      {x.guestsLeftAt && !over ? (
        <Alert tone="success" live={false}>
          {tb("guestsLeft", { time: clock(x.guestsLeftAt, x.timezone, locale) })}
        </Alert>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <Checklist view={v} />
          <Problems view={v} />
        </div>
        {/* on a phone, who does it comes first until somebody has begun */}
        <div
          className={cn(
            "flex flex-col gap-5",
            ["planned", "assigned", "accepted"].includes(x.state) && "max-lg:order-first",
          )}
        >
          <Who view={v} />
          {over ? null : <Note view={v} />}
          <Story view={v} />
        </div>
      </div>
    </div>
  );
}

/** The one step that is the host's: to say it is finished, or that it was looked at. */
async function Next({ view: v }: { view: CleanView }) {
  const t = await getTranslations("cleaners.clean");
  const { id, state, assigneeId } = v.task;
  if (state === "done")
    return (
      <May do="turnover:update">
        <form action={taskStateAction}>
          <input type="hidden" name="taskId" value={id} />
          <input type="hidden" name="state" value="inspected" />
          <SubmitButton testId="inspect-clean">{t("inspect")}</SubmitButton>
        </form>
      </May>
    );
  if (!assigneeId || OVER.includes(state)) return null;
  return (
    <May do="turnover:update">
      <form action={finishCleanAction}>
        <input type="hidden" name="taskId" value={id} />
        <SubmitButton variant="secondary" testId="finish-clean">
          {t("finish")}
        </SubmitButton>
      </form>
    </May>
  );
}

async function Checklist({ view: v }: { view: CleanView }) {
  const t = await getTranslations("cleaners.clean");
  const n = v.list.filter((x) => x.done || x.photos.length > 0).length;
  return (
    <Card
      title={t("list.title")}
      description={
        v.list.length > 0 ? t("list.count", { done: n, total: v.list.length }) : t("list.none")
      }
    >
      {v.list.length > 0 ? (
        <ul className="divide-y divide-border" data-testid="clean-list">
          {v.list.map((x) => {
            const done = x.done || x.photos.length > 0;
            return (
              <li key={x.key} className="flex flex-col gap-2 py-2.5" data-done={done}>
                <span className="flex items-start gap-2.5 text-sm">
                  <Tick on={done} />
                  <span className={cn(!done && "text-muted")}>
                    <bdi>{x.label}</bdi>
                    <span className="sr-only"> ({done ? t("list.done") : t("list.notDone")})</span>
                    {x.requiresPhoto && x.photos.length === 0 ? (
                      <span className="block text-xs text-muted">{t("list.photoMissing")}</span>
                    ) : null}
                  </span>
                </span>
                <CleanPhotos of={x.photos} />
              </li>
            );
          })}
        </ul>
      ) : (
        <May do="checklist:manage">
          <Link
            href="/operations/crews"
            className="text-sm font-semibold text-accent hover:underline"
          >
            {t("list.write")}
          </Link>
        </May>
      )}
      {v.needed.length > 0 ? (
        <p className="mt-3 rounded-control bg-warning-soft p-3 text-sm" data-testid="running-out">
          <span className="font-semibold">{t("runningOut")}</span> <bdi>{v.needed.join(", ")}</bdi>
        </p>
      ) : null}
      {v.photos.length > 0 ? (
        <section className="mt-4 flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("photos")}</h3>
          <CleanPhotos of={v.photos} />
        </section>
      ) : null}
    </Card>
  );
}

const Tick = ({ on }: { on: boolean }) => (
  <span
    aria-hidden="true"
    className={cn(
      "mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full border",
      on ? "border-success bg-success text-white" : "border-border-control",
    )}
  >
    {on ? (
      <svg viewBox="0 0 12 12" className="size-2.5" fill="none">
        <path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    ) : null}
  </span>
);

async function Problems({ view: v }: { view: CleanView }) {
  const t = await getTranslations("cleaners.clean");
  if (v.problems.length === 0) return null;
  return (
    <Card title={t("problems.title", { n: v.problems.length })}>
      <ul className="divide-y divide-border">
        {v.problems.map((p) => (
          <li key={p.id} className="flex flex-col gap-2 py-3 first:pt-0" data-testid="problem">
            <span className="flex items-start justify-between gap-3 text-sm">
              <span dir="auto" className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">
                {p.description}
              </span>
              <Chip size="sm" color={p.state === "closed" ? "success" : "warning"}>
                {t(p.state === "closed" ? "problems.closed" : "problems.open")}
              </Chip>
            </span>
            <CleanPhotos of={p.photos} />
          </li>
        ))}
      </ul>
      <Link href="/maintenance" className="text-sm font-semibold text-accent hover:underline">
        {t("problems.all")}
      </Link>
    </Card>
  );
}

async function Who({ view: v }: { view: CleanView }) {
  const [t, locale, session] = await Promise.all([
    getTranslations("cleaners.clean"),
    getLocale(),
    currentSession(),
  ]);
  const { task: x } = v;
  const waiting = x.state === "assigned";
  return (
    <Card title={t("who.title")}>
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          {x.assigneeName ? (
            <>
              <bdi className="font-semibold">{x.assigneeName}</bdi>
              <span className="block text-muted">{t(waiting ? "who.waiting" : "who.yes")}</span>
            </>
          ) : (
            <span className="text-warning-soft-foreground">{t("who.nobody")}</span>
          )}
        </p>
        {waiting && v.share ? (
          <div className="flex flex-wrap gap-2">
            <ShareLink share={v.share} strong />
          </div>
        ) : null}
        {OVER.includes(x.state) ? null : (
          <May do="turnover:assign">
            <form
              // who has it now is what the list starts with
              key={x.assigneeId ?? ""}
              action={assignTaskAction}
              className="flex items-end gap-2"
            >
              <input type="hidden" name="taskId" value={x.id} />
              <Select
                name="assigneeId"
                label={t("who.give")}
                defaultValue={x.assigneeId ?? ""}
                testId="assignee"
                className="min-w-0 flex-1"
              >
                <option value="">{t("who.none")}</option>
                {v.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === session?.userId ? t("who.you", { name: p.name }) : p.name}
                  </option>
                ))}
              </Select>
              <SubmitButton variant="secondary" testId="give-clean">
                {t("who.save")}
              </SubmitButton>
            </form>
          </May>
        )}
        {x.declined.length > 0 ? (
          <ul className="flex flex-col gap-1.5 text-sm" data-testid="declined">
            {x.declined.map((d) => (
              <li key={`${d.by}${d.at}`}>
                {t("who.no", { name: d.name, when: longMoment(d.at, x.timezone, locale) })}
                {d.why ? (
                  <q className="block text-muted" dir="auto">
                    {d.why}
                  </q>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}

async function Note({ view: v }: { view: CleanView }) {
  const t = await getTranslations("cleaners.clean.note");
  return (
    <Card>
      <ReadOnly unless="turnover:update">
        <form
          key={v.task.notes ?? ""}
          action={saveCleanNoteAction}
          className="flex flex-col items-start gap-3"
        >
          <input type="hidden" name="taskId" value={v.task.id} />
          <TextareaField
            name="note"
            label={t("title")}
            description={t("hint")}
            defaultValue={v.task.notes ?? ""}
            rows={3}
            maxLength={2000}
            className="[&_textarea]:[unicode-bidi:plaintext]"
          />
          <SubmitButton size="sm" variant="secondary" pendingLabel={t("saving")} testId="save-note">
            {t("save")}
          </SubmitButton>
        </form>
      </ReadOnly>
    </Card>
  );
}

/** When each thing was said, in the time of the home, and who sleeps there before and after. */
async function Story({ view: v }: { view: CleanView }) {
  const [t, locale, rights] = await Promise.all([
    getTranslations("cleaners.clean.story"),
    getLocale(),
    myRights(),
  ]);
  const { task: x, moments: m } = v;
  const steps = (
    [
      ["accepted", m.acceptedAt],
      ["started", m.startedAt],
      ["finished", m.doneAt],
      ["inspected", m.inspectedAt],
    ] as const
  ).filter((s) => s[1] !== null);
  const stays = (
    [
      ["leaving", x.departingBookingId],
      ["arriving", x.arrivingBookingId],
    ] as const
  ).filter((s) => s[1] !== null && opens(rights, "/reservations"));
  if (steps.length + stays.length === 0) return null;
  return (
    <Card title={t(steps.length > 0 ? "title" : "stays")}>
      <ul className="flex flex-col gap-2 text-sm">
        {steps.map(([k, at]) => (
          <li key={k} className="flex justify-between gap-3" data-step={k}>
            <span>{t(k)}</span>
            <span className="text-muted">{longMoment(at!, x.timezone, locale)}</span>
          </li>
        ))}
        {stays.map(([k, id]) => (
          <li key={k}>
            <Link
              href={`/reservations/${id!}`}
              className="font-semibold text-accent hover:underline"
            >
              {t(k)}
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
