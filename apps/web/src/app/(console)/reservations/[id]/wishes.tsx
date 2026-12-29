"use client";

import type { FormEvent } from "react";
import { useTranslations } from "next-intl";
import type { GuestWishes } from "@pms/db";
import { Button, TextareaField, buttonClasses, cn } from "@/components/ui";
import { useChange } from "@/components/use-change";
import { addNoteAction, removeNoteAction } from "./notes.actions";
import type { Stay } from "./notes";

/**
 * What the guest asked for, below when they come (spec 05 BK-12), and the way on to the people who
 * can prepare it (spec 08 OPS-19). Somebody here decides what the cleaners need to know: a wish may
 * hold a phone number or something about a guest's health.
 */
export function Wishes({
  wishes,
  name,
  stay,
  told,
  canTell,
}: {
  wishes: GuestWishes;
  name: string;
  stay: Stay;
  /** Whether the cleaners have a note about this stay already. */
  told: boolean;
  canTell: boolean;
}) {
  const t = useTranslations("reservations.wishes");
  const { toast, busy, change } = useChange();
  const said = [
    { where: t("whenBooking"), lines: wishes.booking },
    { where: t("onForm"), lines: wishes.form },
  ].filter(({ lines }) => lines.length > 0);
  if (said.length === 0) return null;
  const all = said.flatMap(({ lines }) => lines);
  const tell = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = String(new FormData(e.currentTarget).get("body")).trim();
    if (body === "") return;
    let noteId = "";
    change(
      async () => {
        noteId = await addNoteAction({ ...stay, body, cleaners: true });
      },
      t("sent"),
      { back: () => removeNoteAction({ ...stay, noteId }) },
    );
  };
  return (
    <section
      aria-labelledby="wishes-title"
      className="rounded-card border border-accent/25 bg-accent-soft/40 px-4 py-3.5"
      data-testid="wishes"
    >
      <h3 id="wishes-title" className="text-sm font-semibold">
        {t("title", { name })}
      </h3>
      {said.map(({ where, lines }) => (
        <div key={where} className="mt-1.5">
          <h4 className="text-xs text-muted">{where}</h4>
          <ul className="flex flex-col gap-1 text-sm">
            {lines.map((text) => (
              <li key={text} dir="auto" className="wrap-anywhere">
                {text}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {told ? (
        <p className="mt-2.5 text-xs text-muted" data-testid="cleaners-told">
          {t("told")}{" "}
          <a href="#notes" className="font-semibold text-accent underline">
            {t("toNotes")}
          </a>
        </p>
      ) : canTell ? (
        <details className="mt-3">
          <summary
            className={cn(buttonClasses("secondary", "sm"), "list-none")}
            data-testid="tell-cleaners"
          >
            {t("tell")}
          </summary>
          <form onSubmit={tell} className="mt-3 flex flex-col items-start gap-2.5">
            <TextareaField
              label={t("what")}
              name="body"
              id="tell-cleaners"
              required
              maxLength={2000}
              rows={Math.min(6, all.length + 1)}
              defaultValue={all.join("\n")}
              description={t("whatHint", { name })}
            />
            <Button type="submit" size="sm" disabled={busy} data-testid="tell-cleaners-send">
              {t("send")}
            </Button>
          </form>
        </details>
      ) : null}
      {toast}
    </section>
  );
}
