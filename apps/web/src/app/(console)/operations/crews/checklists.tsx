"use client";

import {
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useTranslations } from "next-intl";
import type { Checklist } from "@pms/core";
import { Button, Card, cn, Select, Textarea } from "@/components/ui";
import type { CrewsPage, ListInput } from "@/server/crews";
import { saveListAction } from "./crews.actions";
import type { Change } from "@/components/use-change";

/** What is ticked off after a stay, during one, in a deep clean and when somebody inspects. */
const KINDS = ["changeover", "mid_stay", "deep", "inspection"] as const;
type Kind = (typeof KINDS)[number] | "departure";
interface Which {
  taskType: Kind;
  /** Null: at every place. */
  propertyId: string | null;
}
const same = (a: Which | null, b: Which): boolean =>
  a?.taskType === b.taskType && a.propertyId === b.propertyId;
const idOf = (w: Which): string => (w.propertyId ? `${w.taskType}:${w.propertyId}` : w.taskType);

/** What cleaners tick off, for every kind of clean and for what one place needs besides (OPS-14). */
export function Checklists({
  page,
  change,
  busy,
}: {
  page: CrewsPage;
  change: Change;
  busy: boolean;
}) {
  const t = useTranslations("crews.lists");
  const [open, setOpen] = useState<Which | null>(null);
  const [ours, setOurs] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const may = page.can.lists;
  const itemsOf = (w: Which): Checklist["items"] =>
    page.checklists.find((l) => l.taskType === w.taskType && l.propertyId === w.propertyId)
      ?.items ?? [];
  const show = (w: Which | null, withOurs = false) => {
    setOpen(w);
    setOurs(withOurs);
  };
  const places = new Map(page.habits.places.map((p) => [p.propertyId, p.title]));
  const here = page.checklists.filter((l) => l.propertyId !== null && places.has(l.propertyId));
  const adding = open?.propertyId != null && itemsOf(open).length === 0 ? open : null;
  /** The list it was opened from gets the keyboard back. */
  const close = (w: Which) => {
    show(null);
    requestAnimationFrame(() =>
      box.current
        ?.querySelector<HTMLElement>(`[data-list="${idOf(w)}"] button`)
        ?.focus({ preventScroll: true }),
    );
  };
  const editor = (w: Which, key = idOf(w)) => (
    <Editor
      key={key}
      which={w}
      items={itemsOf(w)}
      start={ours ? t(`ours.${w.taskType}`).split("\n") : []}
      busy={busy}
      change={change}
      onClose={() => close(w)}
    />
  );
  const list = (w: Which, title: string, hint?: string) => {
    const items = itemsOf(w);
    return (
      <section
        key={idOf(w)}
        aria-label={title}
        className="border-t border-border py-4 first:border-t-0 first:pt-0"
        data-list={idOf(w)}
      >
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">
            <h3 className="font-sans text-sm font-semibold">
              <bdi>{title}</bdi>
            </h3>
            {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
          </div>
          {may && !same(open, w) ? (
            <div className="flex flex-wrap gap-2">
              {items.length === 0 ? (
                <Button size="sm" variant="secondary" onClick={() => show(w, true)}>
                  {t("start")}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => show(w)}
                aria-label={t(items.length === 0 ? "writeFor" : "editFor", { list: title })}
              >
                {t(items.length === 0 ? "write" : "edit")}
              </Button>
            </div>
          ) : null}
        </div>
        {same(open, w) ? (
          editor(w)
        ) : items.length > 0 ? (
          <Lines items={items} />
        ) : w.taskType === "changeover" ? (
          <p className="mt-2 text-sm font-medium text-warning">{t("none")}</p>
        ) : null}
      </section>
    );
  };
  return (
    <Card title={t("title")} description={t("lead")} data-testid="checklists">
      <div ref={box} className="flex flex-col">
        {KINDS.flatMap((k) => [
          list({ taskType: k, propertyId: null }, t(`kind.${k}`), t(`for.${k}`)),
          // one that was written for check-outs only stands in for the list after a stay
          ...(k === "changeover" && itemsOf({ taskType: "departure", propertyId: null }).length > 0
            ? [
                list(
                  { taskType: "departure", propertyId: null },
                  t("kind.departure"),
                  t("for.departure"),
                ),
              ]
            : []),
        ])}
        {here.map((l) =>
          list(
            { taskType: l.taskType as Kind, propertyId: l.propertyId },
            t("at", { place: places.get(l.propertyId!)!, kind: t(`kind.${l.taskType as Kind}`) }),
          ),
        )}
        {adding ? (
          <section className="border-t border-border py-4" data-list="new">
            <div className="flex flex-wrap gap-3">
              <Select
                value={adding.propertyId}
                onChange={(id) => show({ ...adding, propertyId: id })}
                label={t("place")}
                className="w-full sm:w-64"
                options={[...places].map(([value, label]) => ({ value, label }))}
              />
              <Select
                value={adding.taskType}
                onChange={(k) => show({ ...adding, taskType: k as Kind })}
                label={t("when")}
                className="w-full sm:w-56"
                options={KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
              />
            </div>
            {/* what was typed stays when another place or kind is chosen */}
            {editor(adding, "new")}
          </section>
        ) : null}
      </div>
      {may && places.size > 1 && !adding ? (
        <div className="border-t border-border pt-4">
          <Select
            size="sm"
            value=""
            onChange={(id) => show({ taskType: "changeover", propertyId: id })}
            aria-label={t("add")}
            testId="list-add"
            className="sm:w-80"
            options={[
              { value: "", label: t("add") },
              ...[...places].map(([value, label]) => ({ value, label })),
            ]}
          />
          <p className="mt-1.5 text-xs text-muted">{t("addHint")}</p>
        </div>
      ) : null}
    </Card>
  );
}

/** A list as the cleaner will see it: a box in front of each line. */
function Lines({ items }: { items: Checklist["items"] }) {
  const t = useTranslations("crews.lists");
  return (
    <ul className="mt-3 gap-x-8 text-sm sm:columns-2">
      {items.map((i) => (
        <li key={i.key} className="flex break-inside-avoid items-start gap-2.5 py-1">
          <span
            aria-hidden="true"
            className="mt-0.75 size-3.5 shrink-0 rounded-[4px] border border-border-control"
          />
          <bdi className="min-w-0 wrap-anywhere">{i.label}</bdi>
          {i.requiresPhoto ? (
            <span className="mt-0.5 shrink-0 text-muted">
              <Camera />
              <span className="sr-only">{t("photo")}</span>
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

interface Line {
  id: number;
  key?: string;
  label: string;
  requiresPhoto: boolean;
}
let made = 0;
const line = (label: string, requiresPhoto = false, key?: string): Line => ({
  id: ++made,
  ...(key ? { key } : {}),
  label,
  requiresPhoto,
});

function Editor({
  which,
  items,
  start,
  busy,
  change,
  onClose,
}: {
  which: Which;
  items: Checklist["items"];
  /** Lines to begin with where there are none; a star at the end asks for a photo. */
  start: readonly string[];
  busy: boolean;
  change: Change;
  onClose: () => void;
}) {
  const t = useTranslations("crews.lists");
  const tp = useTranslations("perPlace");
  const blank = items.length + start.length === 0;
  const [lines, setLines] = useState<Line[]>(() =>
    blank
      ? [line("")]
      : items.length > 0
        ? items.map((i) => line(i.label, i.requiresPhoto, i.key))
        : start.map((s) => line(s.replace(/\*$/, "").trim(), s.endsWith("*"))),
  );
  /** The line that has just been added takes the cursor. */
  const [fresh, setFresh] = useState<number | null>(blank ? lines[0]!.id : null);

  const set = (id: number, said: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...said } : l)));
  const drop = (id: number) => setLines((ls) => ls.filter((l) => l.id !== id));
  const insert = (after: number | null, added: Line[]) => {
    setLines((ls) => {
      const at = after === null ? ls.length : ls.findIndex((l) => l.id === after) + 1;
      return [...ls.slice(0, at), ...added, ...ls.slice(at)];
    });
    setFresh(added.at(-1)?.id ?? null);
  };
  const move = (id: number, to: number) =>
    setLines((ls) => {
      const l = ls.find((x) => x.id === id);
      const rest = ls.filter((x) => x.id !== id);
      if (!l || to < 0 || to > rest.length || ls[to]?.id === id) return ls;
      return [...rest.slice(0, to), l, ...rest.slice(to)];
    });

  const typed = (e: KeyboardEvent<HTMLTextAreaElement>, l: Line) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (l.label.trim() !== "") insert(l.id, [line("")]);
    } else if (e.key === "Backspace" && l.label === "" && lines.length > 1) {
      e.preventDefault();
      const row = e.currentTarget.closest("li");
      (row?.previousElementSibling ?? row?.nextElementSibling)?.querySelector("textarea")?.focus();
      drop(l.id);
    }
  };
  /** A list copied from a document or a chat arrives as its lines. */
  const pasted = (e: ClipboardEvent<HTMLTextAreaElement>, l: Line) => {
    const texts = e.clipboardData
      .getData("text")
      .split(/\r?\n/)
      .map((s) => s.replace(/^\s*(?:[-*•▪◦☐□]|\[ ?\]|\d+[.)])\s*/u, "").trim())
      .filter((s) => s !== "");
    if (texts.length < 2) return;
    e.preventDefault();
    const added = texts.map((s) => line(s));
    insert(l.id, added);
    if (l.label.trim() === "") drop(l.id);
  };
  const dragged = (e: PointerEvent<HTMLButtonElement>, id: number) => {
    const list = e.currentTarget.closest("ol")!;
    const onMove = (m: globalThis.PointerEvent) => {
      const others = [...list.children].filter(
        (r) => (r as HTMLElement).dataset["line"] !== String(id),
      );
      move(
        id,
        others.filter((r) => {
          const box = r.getBoundingClientRect();
          return box.top + box.height / 2 < m.clientY;
        }).length,
      );
    };
    const end = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const save = (rows: ListInput["rows"]) =>
    change(
      () => saveListAction({ ...which, rows }),
      t(rows.some((r) => r.label.trim() !== "") ? "saved" : "removed"),
      { back: () => saveListAction({ ...which, rows: [...items] }), done: onClose },
    );
  const icon =
    "grid h-10.5 w-9 shrink-0 place-items-center rounded-control text-muted hover:bg-default hover:text-foreground pointer-coarse:h-11";
  return (
    <div
      ref={blank ? undefined : focusOnce}
      tabIndex={-1}
      className="mt-3 outline-none"
      data-testid="list-editor"
    >
      <ol className="flex flex-col gap-1.5" aria-label={t("lines")}>
        {lines.map((l, i) => {
          const name = l.label.trim() || t("line", { n: i + 1 });
          return (
            <li key={l.id} data-line={l.id} className="flex items-start gap-1">
              <button
                type="button"
                className={cn(icon, "-ms-2 cursor-grab touch-none active:cursor-grabbing")}
                aria-label={t("move", { line: name })}
                title={t("moveHint")}
                onPointerDown={(e) => dragged(e, l.id)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                  e.preventDefault();
                  move(l.id, e.key === "ArrowUp" ? i - 1 : i + 1);
                }}
              >
                <Grip />
              </button>
              <Textarea
                rows={1}
                value={l.label}
                maxLength={300}
                autoFocus={fresh === l.id}
                onChange={(e) => set(l.id, { label: e.target.value.replace(/\s*\n\s*/g, " ") })}
                onKeyDown={(e) => typed(e, l)}
                onPaste={(e) => pasted(e, l)}
                aria-label={t("line", { n: i + 1 })}
                placeholder={t("placeholder")}
                className="field-sizing-content min-h-10.5 min-w-0 flex-1 resize-none py-2 leading-normal"
              />
              <button
                type="button"
                aria-pressed={l.requiresPhoto}
                aria-label={t("photoFor", { line: name })}
                title={t("photo")}
                onClick={() => set(l.id, { requiresPhoto: !l.requiresPhoto })}
                className={cn(
                  icon,
                  l.requiresPhoto &&
                    "bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft hover:text-accent-soft-foreground",
                )}
              >
                <Camera crossed={!l.requiresPhoto} />
              </button>
              <button
                type="button"
                aria-label={t("remove", { line: name })}
                title={t("removeHint")}
                onClick={() => drop(l.id)}
                className={cn(icon, "text-lg leading-none")}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => insert(null, [line("")])}
          data-testid="line-add"
        >
          {t("addLine")}
        </Button>
        <div className="flex flex-wrap gap-2">
          {items.length > 0 && which.taskType !== "changeover" ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => save([])}>
              {t("drop")}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onClose}>
            {tp("cancel")}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              save(
                lines.map(({ key, label, requiresPhoto }) => ({
                  ...(key ? { key } : {}),
                  label,
                  requiresPhoto,
                })),
              )
            }
            data-testid="list-save"
          >
            {busy ? tp("saving") : t("save")}
          </Button>
        </div>
      </div>
    </div>
  );
}

const focusOnce = (el: HTMLElement | null) => el?.focus({ preventScroll: true });

const Grip = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
    <path d="M5 3h2v2H5zM9 3h2v2H9zM5 7h2v2H5zM9 7h2v2H9zM5 11h2v2H5zM9 11h2v2H9z" />
  </svg>
);
const Camera = ({ crossed = false }: { crossed?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 8h3l1.5-2.5h7L17 8h3v11H4z" />
    <circle cx="12" cy="13" r="3.25" />
    {crossed ? <path d="M3 3l18 18" /> : null}
  </svg>
);
