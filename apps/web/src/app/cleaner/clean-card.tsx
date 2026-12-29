"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { announce, Button, Label, TextareaField, cn } from "@/components/ui";
import { comesAt, day } from "@/lib/format";
import { placeName } from "@/lib/place";
import { Directions, FOCUS, GetIn, NextCode, TAP } from "./phone";
import type { Task, Ticking } from "./kept";

/**
 * Supplies a cleaner can flag with one tap; anything else goes through "Something else". A flag is
 * stored as the words the cleaner saw (`restock:Toilet paper`), as a typed one is, so the office
 * reads it back as written.
 */
const RESTOCK = ["toiletPaper", "dishwasherTabs", "coffeePods", "soap", "binBags"] as const;

export interface CleanStep {
  state: "accepted" | "on_site" | "done";
  progress?: Task["progress"];
  photos?: Task["photos"];
}

/** One clean (spec 08 §8.7): where, until when, the list to tick off, and what is missing there. */
export function CleanCard({
  task,
  onStep,
  onTicks,
  onCode,
  onProblem,
}: {
  task: Task;
  onStep: (step: CleanStep) => void;
  /** Ticks stay on the phone until the clean is done. */
  onTicks: (change: Ticking) => void;
  /** The office hears of the next guest's code at once: the guest is told it from then on. */
  onCode: (codeId: string, set: boolean) => void;
  onProblem: (description: string) => void;
}) {
  const t = useTranslations("cleaner");
  const locale = useLocale();
  const [telling, setTelling] = useState(false);

  const toggle = (key: string, photoRef?: string) =>
    onTicks((now) => {
      const cur = now.find((p) => p.key === key);
      return [
        ...now.filter((p) => p.key !== key),
        {
          key,
          done: photoRef ? true : !cur?.done,
          ...(photoRef ? { photoRef } : cur?.photoRef ? { photoRef: cur.photoRef } : {}),
        },
      ];
    });
  const attachPhoto = (key: string, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      toggle(
        key,
        `data:${file.type};name=${file.name};len=${String(reader.result?.toString().length ?? 0)}`,
      );
      announce(t("photoAdded"));
    };
    reader.readAsDataURL(file);
  };
  /** From when they may come, and about when they said they will. */
  const next = () => {
    const from = task.arrivalTime ?? "";
    const time = task.expectedAt;
    if (!task.nextArrival) return t("nextNobody");
    if (task.nextArrival === task.date)
      return time
        ? t("nextExpected", { ...comesAt(time), from })
        : t("nextArrives", { time: from });
    const on = day(task.nextArrival, locale);
    return time
      ? t("nextExpectedOn", { day: on, ...comesAt(time) })
      : t("nextArrivesOn", { day: on, time: from });
  };
  const typeLabel = (type: string) => (t.has(`type.${type}`) ? t(`type.${type}`) : type);
  const stateLabel = (state: string) => (t.has(`state.${state}`) ? t(`state.${state}`) : state);
  const restockLabels: string[] = RESTOCK.map((k) => t(`supply.${k}`));
  const toggleRestock = (item: string) => toggle(`restock:${item}`);

  // the server's rule (checklistBlockers): every item ticked, and a photo where one is required
  const complete = (c: Task["checklist"][number]) => {
    const p = task.progress.find((x) => x.key === c.key);
    return Boolean(p?.done && (!c.requiresPhoto || p.photoRef));
  };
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
  const done =
    task.checklist.filter(complete).length + (codeState !== null && codeState !== "open" ? 1 : 0);
  const left = total - done;
  const needed = task.progress
    .filter((p) => p.key.startsWith("restock:") && p.done)
    .map((p) => p.key.slice(8));
  const extra = needed.filter((n) => !restockLabels.includes(n));
  const supplyId = `supply-${task.id}`;
  return (
    <section
      className="overflow-hidden rounded-card border border-default bg-surface shadow-sm"
      data-testid="cleaner-task"
      data-state={task.state}
    >
      <div className="border-t-4 border-accent bg-foreground p-4 text-background">
        <div className="flex items-center justify-between text-xs text-background/75">
          <span>
            {day(task.date, locale)} ·{" "}
            {/* nobody comes that day: there is an hour to begin at and none to be done by */}
            {task.windowTo === "23:59"
              ? t("from", { time: task.windowFrom })
              : `${task.windowFrom}–${task.windowTo}`}
          </span>
          {total ? (
            <span className="font-medium text-background">{t("progress", { done, total })}</span>
          ) : null}
        </div>
        <h3 className="mt-1 text-xl font-bold">
          <bdi>{placeName(task.propertyTitle, task.unitName)}</bdi>
        </h3>
        <p className="mt-1 text-xs text-background/75">
          {typeLabel(task.type)}
          {task.isSameDay && task.type !== "changeover" ? ` · ${t("sameDay")}` : ""}
          {` · ${next()}`}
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
        {task.notes ? (
          <div className="rounded-card border border-warning/40 bg-warning-soft p-3 text-xs text-warning-soft-foreground">
            <p className="font-semibold">{t("note")}</p>
            <p dir="auto" className="whitespace-pre-line">
              {task.notes}
            </p>
          </div>
        ) : null}
        {(["next", "last"] as const).map((about) => {
          const told = task.told.filter((n) => n.about === about);
          return told.length > 0 ? (
            <div
              key={about}
              className="rounded-card border border-info/30 bg-info-soft p-3 text-sm text-info-soft-foreground"
              data-testid={`told-${about}`}
            >
              <p className="text-xs font-semibold">
                {t(about === "next" ? "tellsNext" : "tellsLast")}
              </p>
              {told.map((n) => (
                <p key={n.id} dir="auto" className="mt-1 whitespace-pre-line wrap-anywhere">
                  {n.body}
                </p>
              ))}
            </div>
          ) : null;
        })}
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
        {task.state === "accepted" ? (
          <Button
            className="w-full"
            variant="primary"
            size="lg"
            onClick={() => onStep({ state: "on_site" })}
            data-testid="on-site"
          >
            {t("onSite")}
          </Button>
        ) : null}
        {task.state === "on_site" ? (
          <>
            <ul className="flex flex-col rounded-card border border-default empty:hidden">
              {task.checklist.map((c) => {
                const p = task.progress.find((x) => x.key === c.key);
                return (
                  <li
                    key={c.key}
                    className="flex items-center gap-3 border-b border-default px-3 py-1.5 last:border-b-0"
                  >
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
                      p?.photoRef ? (
                        <span className="text-xs font-medium text-success">{t("photoDone")}</span>
                      ) : (
                        <label
                          className={cn(
                            TAP,
                            "inline-flex shrink-0 cursor-pointer items-center rounded-full border border-border-control px-3 text-xs font-medium hover:bg-default focus-within:ring-2 focus-within:ring-accent",
                          )}
                        >
                          {t("addPhoto")}
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="sr-only"
                            aria-label={t("photoFor", { item: c.label })}
                            onChange={(e) => attachPhoto(c.key, e.target.files?.[0])}
                            data-testid={`photo-${c.key}`}
                          />
                        </label>
                      )
                    ) : null}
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
                  onProblem(t("door.problem", { code: code.code }));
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
              className={cn(
                TAP,
                FOCUS,
                "rounded-full text-center text-xs font-semibold text-danger underline-offset-2 hover:underline",
              )}
              aria-expanded={telling}
              onClick={() => setTelling(!telling)}
            >
              {t("reportProblem")}
            </button>
            {telling ? (
              <ProblemForm
                id={task.id}
                onSend={(description) => {
                  setTelling(false);
                  onProblem(description);
                }}
              />
            ) : null}
            <Button
              className="sticky bottom-3 w-full"
              variant="primary"
              size="lg"
              onClick={() =>
                onStep({
                  state: "done",
                  progress: task.progress,
                  photos: task.progress
                    .filter((p) => p.photoRef)
                    .map((p) => ({ ref: p.photoRef!, takenAt: new Date().toISOString() })),
                })
              }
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
      </div>
    </section>
  );
}

function ProblemForm({ id, onSend }: { id: string; onSend: (description: string) => void }) {
  const t = useTranslations("cleaner");
  return (
    <form
      className="mt-2 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const description = String(new FormData(e.currentTarget).get("description") ?? "").trim();
        if (description) onSend(description);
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
