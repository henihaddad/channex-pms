"use client";

import { useState } from "react";
import type { CrewsPage } from "@/server/crews";
import type { LinksView } from "@/server/links";
import { Checklists } from "./checklists";
import { Crews } from "./crews";
import { Habits } from "./habits";
import { PeopleWithALink, type Asked } from "./people";
import { useChange } from "@/components/use-change";

/** Who cleans and how, and one line at the bottom that says what was saved, with its undo. */
export function CrewsAndChecklists({ page, links }: { page: CrewsPage; links: LinksView }) {
  const { toast, busy, change, show } = useChange();
  const [asked, ask] = useState<Asked | null>(null);
  return (
    <>
      <Crews
        page={page}
        change={change}
        busy={busy}
        onAdd={links.roles.length > 0 ? () => ask({ at: "add" }) : null}
      />
      <PeopleWithALink links={links} crews={page.crews} asked={asked} ask={ask} show={show} />
      <Habits page={page} change={change} />
      <Checklists page={page} change={change} busy={busy} />
      {toast}
    </>
  );
}
