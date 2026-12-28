import type { AboutStay, StoryNote } from "@pms/db";
import Link from "@/components/link";
import { Stars } from "@/components/stars";
import { Card, Chip, ConfirmSubmit, Input, SubmitButton } from "@/components/ui";
import { channelName } from "@/lib/channels";
import { dotted } from "@/lib/format";
import { addGuestNoteAction, removeGuestNoteAction } from "../guests.actions";
import type { GuestPart } from "./part";

type Part = GuestPart & { className?: string };
const framed = (className: string | undefined) => (className ? { className } : {});

/** What the team wrote about them; what it wrote about one of their stays is read here as well. */
export function GuestNotes({ v, t, locale, on, className }: Part) {
  if (v.notes.length === 0 && !v.can.note) return null;
  const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);
  return (
    <Card title={t("notes.title")} {...framed(className)}>
      {v.notes.length > 0 ? (
        <ul
          className="mb-3 flex flex-col divide-y divide-border/70 text-sm"
          data-testid="guest-notes"
        >
          {v.notes.map((n) => (
            <li key={n.id} className="flex flex-col gap-1 py-2.5 first:pt-0">
              <p className="as-written whitespace-pre-wrap wrap-anywhere">{n.text}</p>
              <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{dotted(locale, n.author, on(n.at))}</span>
                {n.stay ? <OnStay stay={n.stay} t={t} on={on} /> : null}
                {v.can.note && n.guestId ? <Remove note={n} t={t} short={short} /> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {v.can.note ? (
        <form action={addGuestNoteAction} className="flex flex-wrap items-center gap-2.5">
          <input type="hidden" name="guestId" value={v.guest.id} />
          <Input
            name="body"
            required
            maxLength={2000}
            placeholder={t("notes.add")}
            aria-label={t("notes.add")}
            className="min-w-48 flex-1"
          />
          <SubmitButton variant="secondary" testId="save-guest-note">
            {t("notes.save")}
          </SubmitButton>
        </form>
      ) : null}
    </Card>
  );
}

function Remove({
  note,
  t,
  short,
}: {
  note: StoryNote;
  t: GuestPart["t"];
  short: (text: string) => string;
}) {
  return (
    <form action={removeGuestNoteAction} className="ms-auto">
      <input type="hidden" name="guestId" value={note.guestId!} />
      <input type="hidden" name="noteId" value={note.id} />
      <ConfirmSubmit
        variant="ghost"
        title={t("notes.removeTitle")}
        body={short(note.text)}
        confirmLabel={t("notes.removeConfirm")}
        cancelLabel={t("notes.keep")}
        aria-label={t("notes.removeNamed", { note: short(note.text) })}
        testId="remove-guest-note"
      >
        {t("notes.remove")}
      </ConfirmSubmit>
    </form>
  );
}

/** Which stay something was written about, and the way there. */
function OnStay({ stay, t, on }: { stay: AboutStay } & Pick<GuestPart, "t" | "on">) {
  return (
    <Link href={`/reservations/${stay.bookingId}`} className="text-accent hover:underline">
      {t("notes.onStay", { place: stay.propertyTitle, date: on(stay.arrivalDate) })}
    </Link>
  );
}

/** What they thought of their stays, and what was answered. */
export function GuestReviews({ v, t, locale, on, className }: Part) {
  if (!v.reviews || v.reviews.length === 0) return null;
  return (
    <Card title={t("reviews.title")} {...framed(className)} data-testid="guest-reviews">
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {v.reviews.map((r) => (
          <li key={r.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Stars rating={r.rating} />
              <span className="sr-only">{t("one.rating", { rating: r.rating / 2 })}</span>
              <span className="text-xs text-muted">
                {dotted(locale, channelName(r.ota), on(r.at), r.stay?.propertyTitle)}
              </span>
            </span>
            {r.text ? (
              <p className="as-written whitespace-pre-wrap wrap-anywhere">{r.text}</p>
            ) : (
              <p className="text-muted">{t(r.hidden ? "reviews.hidden" : "reviews.noWords")}</p>
            )}
            {r.answer ? (
              <div className="border-s-2 border-border ps-3 text-muted">
                <p className="text-xs font-semibold">{t("reviews.answer")}</p>
                <p className="as-written whitespace-pre-wrap wrap-anywhere">{r.answer}</p>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Every conversation with them, on whichever channel. */
export function GuestTalks({ v, t, locale, on, className }: Part) {
  if (!v.talks || v.talks.length === 0) return null;
  return (
    <Card title={t("talks.title")} {...framed(className)} data-testid="guest-talks">
      <ul className="flex flex-col gap-2 text-sm">
        {v.talks.map((k) => (
          <li key={k.threadId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link
              href={`/inbox?view=all&thread=${k.threadId}`}
              className="font-semibold hover:underline"
            >
              {dotted(locale, channelName(k.provider, t("direct")), k.propertyTitle)}
            </Link>
            <span className="text-xs text-muted">
              {k.lastAt ? t("talks.last", { date: on(k.lastAt) }) : t("talks.empty")}
            </span>
            {k.unread > 0 ? (
              <Chip size="sm" color="warning">
                {t("talks.unread", { n: k.unread })}
              </Chip>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
