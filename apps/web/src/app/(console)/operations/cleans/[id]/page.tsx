import { cache, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import type { CleanPhoto, SaidNo } from "@pms/db";
import { howFar, runningOut } from "@pms/core";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import type { PhotoShown } from "@/components/photos";
import {
  Card,
  Chip,
  cn,
  ConfirmSubmit,
  Facts,
  LinkButton,
  PageHeader,
  SubmitButton,
} from "@/components/ui";
import { asWritten, comesAt, commas, day, duration, moment } from "@/lib/format";
import type { CleanPage } from "@/server/clean-page";
import { guard } from "@/server/guard";
import { AutoRefresh } from "../../../auto-refresh";
import { Assignee, Assigning, NeededAfterAll } from "../../assignee";
import { placeOf, StateChip, What } from "../../board-views";
import { AskThem, CleanPhotos, NoteOnClean } from "./clean-parts";
import { loadCleanPage, officeSaysAction } from "./clean.actions";

type Params = { params: Promise<{ id: string }> };
/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadCleanPage(id)));

export async function generateMetadata({ params }: Params) {
  const { task } = await load((await params).id);
  return { title: `${placeOf(task)} · ${day(task.date, await getLocale())}` };
}

const linkLook = "font-semibold text-accent underline-offset-2 hover:underline";

/**
 * One clean (spec 08 OPS-20; persona: the operations coordinator): who does it, what they ticked
 * and photographed, what they found, and what they should know before they go.
 */
export default async function CleanDetail({ params }: Params) {
  const p = await load((await params).id);
  const { task: x } = p;
  const [t, tb, locale] = await Promise.all([
    getTranslations("operations.clean"),
    getTranslations("operations.board"),
    getLocale(),
  ]);
  const begun = x.state === "on_site" || x.state === "done" || x.state === "inspected";
  return (
    <div className="flex flex-col gap-5" data-testid="clean-page" data-state={x.state}>
      {/* ticks and photos arrive while they are at it */}
      <AutoRefresh active={x.state === "on_site"} />
      <PageHeader
        tabs={false}
        crumb={[
          { href: `/operations?date=${x.date}`, label: tb("title") },
          { label: day(x.date, locale) },
        ]}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <bdi>{placeOf(x)}</bdi>
            <StateChip task={x} />
          </span>
        }
        description={
          <>
            {day(x.date, locale)} · <What task={x} />
          </>
        }
        actions={<Next page={p} />}
      />
      <ClientMessages
        namespaces={[
          "today",
          "operations.board",
          "operations.clean",
          "photos",
          "byLink.share",
          "byLink.errors",
          "perPlace",
        ]}
      >
        <Assigning board={{ places: [], people: p.people, regular: {}, me: p.me, today: p.today }}>
          {x.state === "cancelled" ? (
            <Card className="flex flex-col items-start gap-3">
              <p className="text-sm">{t(p.story.skipped ? "notNeeded" : "calledOff")}</p>
              {p.story.skipped && p.can.give ? (
                <NeededAfterAll clean={{ taskId: x.id, place: placeOf(x), date: x.date }} />
              ) : null}
            </Card>
          ) : null}
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-5">
              <TheList page={p} />
              <Problems page={p} />
            </div>
            {/* on a phone, who does it comes first until somebody has begun */}
            <div className={cn("flex min-w-0 flex-col gap-5", !begun && "max-lg:order-first")}>
              {x.state === "cancelled" ? null : <Who page={p} />}
              <Around page={p} />
              <Note page={p} />
              <Story page={p} />
            </div>
          </div>
        </Assigning>
      </ClientMessages>
    </div>
  );
}

/** The one step that is the office's: to say that it is finished, or that they looked at it. */
async function Next({ page: { task: x, today, can } }: { page: CleanPage }) {
  const t = await getTranslations("operations.clean.finish");
  const to = await getTranslations("operations");
  if (!can.change) return null;
  const says = (step: "done" | "inspected", button: ReactNode) => (
    <form action={officeSaysAction}>
      <input type="hidden" name="taskId" value={x.id} />
      <input type="hidden" name="to" value={step} />
      {button}
    </form>
  );
  if (x.state === "done")
    return says("inspected", <SubmitButton testId="inspect-clean">{to("inspect")}</SubmitButton>);
  const theirs = x.state === "assigned" || x.state === "accepted" || x.state === "on_site";
  if (!theirs || x.date > today) return null;
  return says(
    "done",
    <ConfirmSubmit
      variant="secondary"
      size="md"
      title={t("title")}
      body={t("body", { name: x.assigneeName ?? "" })}
      confirmLabel={t("yes")}
      cancelLabel={t("no")}
      testId="finish-clean"
    >
      {t("open")}
    </ConfirmSubmit>,
  );
}

