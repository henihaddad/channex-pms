import { Card, Checkbox, Chip, ConfirmSubmit, Input, SubmitButton, cn } from "@/components/ui";
import { addNoteAction, removeNoteAction, type ReservationView } from "../reservations.actions";

type T = (key: string, values?: Record<string, string | number>) => string;

/** What the team writes down about a stay, and which of it the cleaners read as well (OPS-9). */
export function Notes({
  notes,
  bookingId,
  propertyId,
  can,
  when,
  t,
  className,
}: {
  notes: ReservationView["notes"];
  bookingId: string;
  propertyId: string;
  can: boolean;
  when: (iso: string) => string;
  t: T;
  className?: string;
}) {
  const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);
  return (
    <Card title={t("notes")} id="notes" className={cn("scroll-mt-20", className)}>
      {notes.length > 0 ? (
        <ul className="mb-3 flex flex-col divide-y divide-border/70 text-sm" data-testid="notes">
          {notes.map((n) => (
            <li key={n.id} className="flex flex-col gap-1 py-2.5 first:pt-0">
              <p className="as-written whitespace-pre-wrap wrap-anywhere">{n.body}</p>
              <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {n.pinned ? (
                  <Chip size="sm" color="warning">
                    {t("pinned")}
                  </Chip>
                ) : null}
                {n.readers === "cleaners" ? (
                  <Chip size="sm" color="info">
                    {t("noteCard.cleanersSee")}
                  </Chip>
                ) : null}
                <span className="first-letter:uppercase">{when(n.createdAt)}</span>
                {can ? (
                  <form action={removeNoteAction} className="ms-auto">
                    <input type="hidden" name="bookingId" value={bookingId} />
                    <input type="hidden" name="propertyId" value={propertyId} />
                    <input type="hidden" name="noteId" value={n.id} />
                    <ConfirmSubmit
                      variant="ghost"
                      size="sm"
                      title={t("noteCard.removeTitle")}
                      body={short(n.body)}
                      confirmLabel={t("noteCard.removeConfirm")}
                      cancelLabel={t("noteCard.removeKeep")}
                      aria-label={t("noteCard.removeNamed", { note: short(n.body) })}
                      testId="remove-note"
                    >
                      {t("noteCard.remove")}
                    </ConfirmSubmit>
                  </form>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {can ? (
        <form action={addNoteAction} className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <input type="hidden" name="bookingId" value={bookingId} />
          <input type="hidden" name="propertyId" value={propertyId} />
          <Input
            name="body"
            required
            maxLength={2000}
            placeholder={t("addNote")}
            aria-label={t("addNote")}
            className="min-w-48 flex-1 basis-full"
          />
          <Checkbox name="pinned">{t("pin")}</Checkbox>
          <Checkbox name="cleaners">{t("noteCard.forCleaners")}</Checkbox>
          <SubmitButton variant="secondary" className="ms-auto">
            {t("saveNote")}
          </SubmitButton>
        </form>
      ) : null}
    </Card>
  );
}
