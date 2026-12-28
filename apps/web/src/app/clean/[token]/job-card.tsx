"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { CleanerJob } from "@pms/jobs";
import type { SayClean } from "@/components/clean-words";
import { Alert, announce, Button, Chip, cn, Input, Label, Textarea } from "@/components/ui";
import { clock, day } from "@/lib/format";
import {
  declineCleanAction,
  reportProblemAction,
  stepCleanAction,
  tickCleanAction,
} from "./clean.actions";
import { arrivalText, hoursText } from "./job-text";
import type { Send } from "./outbox";
import { AddPhotos, Strip } from "./photos";
import { useShots } from "./use-shots";

/** What runs out in every home; anything else is typed. */
const SUPPLIES = ["toiletPaper", "dishwasherTabs", "coffee", "soap", "binBags"] as const;
const TONE = {
  assigned: "warning",
  accepted: "default",
  on_site: "info",
  done: "success",
  inspected: "success",
} as const;

interface CardProps {
  token: string;
  host: string;
  job: CleanerJob;
  /** One line until somebody opens it: weeks away, it is there to be seen and no more. */
  folded?: boolean;
  /** Part of a "yes to all" that the host has not answered yet. */
  agreed?: boolean;
  send: Send;
  /** Something that stays true when the card is gone from the page. */
  onSaid: (text: string) => void;
}

