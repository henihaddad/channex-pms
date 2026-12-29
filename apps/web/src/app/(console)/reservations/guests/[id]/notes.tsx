"use client";

import { useOptimistic, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useChanges } from "@/components/changes";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, Input } from "@/components/ui";
import {
  addGuestNoteAction,
  putGuestNoteBackAction,
  removeGuestNoteAction,
} from "../guests.actions";

/** A note about the guest, or about one of their stays, with when it was written in words. */
export interface GuestNote {
  id: string;
  /** The row of the guest it stands on; null for a note on a stay, which is changed there. */
  guestId: string | null;
  text: string;
  author: string | null;
  when: string;
  /** "about Alfama Loft, 14 Nov", and the way to that reservation. */
  about: { words: string; href: string } | null;
}

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/** What the team wrote about them; what it wrote about one of their stays is read here as well. */
export function GuestNotes({
  id,
  notes,
  can,
  className,
}: {
  id: string;
  notes: readonly GuestNote[];
  can: boolean;
  className?: string;
}) {
  const t = useTranslations("guests.notes");
  const { busy, change } = useChanges();
  const [shown, drop] = useOptimistic(notes, (list, gone: string) =>
    list.filter((n) => n.id !== gone),
  );
  const remove = (n: GuestNote, guestId: string) => {
    let kept = "";
    change(
      async () => {
        kept = await removeGuestNoteAction({ guestId, noteId: n.id });
      },
      t("removed"),
      { meanwhile: () => drop(n.id), back: () => putGuestNoteBackAction({ guestId, kept }) },
    );
  };
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = String(new FormData(form).get("body")).trim();
    if (body === "") return;
    change(() => addGuestNoteAction({ guestId: id, body }), t("added"), {
      done: () => form.reset(),
    });
  };
  if (shown.length === 0 && !can) return null;
  return (
    <Card title={t("title")} className={className}>
      {shown.length > 0 ? (
        <ul
          className="mb-3 flex flex-col divide-y divide-border/70 text-sm"
          data-testid="guest-notes"
        >
          {shown.map((n) => (
            <li key={n.id} className="flex flex-col gap-1 py-2.5 first:pt-0">
              <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">
                {n.text}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>
                  <Dotted parts={[n.author, n.when]} />
                </span>
                {n.about ? (
                  <Link href={n.about.href} className="text-accent hover:underline">
                    {n.about.words}
                  </Link>
                ) : null}
                {can && n.guestId ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ms-auto"
                    disabled={busy}
                    aria-label={t("removeNamed", { note: short(n.text) })}
                    onClick={() => remove(n, n.guestId!)}
                    data-testid="remove-guest-note"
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
        <form onSubmit={add} className="flex flex-wrap items-center gap-2.5">
          <Input
            name="body"
            required
            maxLength={2000}
            placeholder={t("add")}
            aria-label={t("add")}
            className="min-w-48 flex-1"
          />
          <Button type="submit" variant="secondary" disabled={busy} data-testid="save-guest-note">
            {t("save")}
          </Button>
        </form>
      ) : null}
    </Card>
  );
}
