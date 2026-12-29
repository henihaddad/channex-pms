"use client";

import { useOptimistic, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import type { NoteView } from "@pms/db";
import { Dotted } from "@/components/dotted";
import { Button, Card, Checkbox, Chip, Input, cn } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { addNoteAction, putNoteBackAction, removeNoteAction } from "./notes.actions";

export interface Stay {
  propertyId: string;
  bookingId: string;
}
/** A note with when it was written in words, on the place's own clock. */
export type Note = NoteView & { when: string };

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/** What the team writes down about a stay, and which of it the cleaners read as well (OPS-19). */
export function Notes({
  notes,
  stay,
  can,
  className,
}: {
  notes: readonly Note[];
  stay: Stay;
  can: boolean;
  className?: string;
}) {
  const t = useTranslations("reservations.noteCard");
  const { toast, busy, change } = useChange();
  const [shown, drop] = useOptimistic(notes, (list, id: string) => list.filter((n) => n.id !== id));
  const remove = (n: Note) => {
    let kept = "";
    change(
      async () => {
        kept = await removeNoteAction({ ...stay, noteId: n.id });
      },
      t("removed"),
      { meanwhile: () => drop(n.id), back: () => putNoteBackAction({ ...stay, kept }) },
    );
  };
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const body = String(fd.get("body")).trim();
    if (body === "") return;
    change(
      () =>
        addNoteAction({ ...stay, body, pinned: fd.has("pinned"), cleaners: fd.has("cleaners") }),
      t("added"),
      { done: () => form.reset() },
    );
  };
  return (
    <Card title={t("title")} id="notes" className={cn("scroll-mt-20", className)}>
      {shown.length > 0 ? (
        <ul className="mb-3 flex flex-col divide-y divide-border/70 text-sm" data-testid="notes">
          {shown.map((n) => (
            <li key={n.id} className="flex flex-col gap-1 py-2.5 first:pt-0">
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {n.body}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {n.pinned ? (
                  <Chip size="sm" color="warning">
                    {t("pinned")}
                  </Chip>
                ) : null}
                {n.readers === "cleaners" ? (
                  <Chip size="sm" color="info">
                    {t("cleanersSee")}
                  </Chip>
                ) : null}
                <span>
                  <Dotted parts={[n.author, n.when]} />
                </span>
                {can ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ms-auto"
                    disabled={busy}
                    aria-label={t("removeNamed", { note: short(n.body) })}
                    onClick={() => remove(n)}
                    data-testid="remove-note"
                  >
                    {t("remove")}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {can ? (
        <form onSubmit={add} className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <Input
            name="body"
            required
            maxLength={2000}
            placeholder={t("add")}
            aria-label={t("add")}
            className="min-w-48 flex-1 basis-full"
          />
          <Checkbox name="pinned">{t("pin")}</Checkbox>
          <Checkbox name="cleaners">{t("forCleaners")}</Checkbox>
          <Button type="submit" variant="secondary" className="ms-auto" disabled={busy}>
            {t("save")}
          </Button>
        </form>
      ) : null}
      {toast}
    </Card>
  );
}
