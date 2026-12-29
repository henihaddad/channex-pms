"use client";

import { useOptimistic, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Photos, type PhotoShown } from "@/components/photos";
import { Button, Card, TextareaField } from "@/components/ui";
import { useChange } from "@/components/use-change";
import type { LinkToSend } from "@/server/links";
import { SendLink, useAct } from "../../crews/people-dialogs";
import { askAboutAction, noteOnCleanAction, takePhotoAwayAction } from "./clean.actions";

/** The photos of one thing. Whoever gives out the cleans can take one away for good. */
export function CleanPhotos({
  photos,
  zone,
  taskId,
  mayRemove,
}: {
  photos: readonly PhotoShown[];
  zone: string;
  taskId: string;
  mayRemove: boolean;
}) {
  const t = useTranslations("photos");
  const { toast, change } = useChange();
  const [shown, drop] = useOptimistic(photos, (list, id: string) =>
    list.filter((p) => p.id !== id),
  );
  return (
    <>
      <Photos
        photos={shown}
        zone={zone}
        forGood
        onRemove={
          mayRemove
            ? (id) =>
                change(() => takePhotoAwayAction({ taskId, id }), t("removed"), {
                  meanwhile: () => drop(id),
                })
            : undefined
        }
      />
      {toast}
    </>
  );
}

/** For whoever has a clean and has not answered: the question, ready for a chat. */
export function AskThem({
  taskId,
  person,
}: {
  taskId: string;
  person: { id: string; name: string };
}) {
  const t = useTranslations("operations.clean");
  const { toast, show } = useChange();
  const { act, busy } = useAct((error) => show({ text: error, error: true }));
  const [link, setLink] = useState<LinkToSend | null>(null);
  return (
    <>
      <Button
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() =>
          act(
            () => askAboutAction({ taskId, userId: person.id }),
            (r) => setLink(r.link),
          )
        }
        data-testid="ask-them"
      >
        {t("ask", { name: person.name })}
      </Button>
      {link ? <SendLink link={link} why="clean" onClose={() => setLink(null)} show={show} /> : null}
      {toast}
    </>
  );
}

/** What whoever cleans should know; it stands on their page beside the clean. */
export function NoteOnClean({ taskId, note }: { taskId: string; note: string }) {
  const t = useTranslations("operations.clean.note");
  const { toast, busy, change } = useChange();
  const save = (text: string) => noteOnCleanAction({ taskId, note: text });
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = String(new FormData(e.currentTarget).get("note")).trim();
    if (text === note) return;
    change(() => save(text), t(text === "" ? "gone" : "saved"), { back: () => save(note) });
  };
  return (
    <Card>
      <form
        // what an undo brings back stands in the field again
        key={note}
        onSubmit={send}
        className="flex flex-col items-start gap-3"
      >
        <TextareaField
          name="note"
          label={t("title")}
          description={t("hint")}
          defaultValue={note}
          rows={3}
          maxLength={2000}
          className="[&_textarea]:[unicode-bidi:plaintext]"
        />
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          disabled={busy}
          aria-busy={busy || undefined}
          data-testid="save-note"
        >
          {t("save")}
        </Button>
      </form>
      {toast}
    </Card>
  );
}
