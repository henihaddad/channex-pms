"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CLEAN_PHOTOS, leftToDo, LocalDate, localTime } from "@pms/core";
import type { CleanPhoto } from "@pms/db";
import { announce, Button, Label, TextareaField, cn } from "@/components/ui";
import { day } from "@/lib/format";
import { unshelve } from "@/lib/photo-shelf";
import { placeName } from "@/lib/place";
import { CannotDo, Notes, QUIET, useCleanWords } from "./clean-parts";
import { AddPhotos, MyPhotos, OF_HOME } from "./clean-photos";
import { Directions, FOCUS, GetIn, NextCode, TAP } from "./phone";
import { newId, type Task, type Ticking } from "./kept";

/**
 * Supplies a cleaner can flag with one tap; anything else goes through "Something else". A flag is
 * stored as the words the cleaner saw (`restock:Toilet paper`), as a typed one is, so the office
 * reads it back as written.
 */
const RESTOCK = ["toiletPaper", "dishwasherTabs", "coffeePods", "soap", "binBags"] as const;

export type CleanStep =
  | { state: "accepted" | "on_site" }
  | { state: "done"; progress: Task["progress"] }
  /** They cannot do it (CLN-5). */
  | { state: "declined"; why?: string };
type Problem = Task["problems"][number];

