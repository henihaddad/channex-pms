"use client";

import { createContext, use, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { announce, Button, buttonClasses, Select, useToast } from "@/components/ui";
import { day } from "@/lib/format";
import type { WeekBoard } from "@/server/cleaning-board";
import { AddClean } from "./add-clean";
import { assignCleanAction, skipCleanAction, unskipCleanAction } from "./operations.actions";

interface Clean {
  taskId: string;
  place: string;
  date: string;
}
interface Desk {
  board: Board;
  give: (clean: Clean, cleanerId: string | null) => Promise<void>;
  /** Not needed, or taken off again where somebody had added it. */
  drop: (clean: Clean, added: boolean) => Promise<void>;
  /** Needed after all, with whoever had it. */
  bring: (clean: Clean) => Promise<void>;
  /** Ask for one more clean, on this day unless another is chosen. */
  add: (day: string) => void;
}
type Board = Pick<WeekBoard, "places" | "people" | "me" | "today" | "regular">;
const DeskContext = createContext<Desk | null>(null);

/** Everything on the board that changes a clean: one message at a time, with its undo. */
export function Assigning({ board, children }: { board: Board; children: ReactNode }) {
  const t = useTranslations("operations.board");
  const tt = useTranslations("today");
  const locale = useLocale();
  const router = useRouter();
  const [toast, show] = useToast();
  const [adding, setAdding] = useState<string | null>(null);
  const names = new Map(board.people.map((p) => [p.id, p.name]));

  /** Do it, then say it with the way back, or why it could not be done. */
  const say = async (
    run: () => Promise<{ text: string; undo?: () => void } | { error: string }>,
  ): Promise<void> => {
    try {
      const r = await run();
      router.refresh();
      if ("error" in r) return show({ text: r.error, error: true });
      announce(r.text);
      show({ text: r.text, ...(r.undo ? { action: { label: tt("undo"), run: r.undo } } : {}) });
    } catch {
      show({ text: tt("failed"), error: true });
    }
  };
  const where = (clean: Clean) => ({ place: clean.place, day: day(clean.date, locale) });

  const give = (clean: Clean, cleanerId: string | null, undoing = false): Promise<void> =>
    say(async () => {
      const r = await assignCleanAction({ taskId: clean.taskId, cleanerId });
      if (r === null) return { error: t("tooLate") };
      return {
        text: t("given", {
          ...where(clean),
          who: cleanerId === null ? t("nobody") : (names.get(cleanerId) ?? ""),
        }),
        ...(undoing ? {} : { undo: () => void give(clean, r.was, true) }),
      };
    });
  const drop = (clean: Clean, added: boolean): Promise<void> =>
    say(async () => {
      const no = await skipCleanAction(clean.taskId);
      return (
        no ?? {
          text: added ? t("own.removed", where(clean)) : tt("cleaners.skipped", where(clean)),
          undo: () =>
            void say(async () => {
              const late = await unskipCleanAction(clean.taskId);
              return late ?? { text: tt("undone") };
            }),
        }
      );
    });
  const bring = (clean: Clean): Promise<void> =>
    say(async () => {
      const late = await unskipCleanAction(clean.taskId);
      return late ?? { text: t("own.back", where(clean)) };
    });
  return (
    <DeskContext value={{ board, give, drop, bring, add: setAdding }}>
      {children}
      {adding !== null ? (
        <AddClean
          board={board}
          first={adding}
          onClose={() => setAdding(null)}
          onAdded={(a) => {
            setAdding(null);
            void say(() =>
              Promise.resolve({
                text: t("own.added", { ...where(a), what: t(`type.${a.type}`) }),
                undo: () => void drop(a, true),
              }),
            );
          }}
        />
      ) : null}
      {toast}
    </DeskContext>
  );
}

/** One more clean than the bookings ask for: on any day, or on the day of a lane. */
export function AddButton({ day: on, lane = false }: { day: string; lane?: boolean }) {
  const t = useTranslations("operations.board.own");
  const locale = useLocale();
  const { add } = use(DeskContext)!;
  return lane ? (
    <button
      type="button"
      onClick={() => add(on)}
      aria-label={t("openOn", { day: day(on, locale) })}
      title={t("title")}
      className={buttonClasses("ghost", "sm", "-my-2 w-9 px-0 text-lg leading-none text-muted")}
      data-testid="add-on-day"
    >
      <span aria-hidden="true">+</span>
    </button>
  ) : (
    <Button size="sm" variant="secondary" onClick={() => add(on)} data-testid="add-clean-open">
      {t("open")}
    </Button>
  );
}

/** The way back for a clean somebody said is not needed, from its own page. */
export function NeededAfterAll({ clean }: { clean: Clean }) {
  const t = useTranslations("operations.clean");
  const { bring } = use(DeskContext)!;
  const [busy, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      className="self-start"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => start(() => bring(clean))}
      data-testid="needed-after-all"
    >
      {t("neededAfterAll")}
    </Button>
  );
}

const DROP = "drop";

/** Who does one clean. Choosing somebody is all there is to do; the last choice is that nobody has to. */
export function Assignee({
  clean,
  cleanerId,
  cleanerName,
  saidNo,
  accepted,
  added,
}: {
  clean: Clean;
  cleanerId: string | null;
  cleanerName: string | null;
  /** Who said that they cannot (CLN-5): they can still be chosen, after a word with them. */
  saidNo: readonly string[];
  /** They said yes: it can go to somebody else, not to nobody. */
  accepted: boolean;
  /** Somebody put it on the board: it can be taken off again. */
  added: boolean;
}) {
  const t = useTranslations("operations.board");
  const tt = useTranslations("today");
  const locale = useLocale();
  const { board, give, drop } = use(DeskContext)!;
  const [who, setWho] = useOptimistic(cleanerId);
  const [, start] = useTransition();
  const stranger = who !== null && !board.people.some((p) => p.id === who);
  return (
    <Select
      size="sm"
      value={who ?? ""}
      onChange={(v) =>
        start(async () => {
          if (v === DROP) return drop(clean, added);
          setWho(v === "" ? null : v);
          await give(clean, v === "" ? null : v);
        })
      }
      aria-label={tt("cleaners.who", { place: clean.place, day: day(clean.date, locale) })}
      testId="assignee"
    >
      {accepted ? null : <option value="">{t("nobodyYet")}</option>}
      {/* somebody who has left the crews since still has it */}
      {stranger ? <option value={who}>{cleanerName ?? ""}</option> : null}
      {board.people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.id === board.me
            ? tt("you", { name: p.name })
            : saidNo.includes(p.id)
              ? tt("cleaners.cannot", { name: p.name })
              : p.name}
        </option>
      ))}
      <option value={DROP}>{added ? t("own.remove") : tt("cleaners.skip")}</option>
    </Select>
  );
}
