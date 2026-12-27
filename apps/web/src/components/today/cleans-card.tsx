"use client";

import { useState } from "react";
import { Card } from "@/components/ui";
import type { CleanersNeed } from "@/server/today";
import { CleansRow, useCleans } from "./cleaners";
import { useFixes } from "./fixes";

/** The line Today shows, above the cleaning board: who would take the cleans nobody has (OPS-9). */
export function CleansCard({ need }: { need: CleanersNeed }) {
  const cleans = useCleans(need);
  const [open, setOpen] = useState(false);
  const { toast, busy, failed, run, doneRows } = useFixes<"cleaners">({
    onDone: () => setOpen(false),
  });
  const done = doneRows("cleaners");
  if (need.cleans.length === 0 && done.length === 0) return toast;
  return (
    <Card>
      <ul data-testid="cleans-without-anybody">
        {done}
        <CleansRow
          cleans={cleans}
          canAssign
          onAssign={() => void run("cleaners", "cleaners", cleans.assign)}
          open={open}
          onToggle={() => setOpen((o) => !o)}
          busy={busy === null ? null : busy === "cleaners" ? "this" : "other"}
          error={failed["cleaners"]}
        />
      </ul>
      {toast}
    </Card>
  );
}
