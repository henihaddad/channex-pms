"use client";

import type { CrewsPage } from "@/server/crews";
import { Checklists } from "./checklists";
import { Crews } from "./crews";
import { Habits } from "./habits";
import { useChange } from "@/components/use-change";

/** Three cards and one line at the bottom that says what was saved, with its undo. */
export function CrewsAndChecklists({ page }: { page: CrewsPage }) {
  const { toast, busy, change } = useChange();
  return (
    <>
      <Crews page={page} change={change} busy={busy} />
      <Habits page={page} change={change} />
      <Checklists page={page} change={change} busy={busy} />
      {toast}
    </>
  );
}
