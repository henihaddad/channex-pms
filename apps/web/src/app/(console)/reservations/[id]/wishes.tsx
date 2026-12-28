import type { GuestWishes } from "@pms/db";
import { KeptForm, SubmitButton, TextareaField, buttonClasses, cn } from "@/components/ui";
import { addNoteAction } from "../reservations.actions";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * What the guest asked for, next to when they come (spec 05 BK-12), and the way on to the people who
 * can prepare it (spec 08 OPS-9). Somebody here decides what the cleaners need to know: a wish may
 * hold a phone number or something about a guest's health.
 */
export function Wishes({
  wishes,
  name,
  bookingId,
  propertyId,
  told,
  canTell,
  t,
}: {
  wishes: GuestWishes;
  name: string;
  bookingId: string;
  propertyId: string;
  /** Whether the cleaners have a note about this stay already. */
  told: boolean;
  canTell: boolean;
  t: T;
}) {
  const said = [
    { where: t("wishes.whenBooking"), lines: wishes.booking },
    { where: t("wishes.onForm"), lines: wishes.form },
  ].filter(({ lines }) => lines.length > 0);
  if (said.length === 0) return null;
  const all = said.flatMap(({ lines }) => lines);
  return (
    <section
      aria-labelledby="wishes-title"
      className="rounded-card border border-accent/25 bg-accent-soft/40 px-4 py-3.5"
      data-testid="wishes"
    >
      <h3 id="wishes-title" className="text-sm font-semibold">
        {t("wishes.title", { name })}
      </h3>
      {said.map(({ where, lines }) => (
        <div key={where} className="mt-1.5">
          <h4 className="text-xs text-muted">{where}</h4>
          <ul className="flex flex-col gap-1 text-sm">
            {lines.map((text) => (
              <li key={text} className="wrap-anywhere">
                <bdi>{text}</bdi>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {told ? (
        <p className="mt-2.5 text-xs text-muted" data-testid="cleaners-told">
          {t("wishes.told")}{" "}
          <a href="#notes" className="font-semibold text-accent underline">
            {t("wishes.toNotes")}
          </a>
        </p>
      ) : canTell ? (
        <details className="mt-3">
          <summary
            className={cn(buttonClasses("secondary", "sm"), "list-none")}
            data-testid="tell-cleaners"
          >
            {t("wishes.tell")}
          </summary>
          <KeptForm action={addNoteAction} className="mt-3 flex flex-col items-start gap-2.5">
            <input type="hidden" name="bookingId" value={bookingId} />
            <input type="hidden" name="propertyId" value={propertyId} />
            <input type="hidden" name="cleaners" value="on" />
            <TextareaField
              label={t("wishes.what")}
              name="body"
              id="tell-cleaners"
              required
              maxLength={2000}
              rows={Math.min(6, all.length + 1)}
              defaultValue={all.join("\n")}
              description={t("wishes.whatHint", { name })}
            />
            <SubmitButton size="sm" testId="tell-cleaners-send">
              {t("wishes.send")}
            </SubmitButton>
          </KeptForm>
        </details>
      ) : null}
    </section>
  );
}