/** One clean (spec 08 §8.7): where, until when, the list to tick off, and what is missing there. */
export function CleanCard({
  task,
  nowMs,
  photosAt,
  waits,
  onStep,
  onTicks,
  onCode,
  onProblem,
  onPhoto,
  onRemovePhoto,
}: {
  task: Task;
  nowMs: number;
  /** Where the office shows the photos. */
  photosAt: string;
  /** The photos and the problems the office has not got yet. */
  waits: ReadonlySet<string>;
  onStep: (step: CleanStep) => void;
  /** Ticks stay on the phone until the clean is done. */
  onTicks: (change: Ticking) => void;
  /** The office hears of the next guest's code at once: the guest is told it from then on. */
  onCode: (codeId: string, set: boolean) => void;
  onProblem: (problem: Problem, photos: CleanPhoto[]) => void;
  onPhoto: (photo: CleanPhoto) => void;
  onRemovePhoto: (id: string) => void;
}) {
  const t = useTranslations("cleaner");
  const locale = useLocale();
  const [telling, setTelling] = useState(false);

  /** Ticked, or not any more; `done` says which of the two, else it is the other one of now. */
  const toggle = (key: string, done?: boolean) =>
    onTicks((now) => {
      const cur = now.find((p) => p.key === key);
      return [...now.filter((p) => p.key !== key), { ...cur, key, done: done ?? !cur?.done }];
    });
  const { kind, hours, next } = useCleanWords();
  /** Days since the clean, where it is: 0 on the day itself, and nothing begins before it. */
  const ago = LocalDate.parse(task.date).daysUntil(
    LocalDate.parse(localTime(nowMs, task.timezone).date),
  );
  const stateLabel = (state: string) => (t.has(`state.${state}`) ? t(`state.${state}`) : state);
  const restockLabels: string[] = RESTOCK.map((k) => t(`supply.${k}`));
  const toggleRestock = (item: string) => toggle(`restock:${item}`);

  const open = leftToDo(
    task.checklist,
    task.progress,
    task.photos.map((p) => p.itemKey),
  ).length;
  // the next guest's code is one more thing on the list, wherever this clean puts it on the door
  const code = task.nextCode;
  const ticked = (key: string) => task.progress.find((p) => p.key === key)?.done;
  const codeState = !code
    ? null
    : ticked(`nocode:${code.codeId}`)
      ? "cannot"
      : (ticked(`code:${code.codeId}`) ?? code.set)
        ? "set"
        : "open";
  const total = task.checklist.length + (code ? 1 : 0);
  const left = open + (codeState === "open" ? 1 : 0);
  const done = total - left;
  const needed = task.progress
    .filter((p) => p.key.startsWith("restock:") && p.done)
    .map((p) => p.key.slice(8));
  const extra = needed.filter((n) => !restockLabels.includes(n));
  const supplyId = `supply-${task.id}`;
  const room = CLEAN_PHOTOS.perClean - task.photos.length;
  const shows = { at: photosAt, zone: task.timezone, waits };
  const stepOf = new Map(task.checklist.map((c) => [c.key, c.label]));
  // of a finished clean every photo is in one place; while they work, a step has its own
  const working = task.state === "on_site";
  const ofHome = task.photos.filter((p) => p.issueId === null && !(working && p.itemKey));
  const mayAdd = working || (task.state === "done" && ago <= 1);
  const home =
    mayAdd || ofHome.length > 0 ? (
      <div className="flex flex-col gap-2 rounded-card border border-default p-3">
        <div>
          <p className="font-semibold">{t("photos.title")}</p>
          {mayAdd ? <p className="text-xs text-muted">{t("photos.hint")}</p> : null}
        </div>
        <MyPhotos
          photos={ofHome}
          of={(p) => (p.itemKey && stepOf.get(p.itemKey)) ?? t("photos.ofHome")}
          {...shows}
          onRemove={working ? onRemovePhoto : undefined}
        />
        {mayAdd ? (
          <AddPhotos
            of={OF_HOME}
            room={room}
            label={t("photos.add")}
            onTaken={onPhoto}
            testId="photos-home"
          />
        ) : null}
      </div>
    ) : null;
  const problems =
    task.problems.length > 0 ? (
      <div className="flex flex-col gap-2 rounded-card bg-default p-3" data-testid="reported">
        <p className="text-xs font-semibold">{t("reported")}</p>
        <ul className="flex flex-col gap-3">
          {task.problems.map((p) => (
            <li key={p.id} className="flex flex-col gap-1.5">
              <p dir="auto" className="whitespace-pre-line wrap-anywhere">
                {p.description}
              </p>
              {waits.has(p.id) ? <p className="text-xs text-muted">{t("reportWaits")}</p> : null}
              <MyPhotos
                photos={task.photos.filter((x) => x.issueId === p.id)}
                of={p.description}
                {...shows}
                onRemove={working ? onRemovePhoto : undefined}
              />
            </li>
          ))}
        </ul>
      </div>
    ) : null;
  // a day that is over cannot be given to anybody else
  const cannot =
    ago > 0 ? null : (
      <CannotDo
        id={task.id}
        onSay={(why) => onStep({ state: "declined", ...(why ? { why } : {}) })}
      />
    );
  return (
    <section
      className="overflow-hidden rounded-card border border-default bg-surface shadow-sm"
      data-testid="cleaner-task"
      data-state={task.state}
    >
      <div className="border-t-4 border-accent bg-foreground p-4 text-background">
        <div className="flex items-center justify-between text-xs text-background/75">
          <span>
            {day(task.date, locale)} · {hours(task)}
          </span>
          {total ? (
            <span className="font-medium text-background">{t("progress", { done, total })}</span>
          ) : null}
        </div>
        <h3 className="mt-1 text-xl font-bold">
          <bdi>{placeName(task.propertyTitle, task.unitName)}</bdi>
        </h3>
        <p className="mt-1 text-xs text-background/75">
          {kind(task)}
          {task.isSameDay && task.type !== "changeover" ? ` · ${t("sameDay")}` : ""}
          {` · ${next(task)}`}
        </p>
        {task.travel ? (
          <p className="mt-1 text-xs text-background/75">{t("way", { n: task.travel })}</p>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-soft-foreground">
            {stateLabel(task.state)}
          </span>
          <Directions address={task.address} dark />
        </div>
      </div>
      <div className="flex flex-col gap-3 p-3">
        <Notes clean={task} />
        <GetIn ways={task.waysIn} />
        {task.state === "assigned" ? (
          <Button
            className="w-full"
            variant="primary"
            size="lg"
            onClick={() => onStep({ state: "accepted" })}
            data-testid="accept"
          >
            {t("accept")}
          </Button>
        ) : null}
        {/* whoever is there already does not have to say yes first */}
        {task.state === "accepted" || (task.state === "assigned" && ago === 0) ? (
          <Button
            className="w-full"
            variant={task.state === "accepted" ? "primary" : "secondary"}
            size="lg"
            onClick={() => onStep({ state: "on_site" })}
            data-testid="on-site"
          >
            {t("onSite")}
          </Button>
        ) : null}
        {task.state === "assigned" || task.state === "accepted" ? cannot : null}
        {working ? (
          <>
            <ul className="flex flex-col rounded-card border border-default empty:hidden">
              {task.checklist.map((c) => {
                const p = task.progress.find((x) => x.key === c.key);
                const proof = task.photos.filter((x) => x.itemKey === c.key);
                return (
                  <li
                    key={c.key}
                    className="flex flex-col gap-1.5 border-b border-default px-3 py-1.5 last:border-b-0"
                  >
                    <div className="flex items-center gap-3">
                      <Label className={cn(TAP, "flex flex-1 items-center gap-3")}>
                        <input
                          type="checkbox"
                          checked={p?.done ?? false}
                          onChange={() => toggle(c.key)}
                          data-testid={`item-${c.key}`}
                          className="h-6 w-6 shrink-0 accent-accent"
                        />
                        <span className={p?.done ? "text-muted line-through" : ""}>{c.label}</span>
                      </Label>
                      {c.requiresPhoto ? (
                        <AddPhotos
                          camera
                          of={{ itemKey: c.key, issueId: null }}
                          room={room}
                          label={t(proof.length > 0 ? "photos.another" : "addPhoto")}
                          name={t("photoFor", { item: c.label })}
                          onTaken={(photo) => {
                            onPhoto(photo);
                            toggle(c.key, true);
                          }}
                          testId={`photo-${c.key}`}
                        />
                      ) : null}
                    </div>
                    <MyPhotos
                      photos={proof}
                      of={c.label}
                      {...shows}
                      onRemove={onRemovePhoto}
                      className="ps-9 pb-1.5"
                    />
                  </li>
                );
              })}
            </ul>
            {code && codeState ? (
              <NextCode
                code={code.code}
                opens={code.opens}
                arrives={day(code.arrivalDate, locale)}
                state={codeState}
                onSet={(set) => {
                  const key = `code:${code.codeId}`;
                  onTicks((now) => [...now.filter((p) => p.key !== key), { key, done: set }]);
                  onCode(code.codeId, set);
                }}
                onCannot={() => {
                  toggle(`nocode:${code.codeId}`);
                  onProblem(
                    { id: newId(), description: t("door.problem", { code: code.code }) },
                    [],
                  );
                }}
              />
            ) : null}
            <div className="rounded-card border border-default p-3">
              <p className="font-semibold">{t("restockTitle")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...restockLabels, ...extra].map((item) => {
                  const on = needed.includes(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleRestock(item)}
                      className={cn(
                        TAP,
                        FOCUS,
                        "rounded-full px-3 text-xs",
                        on ? "bg-accent text-accent-foreground" : "bg-default text-foreground",
                      )}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
              <form
                className="mt-3 flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  const input = e.currentTarget.elements.namedItem("item") as HTMLInputElement;
                  const v = input.value.trim();
                  if (v && !needed.includes(v)) {
                    toggleRestock(v);
                    announce(t("supplyAdded", { item: v }));
                  }
                  input.value = "";
                }}
              >
                <Label htmlFor={supplyId}>{t("otherSupply")}</Label>
                <div className="flex gap-2">
                  <input
                    id={supplyId}
                    name="item"
                    autoComplete="off"
                    className={cn(
                      TAP,
                      FOCUS,
                      "min-w-0 flex-1 rounded-control border border-border-control bg-surface px-2 text-sm",
                    )}
                  />
                  <Button type="submit" variant="secondary" size="lg">
                    {t("add")}
                  </Button>
                </div>
              </form>
            </div>
            <button
              type="button"
              className={cn(QUIET, "text-danger")}
              aria-expanded={telling}
              onClick={() => setTelling(!telling)}
            >
              {t("reportProblem")}
            </button>
            {telling ? (
              <ProblemForm
                id={task.id}
                room={room}
                shows={shows}
                onSend={(problem, photos) => {
                  setTelling(false);
                  onProblem(problem, photos);
                }}
                onLate={onPhoto}
              />
            ) : null}
            {problems}
            {home}
            {cannot}
            <Button
              className="sticky bottom-3 w-full"
              variant="primary"
              size="lg"
              onClick={() => onStep({ state: "done", progress: task.progress })}
              data-testid="done"
              disabled={left > 0}
            >
              {left > 0 ? t("markCleanLeft", { left, total }) : t("markClean")}
            </Button>
          </>
        ) : null}
        {(task.state === "done" || task.state === "inspected") && needed.length ? (
          <p className="text-xs text-muted">{t("restockList", { items: needed.join(", ") })}</p>
        ) : null}
        {task.state === "done" || task.state === "inspected" ? (
          <>
            {problems}
            {home}
          </>
        ) : null}
        {task.state === "done" && ago <= 1 ? (
          <button
            type="button"
            className={cn(QUIET, "text-muted")}
            onClick={() => onStep({ state: "on_site" })}
            data-testid="mistake"
          >
            {t("mistake")}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** What is broken, in words and photos; both go to the office together. */
function ProblemForm({
  id,
  room,
  shows,
  onSend,
  onLate,
}: {
  id: string;
  room: number;
  shows: { at: string; zone: string };
  onSend: (problem: Problem, photos: CleanPhoto[]) => void;
  /** A photo that was still being made small when they pressed send. */
  onLate: (photo: CleanPhoto) => void;
}) {
  const t = useTranslations("cleaner");
  const [problem] = useState(newId);
  const [photos, setPhotos] = useState<CleanPhoto[]>([]);
  const sent = useRef(false);
  return (
    <form
      className="mt-2 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const description = String(new FormData(e.currentTarget).get("description") ?? "").trim();
        if (!description) return;
        sent.current = true;
        onSend({ id: problem, description }, photos);
      }}
    >
      <TextareaField
        id={`issue-${id}`}
        name="description"
        label={t("issueLabel")}
        description={t("issueHint")}
        rows={3}
        maxLength={2000}
        required
      />
      <MyPhotos
        photos={photos}
        of={t("reportProblem")}
        {...shows}
        onRemove={(gone) => {
          setPhotos((was) => was.filter((p) => p.id !== gone));
          void unshelve(gone);
        }}
      />
      <AddPhotos
        of={{ itemKey: null, issueId: problem }}
        room={room - photos.length}
        label={t("photos.add")}
        onTaken={(photo) => (sent.current ? onLate(photo) : setPhotos((was) => [...was, photo]))}
        testId="photos-problem"
      />
      <Button
        type="submit"
        variant="danger"
        size="lg"
        className="w-full"
        data-testid="report-issue"
      >
        {t("sendIssue")}
      </Button>
    </form>
  );
}