/** One clean: where, when, how to get in, and the one next thing to press. */
export function JobCard({
  token,
  host,
  job,
  folded = false,
  agreed = false,
  send,
  onSaid,
}: CardProps) {
  const t = useTranslations("clean");
  const locale = useLocale();
  const say = t as unknown as SayClean;
  // what was pressed counts on this screen at once, until the host's answer replaces it
  const [seen, setSeen] = useState(job.state);
  const [pressed, setPressed] = useState<CleanerJob["state"] | null>(null);
  if (seen !== job.state) {
    setSeen(job.state);
    setPressed(null);
  }
  const state = pressed ?? (agreed && job.state === "assigned" ? "accepted" : job.state);
  const [ticked, setTicked] = useState<readonly string[]>(() =>
    job.checklist.filter((x) => x.done).map((x) => x.key),
  );
  const [needed, setNeeded] = useState<readonly string[]>(job.needed);
  const [problem, setProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const { shots, take, clear } = useShots(token, job.id, send, (p) =>
    setProblem(p === "gone" || p === "failed" ? t(p) : t(`photos.${p}`)),
  );

  const today = job.date <= job.today;
  const over = state === "done" || state === "inspected";
  const photosOf = (key: string) => {
    const kept = job.checklist.find((x) => x.key === key)?.photos ?? [];
    return { kept, shots: shots.filter((s) => s.slot === key) };
  };
  const hasPhoto = (key: string) => {
    const p = photosOf(key);
    return p.kept.length + p.shots.length > 0;
  };
  const isDone = (key: string) => ticked.includes(key) || hasPhoto(key);
  const left = job.checklist.filter((x) => !isDone(x.key) || (x.requiresPhoto && !hasPhoto(x.key)));
  const sending = shots.filter((s) => !s.id).length;

  const step = async (to: "accepted" | "on_site" | "done") => {
    setProblem(null);
    if (to === "done" && left.length > 0) {
      setProblem(t("list.open", { items: left.map((x) => x.label).join(", ") }));
      return;
    }
    setPressed(to);
    announce(t(to === "done" ? "thanks" : `states.${to}`, { host }));
    const list = to === "done" ? { done: [...ticked], needed: [...needed] } : {};
    try {
      const r = await send(`step:${job.id}`, () =>
        stepCleanAction(token, { taskId: job.id, to, ...list }),
      );
      if (r?.ok === false) {
        setPressed(null);
        setProblem(r.code === "gone" ? t("gone") : t("list.open", { items: r.left.join(", ") }));
      }
    } catch {
      setPressed(null);
      setProblem(t("failed"));
    }
  };
  const keep = (done: readonly string[], out: readonly string[]) => {
    setTicked(done);
    setNeeded(out);
    void send(`ticks:${job.id}`, () =>
      tickCleanAction(token, { taskId: job.id, done: [...done], needed: [...out] }),
    ).catch(() => setProblem(t("failed")));
  };
  const decline = async (why: string) => {
    setLeaving(true);
    try {
      const said = await send(`step:${job.id}`, () =>
        declineCleanAction(token, { taskId: job.id, ...(why ? { why } : {}) }),
      );
      onSaid(
        said ? t("no.done", { host, home: job.title, date: day(job.date, locale) }) : t("gone"),
      );
    } catch {
      setProblem(t("failed"));
    }
    setLeaving(false);
  };

  const chip = (
    <Chip size="sm" color={TONE[state as keyof typeof TONE]} className="mt-0.5 shrink-0">
      {t(`states.${state}`)}
    </Chip>
  );
  const facts = (
    <>
      <p className="text-sm text-muted">{t(`types.${job.type}`)}</p>
      {job.guestsLeftAt && !over ? (
        <Chip size="sm" color="success" className="self-start" data-testid="guests-left">
          {t("guestsLeft", { time: clock(job.guestsLeftAt, job.timezone, locale) })}
        </Chip>
      ) : null}
      {over ? null : <p className="text-sm">{arrivalText(job, say, locale)}</p>}
    </>
  );
  const is = { "data-testid": "job", "data-job": job.id, "data-state": state };
  const body = (
    <>
      {over ? null : <Place job={job} host={host} />}

      {problem ? (
        <Alert tone="warning" data-testid="job-problem">
          {problem}
        </Alert>
      ) : null}

      {state === "assigned" || state === "accepted" ? (
        <>
          <div className="flex flex-wrap gap-2">
            {state === "assigned" ? (
              <Button
                size="lg"
                className="flex-1"
                onClick={() => void step("accepted")}
                data-testid="yes"
              >
                {t("yes")}
              </Button>
            ) : null}
            {today || job.guestsLeftAt ? (
              <Button
                size="lg"
                variant={state === "accepted" ? "primary" : "secondary"}
                className="flex-1"
                onClick={() => void step("on_site")}
                data-testid="here"
              >
                {t("here")}
              </Button>
            ) : null}
          </div>
          {job.checklist.length > 0 ? (
            <Fold title={t("list.title")}>
              <ul className="list-disc ps-5 text-sm leading-relaxed">
                {job.checklist.map((x) => (
                  <li key={x.key}>
                    <bdi>{x.label}</bdi>
                    {x.requiresPhoto ? (
                      <span className="text-muted"> · {t("list.photoNeeded")}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Fold>
          ) : null}
        </>
      ) : null}

      {state === "on_site" ? (
        <>
          {job.checklist.length > 0 ? (
            <section className="flex flex-col gap-1" aria-labelledby={`list-${job.id}`}>
              <div className="flex items-baseline justify-between gap-3">
                <h4 id={`list-${job.id}`} className="text-sm font-bold">
                  {t("list.title")}
                </h4>
                <span className="text-xs font-semibold text-muted" data-testid="list-done">
                  {t("list.done", {
                    done: job.checklist.length - left.length,
                    total: job.checklist.length,
                  })}
                </span>
              </div>
              <ul className="divide-y divide-border border-y border-border">
                {job.checklist.map((x) => {
                  const p = photosOf(x.key);
                  const missing = x.requiresPhoto && !hasPhoto(x.key);
                  return (
                    <li key={x.key} className="flex flex-col gap-2 py-2">
                      <div className="flex items-center gap-3">
                        <label className="flex min-h-11 flex-1 items-center gap-3 text-[15px]">
                          <input
                            type="checkbox"
                            checked={isDone(x.key)}
                            onChange={(e) =>
                              keep(
                                e.target.checked
                                  ? [...ticked, x.key]
                                  : ticked.filter((k) => k !== x.key),
                                needed,
                              )
                            }
                            data-testid={`tick-${x.key}`}
                            className="size-6 shrink-0 rounded-md border-border accent-accent"
                          />
                          <span className={cn(isDone(x.key) && "text-muted")}>
                            <bdi>{x.label}</bdi>
                            {missing ? (
                              <span className="block text-xs text-muted">
                                {t("list.photoNeeded")}
                              </span>
                            ) : null}
                          </span>
                        </label>
                        {x.requiresPhoto ? (
                          <AddPhotos
                            text={t("list.photo")}
                            label={t("list.photoOf", { item: x.label })}
                            strong={missing}
                            onFiles={(files) => void take(x.key, files)}
                            testId={`photo-${x.key}`}
                          />
                        ) : null}
                      </div>
                      <Strip token={token} {...p} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <Supplies needed={needed} onChange={(out) => keep(ticked, out)} />
        </>
      ) : null}

      {state === "done" ? (
        <p className="text-sm leading-relaxed" role="status">
          {t("thanks", { host })}
        </p>
      ) : null}

      {state === "on_site" || state === "done" ? (
        <>
          <section className="flex flex-col gap-2">
            <h4 className="text-sm font-bold">{t("photos.title")}</h4>
            <p className="text-xs text-muted">{t("photos.hint")}</p>
            <Strip token={token} kept={job.photos} shots={shots.filter((s) => s.slot === "")} />
            <div>
              <AddPhotos
                many
                text={t("photos.add")}
                label={t("photos.add")}
                onFiles={(files) => void take("", files)}
                testId="photo-home"
              />
            </div>
          </section>
          <Problem
            host={host}
            told={job.problems}
            strip={<Strip token={token} kept={[]} shots={shots.filter((s) => s.slot === "!")} />}
            onFiles={(files) => void take("!", files)}
            onTell={async (what) => {
              const photos = shots.filter((s) => s.slot === "!").flatMap((s) => s.id ?? []);
              const told = await send(`problem:${job.id}`, () =>
                reportProblemAction(token, { taskId: job.id, what, photos }),
              );
              if (told) clear("!");
              else setProblem(t("gone"));
            }}
            sending={shots.some((s) => s.slot === "!" && !s.id)}
          />
        </>
      ) : null}

      {sending > 0 ? (
        <p className="text-xs font-medium text-muted" role="status">
          {t("photos.sending", { n: sending })}
        </p>
      ) : null}

      {state === "on_site" ? (
        <Button size="lg" fullWidth onClick={() => void step("done")} data-testid="finish">
          {t("finish")}
        </Button>
      ) : null}
      {state === "done" ? (
        <Button
          variant="ghost"
          className="self-start"
          onClick={() => void step("on_site")}
          data-testid="mistake"
        >
          {t("mistake")}
        </Button>
      ) : null}

      {job.canDecline && !over ? (
        <Decline host={host} busy={leaving} onSend={(why) => void decline(why)} id={job.id} />
      ) : null}
    </>
  );
  if (folded)
    return (
      <details className="group/job border-b border-border last:border-b-0" {...is}>
        <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold [overflow-wrap:anywhere]">
              <bdi>{job.title}</bdi>
            </span>
            <span className="block text-sm text-muted">
              {day(job.date, locale)} · {hoursText(job, say)}
            </span>
          </span>
          {chip}
          <Chevron className="group-open/job:rotate-180" />
        </summary>
        <div className="flex flex-col gap-4 px-4 pb-4 sm:px-5 sm:pb-5">
          <div className="flex flex-col gap-1.5">{facts}</div>
          {body}
        </div>
      </details>
    );
  return (
    <article
      className="overflow-hidden rounded-2xl border border-border bg-surface"
      aria-labelledby={`home-${job.id}`}
      {...is}
    >
      {state === "on_site" ? <div className="bridge-rail h-[3px]" aria-hidden="true" /> : null}
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        <header className="flex flex-col gap-1.5">
          <div className="flex items-start justify-between gap-3">
            <h3
              id={`home-${job.id}`}
              className="font-display text-xl leading-tight font-bold [overflow-wrap:anywhere]"
            >
              <bdi>{job.title}</bdi>
            </h3>
            {chip}
          </div>
          <p className="text-[15px] font-semibold">
            {today && job.date === job.today ? null : `${day(job.date, locale)} · `}
            {hoursText(job, say)}
          </p>
          {facts}
        </header>
        {body}
      </div>
    </article>
  );
}

const Chevron = ({ className }: { className: string }) => (
  <svg
    viewBox="0 0 16 16"
    className={cn("size-3.5 shrink-0 text-muted transition-transform", className)}
    fill="none"
    aria-hidden="true"
  >
    <path d="m3.5 6 4.5 4.5L12.5 6" stroke="currentColor" strokeWidth="1.7" />
  </svg>
);

/** The address with the way there, how to get in, and what the host wants to be known. */
function Place({ job, host }: { job: CleanerJob; host: string }) {
  const t = useTranslations("clean");
  return (
    <>
      {job.address ? (
        <p className="flex items-center justify-between gap-3 text-sm">
          <bdi className="min-w-0 [overflow-wrap:anywhere]">{job.address}</bdi>
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.address)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-border-control px-4 font-semibold hover:bg-default"
          >
            {t("map")}
          </a>
        </p>
      ) : null}
      {job.access?.state === "open" ? (
        <div className="rounded-control bg-accent-soft p-3.5" data-testid="way-in">
          <p className="text-xs font-semibold text-accent-soft-foreground">{t("access")}</p>
          <p
            className="mt-1 text-[15px] leading-relaxed font-medium whitespace-pre-line [overflow-wrap:anywhere]"
            dir="auto"
          >
            {job.access.text}
          </p>
        </div>
      ) : job.access ? (
        <p className="text-xs text-muted" data-testid="way-in-later">
          {t("accessLater")}
        </p>
      ) : null}
      {job.note ? (
        <div className="rounded-control bg-warning-soft p-3.5" data-testid="note">
          <p className="text-xs font-semibold text-warning-soft-foreground">
            {t("note", { host })}
          </p>
          <p
            className="mt-1 text-sm leading-relaxed whitespace-pre-line [overflow-wrap:anywhere]"
            dir="auto"
          >
            {job.note}
          </p>
        </div>
      ) : null}
    </>
  );
}

/** Something that is only wanted now and then: closed until somebody opens it. */
function Fold({
  title,
  children,
  testId,
}: {
  title: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <details className="group rounded-control border border-border">
      <summary
        className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3.5 text-sm font-semibold [&::-webkit-details-marker]:hidden"
        data-testid={testId}
      >
        {title}
        <Chevron className="group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-3 border-t border-border p-3.5">{children}</div>
    </details>
  );
}

function Supplies({
  needed,
  onChange,
}: {
  needed: readonly string[];
  onChange: (needed: readonly string[]) => void;
}) {
  const t = useTranslations("clean.supplies");
  const [other, setOther] = useState("");
  const usual = SUPPLIES.map((k) => t(k));
  const all = [...usual, ...needed.filter((x) => !usual.includes(x))];
  const add = () => {
    const item = other.trim();
    if (item && !needed.includes(item)) onChange([...needed, item]);
    setOther("");
  };
  return (
    <Fold
      title={needed.length > 0 ? `${t("title")} (${String(needed.length)})` : t("title")}
      testId="supplies"
    >
      <div className="flex flex-wrap gap-2">
        {all.map((item) => {
          const on = needed.includes(item);
          return (
            <button
              key={item}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? needed.filter((x) => x !== item) : [...needed, item])}
              className={cn(
                "min-h-11 rounded-full px-4 text-sm font-medium",
                on ? "bg-accent text-accent-foreground" : "bg-default",
              )}
            >
              <bdi>{item}</bdi>
            </button>
          );
        })}
      </div>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm font-semibold">
          {t("other")}
          <Input
            value={other}
            onChange={(e) => setOther(e.target.value)}
            maxLength={80}
            autoComplete="off"
            className="font-normal"
          />
        </label>
        <Button type="submit" variant="secondary">
          {t("add")}
        </Button>
      </form>
    </Fold>
  );
}

function Problem({
  host,
  told,
  strip,
  sending,
  onFiles,
  onTell,
}: {
  host: string;
  told: readonly string[];
  strip: ReactNode;
  /** Its photos are still on their way; it is told once they are there. */
  sending: boolean;
  onFiles: (files: File[]) => void;
  onTell: (what: string) => Promise<void>;
}) {
  const t = useTranslations("clean");
  const [what, setWhat] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tell = async () => {
    if (!what.trim()) return;
    setBusy(true);
    setFailed(false);
    try {
      await onTell(what.trim());
      setWhat("");
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return (
    <Fold title={t("problem.open")} testId="problem">
      {told.length > 0 ? (
        <div className="text-sm" role="status" data-testid="told">
          <p className="font-semibold">{t("problem.told", { host })}</p>
          <ul className="mt-1 list-disc ps-5">
            {told.map((x, i) => (
              <li key={i} dir="auto" className="[overflow-wrap:anywhere]">
                {x}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <label className="flex flex-col gap-1.5 text-sm font-semibold">
        {t("problem.what")}
        <Textarea
          value={what}
          onChange={(e) => setWhat(e.target.value)}
          rows={3}
          maxLength={2000}
          dir="auto"
          className="font-normal"
          data-testid="problem-what"
        />
      </label>
      {strip}
      <div className="flex flex-wrap gap-2">
        <AddPhotos
          many
          text={t("photos.add")}
          label={t("photos.add")}
          onFiles={onFiles}
          testId="problem-photo"
        />
        <Button
          className="min-h-11"
          disabled={busy || sending || !what.trim()}
          aria-busy={busy || undefined}
          onClick={() => void tell()}
          data-testid="problem-send"
        >
          {t("problem.send", { host })}
        </Button>
      </div>
      {failed ? <Alert tone="warning">{t("failed")}</Alert> : null}
    </Fold>
  );
}

function Decline({
  id,
  host,
  busy,
  onSend,
}: {
  id: string;
  host: string;
  busy: boolean;
  onSend: (why: string) => void;
}) {
  const t = useTranslations("clean.no");
  const [why, setWhy] = useState("");
  return (
    <Fold title={t("open")} testId="no">
      <p className="text-sm text-muted">{t("hint", { host })}</p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`why-${id}`}>{t("why")}</Label>
        <Textarea
          id={`why-${id}`}
          value={why}
          onChange={(e) => setWhy(e.target.value)}
          rows={2}
          maxLength={500}
          dir="auto"
          data-testid="no-why"
        />
      </div>
      <Button
        variant="danger"
        className="min-h-11 self-start"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => onSend(why.trim())}
        data-testid="no-send"
      >
        {t("send")}
      </Button>
    </Fold>
  );
}