/** Photos as the page shows them, with what each of them is of. */
const shown = (photos: readonly CleanPhoto[], of: string): PhotoShown[] =>
  photos.map((p) => ({
    ...{ id: p.id, takenAt: p.takenAt, of },
    src: `/api/v1/cleans/photos/${p.id}`,
  }));

async function TheList({ page: p }: { page: CleanPage }) {
  const [t, locale] = await Promise.all([getTranslations("operations.clean"), getLocale()]);
  const { task: x, list, can } = p;
  const photos = { zone: x.timezone, taskId: x.id, mayRemove: can.give };
  const supplies = runningOut(x.progress);
  return (
    <Card
      title={t("list.title")}
      description={list.length > 0 ? t("list.count", howFar(list, x.progress)) : t("list.none")}
    >
      {list.length > 0 ? (
        <ul className="-my-2.5 divide-y divide-border" data-testid="clean-list">
          {list.map((it) => (
            <li key={it.key} className="flex flex-col gap-2 py-2.5" data-done={it.done}>
              <span className="flex items-start gap-2.5 text-sm">
                <Tick on={it.done} />
                <span className={cn("min-w-0", !it.done && "text-muted")}>
                  <bdi>{it.label}</bdi>
                  <span className="sr-only"> ({t(it.done ? "list.done" : "list.open")})</span>
                  {it.requiresPhoto && it.photos.length === 0 ? (
                    <span className="block text-xs text-muted">{t("list.photoMissing")}</span>
                  ) : null}
                </span>
              </span>
              <CleanPhotos photos={shown(it.photos, it.label)} {...photos} />
            </li>
          ))}
        </ul>
      ) : can.lists ? (
        <Link href="/operations/crews" className={cn("text-sm", linkLook)}>
          {t("list.write")}
        </Link>
      ) : null}
      {supplies.length > 0 ? (
        <p
          className="mt-2.5 rounded-control bg-warning-soft px-3.5 py-3 text-sm text-warning-soft-foreground"
          data-testid="running-out"
        >
          {t("runningOut", { items: commas(supplies, locale) })}
        </p>
      ) : null}
      {p.photos.length > 0 ? (
        <section
          className="mt-2.5 flex flex-col gap-2 border-t border-border pt-4"
          data-testid="photos-of-home"
        >
          <h3 className="font-sans text-sm font-semibold">{t("photos")}</h3>
          <CleanPhotos photos={shown(p.photos, t("ofHome"))} {...photos} />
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

async function Problems({ page: { task: x, problems, can } }: { page: CleanPage }) {
  const t = await getTranslations("operations.clean");
  const tb = await getTranslations("operations.board.issue");
  if (problems.length === 0) return null;
  return (
    <Card title={t("problems")}>
      <ul className="-my-3 divide-y divide-border">
        {problems.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 py-3" data-testid="problem">
            <span className="flex items-start justify-between gap-3 text-sm">
              <span dir="auto" className="min-w-0 whitespace-pre-line wrap-anywhere">
                {can.repairs ? (
                  <Link href={`/maintenance?issue=${r.id}`} className="font-medium hover:underline">
                    {r.description}
                  </Link>
                ) : (
                  r.description
                )}
              </span>
              <Chip
                size="sm"
                className="shrink-0"
                color={r.state === "closed" ? "success" : r.state === "open" ? "warning" : "info"}
              >
                {tb(r.state)}
              </Chip>
            </span>
            <CleanPhotos
              photos={shown(r.photos, r.description)}
              zone={x.timezone}
              taskId={x.id}
              mayRemove={can.give}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Who does it, what they answered, and who said that they cannot. */
async function Who({ page: p }: { page: CleanPage }) {
  const [t, tb, locale] = await Promise.all([
    getTranslations("operations.clean.who"),
    getTranslations("operations.board"),
    getLocale(),
  ]);
  const { task: x, can } = p;
  const open = x.state === "planned" || x.state === "assigned" || x.state === "accepted";
  const waits = x.state === "assigned";
  const mine = x.assigneeId === p.me && x.state !== "done" && x.state !== "inspected";
  return (
    <Card title={t("title")}>
      <div className="flex flex-col items-start gap-3 text-sm">
        {open && can.give ? (
          <Assignee
            clean={{ taskId: x.id, place: placeOf(x), date: x.date }}
            cleanerId={x.assigneeId}
            cleanerName={x.assigneeName}
            saidNo={x.declined.map((n) => n.by)}
            accepted={x.state === "accepted"}
            added={x.addedBy !== null}
          />
        ) : (
          <bdi className="font-semibold">{x.assigneeName ?? tb("nobodyYet")}</bdi>
        )}
        {waits && !mine ? <p className="text-muted">{t("waits")}</p> : null}
        {waits && p.byLink && x.assigneeId ? (
          <AskThem taskId={x.id} person={{ id: x.assigneeId, name: x.assigneeName ?? "" }} />
        ) : null}
        {mine ? (
          <LinkButton href={`/cleaner?date=${x.date}`} size="sm" variant="secondary">
            {t("mine")}
          </LinkButton>
        ) : null}
        {x.declined.length > 0 ? (
          <ul className="flex w-full flex-col gap-2" data-testid="declined">
            {x.declined.map((n) => (
              <Declined key={n.by} said={n} zone={x.timezone} locale={locale} />
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}

async function Declined({ said: n, zone, locale }: { said: SaidNo; zone: string; locale: string }) {
  const t = await getTranslations("today.cleaners");
  return (
    <li>
      <Dotted parts={[t("saidNo", { who: n.name ?? "" }), moment(n.at, locale, zone)]} />
      {n.why ? (
        <span className="block whitespace-pre-line wrap-anywhere text-muted">
          {asWritten([n.why], locale)}
        </span>
      ) : null}
    </li>
  );
}

/** Whose stay it follows, who comes next, and what the team wrote about them for the cleaner. */
async function Around({ page: { task: x, can } }: { page: CleanPage }) {
  const [t, locale] = await Promise.all([getTranslations("operations.clean.around"), getLocale()]);
  const opens = (id: string | null, words: ReactNode) =>
    id && can.bookings ? (
      <Link href={`/reservations/${id}`} className={linkLook}>
        {words}
      </Link>
    ) : (
      words
    );
  const next = x.nextArrival && day(x.nextArrival, locale);
  const comes = (on: string) =>
    x.expectedAt
      ? t("about", { day: on, ...comesAt(x.expectedAt) })
      : t("from", { day: on, time: x.arrivalTime ?? "" });
  const facts: Array<[ReactNode, ReactNode]> = [];
  if (x.departingBookingId)
    facts.push([t("leave"), opens(x.departingBookingId, t("until", { time: x.windowFrom }))]);
  // the guests of a clean during their stay are there already
  if (x.type !== "mid_stay")
    facts.push([t("next"), next ? opens(x.arrivingBookingId, comes(next)) : t("nobody")]);
  if (facts.length + x.told.length === 0) return null;
  return (
    <Card title={t("title")}>
      <Facts items={facts} />
      {x.told.map((n) => (
        <p key={n.id} className="text-sm wrap-anywhere" data-testid="told">
          <span className="block text-xs text-muted">{t(`told.${n.about}`)}</span>
          <span className="whitespace-pre-line">{asWritten([n.body], locale)}</span>
        </p>
      ))}
    </Card>
  );
}

/** What whoever cleans should know: written until it is finished, read after that. */
async function Note({ page: { task: x, can } }: { page: CleanPage }) {
  const [t, locale] = await Promise.all([getTranslations("operations.clean.note"), getLocale()]);
  const over = x.state === "done" || x.state === "inspected" || x.state === "cancelled";
  if (can.change && !over) return <NoteOnClean taskId={x.id} note={x.notes ?? ""} />;
  return x.notes ? (
    <Card title={t("title")}>
      <p className="text-sm whitespace-pre-line wrap-anywhere">{asWritten([x.notes], locale)}</p>
    </Card>
  ) : null;
}

/** When each thing was said, on the clock of the place. */
async function Story({ page: { task: x, story: s } }: { page: CleanPage }) {
  const [t, locale] = await Promise.all([getTranslations("operations.clean.story"), getLocale()]);
  const when = (at: string) => moment(at, locale, x.timezone);
  const minutes =
    s.startedAt && s.doneAt ? (Date.parse(s.doneAt) - Date.parse(s.startedAt)) / 60_000 : 0;
  const steps: Array<[ReactNode, ReactNode]> = [];
  const add = (what: string, ...facts: ReactNode[]) =>
    steps.push([t(what), <Dotted key={what} parts={facts} />]);
  const by = (who: string | null) => who && t("by", { who });
  if (s.acceptedAt) add("accepted", when(s.acceptedAt));
  if (s.startedAt) add("started", when(s.startedAt));
  if (s.doneAt)
    add(
      "done",
      when(s.doneAt),
      minutes >= 1 && t("took", { time: duration(minutes, locale) }),
      by(s.doneBy),
    );
  if (s.inspectedAt) add("inspected", when(s.inspectedAt));
  if (s.cancelledAt && x.state === "cancelled")
    add("cancelled", when(s.cancelledAt), by(s.skippedBy));
  return steps.length > 0 ? (
    <Card title={t("title")} data-testid="clean-story">
      <Facts items={steps} />
    </Card>
  ) : null;
}
