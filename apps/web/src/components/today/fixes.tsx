"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { announce, useToast } from "@/components/ui";
import { DoneRow } from "./need-row";

/** What a press of a button did, and how to take it back. */
export interface Outcome {
  text: string;
  note?: string | undefined;
  /** Says what could not be taken back, if anything. */
  undo?: (() => Promise<string | undefined>) | undefined;
}
interface Done<Kind> extends Outcome {
  id: number;
  /** The kind of need it settled: its line stays where that need stood. */
  kind: Kind;
}

let nextId = 0;

/**
 * Doing fixes and taking them back, for a list of needs. One runs at a time; what was done stays
 * on the page as a line with its undo, and what failed says so on its own row.
 */
export function useFixes<Kind extends string>({ onDone }: { onDone?: (key: string) => void } = {}) {
  const t = useTranslations("today");
  const router = useRouter();
  const [toast, show] = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<Readonly<Record<string, string>>>({});
  const [done, setDone] = useState<readonly Done<Kind>[]>([]);

  const fail = (key: string, text: string | null) =>
    setFailed((was) => {
      const rest = Object.entries(was).filter(([k]) => k !== key);
      return Object.fromEntries(text === null ? rest : [...rest, [key, text]]);
    });

  /** Do one fix; its line then says what happened. The numbers around it follow by themselves. */
  const run = async (kind: Kind, key: string, fix: () => Promise<Outcome>): Promise<boolean> => {
    setBusy(key);
    fail(key, null);
    try {
      const outcome = await fix();
      setDone((was) => [...was, { ...outcome, kind, id: nextId++ }]);
      onDone?.(key);
      announce(outcome.text);
      router.refresh();
      return true;
    } catch {
      fail(key, t("failed"));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const takeBack = async (d: Done<Kind>) => {
    const key = `done-${String(d.id)}`;
    setBusy(key);
    fail(key, null);
    try {
      const note = await d.undo!();
      setDone((was) => was.filter((x) => x.id !== d.id));
      show({ text: note ?? t("undone") });
      router.refresh();
    } catch {
      fail(key, t("failed"));
    } finally {
      setBusy(null);
    }
  };

  /** Read what a row shows once it is opened; it says so when that did not work. */
  const load = async (key: string, read: () => Promise<void>) => {
    fail(key, null);
    try {
      await read();
    } catch {
      fail(key, t("failed"));
    }
  };

  /** The lines of what was done to one kind of need. */
  const doneRows = (kind: Kind): ReactNode[] =>
    done
      .filter((d) => d.kind === kind)
      .map((d) => {
        const key = `done-${String(d.id)}`;
        return (
          <DoneRow
            key={key}
            id={kind}
            text={d.text}
            note={d.note}
            onUndo={d.undo ? () => void takeBack(d) : undefined}
            busy={busy !== null}
            error={failed[key]}
          />
        );
      });

  return { toast, busy, failed, run, load, doneRows };
}
