import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import type { checkinFormState } from "@pms/core";
import Link from "@/components/link";
import { Card, Chip } from "@/components/ui";
import { asWritten, dayMonthYearInText, dayThere, dotted, instant } from "@/lib/format";
import { codeName } from "@/lib/iso";
import type { GuestNames } from "@/server/guest-name";
import type { GuestHere } from "@/server/guests";
import { sameWords } from "../guests/[id]/part";
import { SameGuests } from "../guests/same";
import { asSide } from "../guests/words";
import type { ReservationView } from "../reservations.actions";
import { GuestContact, OpenPortalButton } from "./panels";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** Who comes, whether they were here before, what was written about them, and how to reach them. */
export async function GuestCard({
  view,
  name,
  names,
  form,
  locale,
}: {
  view: ReservationView;
  /** Their whole name; empty when nobody is named. */
  name: string;
  names: GuestNames;
  form: ReturnType<typeof checkinFormState>;
  locale: string;
}) {
  const { detail: d, guest } = view;
  const [t, tg] = [await getTranslations("reservations"), await getTranslations("guests")];
  const called = names.named(name);
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0));
  return (
    <Card title={t("guest")} className="max-lg:order-2" data-testid="guest-card">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft text-sm font-bold text-accent-soft-foreground"
        >
          {initials.join("").toUpperCase() || <Somebody />}
        </span>
        <div className="min-w-0">
          {guest ? (
            <Link
              href={`/reservations/guests/${guest.person}`}
              className="font-semibold hover:underline"
              data-testid="guest-page"
            >
              <bdi>{called}</bdi>
            </Link>
          ) : (
            <p className="font-semibold">{called}</p>
          )}
          <p className="text-xs text-muted">
            {dotted(
              locale,
              // an erased guest is not told apart from anybody any more: which stay it was is unknown
              !guest?.erasedAt && d.guestStays > 0 && t("guestCard.nthStay", { n: d.guestStays }),
              d.guest?.country && codeName("region", d.guest.country, locale),
              d.guest?.language &&
                t("guestCard.speaks", {
                  language: codeName("language", d.guest.language, locale),
                }),
            )}
          </p>
        </div>
      </div>
      {guest && guest.notes.length > 0 ? (
        <ul
          className="mt-4 flex flex-col gap-1.5 rounded-control bg-warning-soft px-3.5 py-2.5 text-sm text-warning-soft-foreground"
          aria-label={tg("notes.title")}
          data-testid="about-guest"
        >
          {guest.notes.map((n) => (
            <li key={n.id} className="as-written whitespace-pre-wrap wrap-anywhere">
              {n.text}
            </li>
          ))}
        </ul>
      ) : null}
      {guest?.erasedAt ? (
        <p className="mt-4 text-sm text-muted" data-testid="guest-is-erased">
          {tg("one.erased", {
            date: dayMonthYearInText(
              dayThere(instant(guest.erasedAt), d.timezone),
              view.today,
              locale,
            ),
          })}
        </p>
      ) : (
        <dl className="mt-4 grid grid-cols-[max-content_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
          {d.guest ? (
            <GuestContact
              bookingId={d.id}
              guestId={d.guest.id}
              has={{
                email: d.guest.hasEmail,
                phone: d.guest.hasPhone,
                address: d.guest.hasAddress,
              }}
              labels={{
                email: t("guestCard.email"),
                phone: t("guestCard.phone"),
                address: t("guestCard.address"),
                company: t("guestCard.company"),
                onFile: t("guestCard.onFile"),
                none: "—",
                reveal: t("guestCard.show"),
                revealedFor: t.raw("guestCard.revealedFor") as string,
              }}
            />
          ) : null}
          <dt className="text-muted">{t("guestCard.portal")}</dt>
          <dd>
            <OpenPortalButton bookingId={d.id} label={t("guestCard.openPortal")} />
          </dd>
          <dt className="text-muted">{t("guestCard.form")}</dt>
          <dd>
            <FormChip form={form} t={t} />
          </dd>
        </dl>
      )}
    </Card>
  );
}

/** A head and shoulders, where nobody is named. */
const Somebody = () => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6" strokeLinecap="round" />
  </svg>
);

function FormChip({ form, t }: { form: ReturnType<typeof checkinFormState>; t: Say }): ReactNode {
  if (form.kind === "done")
    return (
      <Chip color="success" size="sm">
        {t("guestCard.formDone")}
      </Chip>
    );
  if (form.kind === "missing_guests")
    return (
      <Chip color="warning" size="sm">
        {t("chips.formMissing", { n: form.missing })}
      </Chip>
    );
  return <Chip size="sm">{t("guestCard.formNotStarted")}</Chip>;
}

/**
 * The guest is not wanted back, or looks like somebody who is not (spec 08 GST-5). It stays on the
 * page once somebody said that they are two people, because it holds that answer and the way back.
 */
export async function UnwantedNote({
  guest,
  comes,
  channel,
  today,
  when,
  locale,
}: {
  guest: GuestHere;
  /** The stay is still ahead. */
  comes: boolean;
  /** Who sold it; null for a booking of our own. */
  channel: string | null;
  today: string;
  when: (iso: string) => string;
  locale: string;
}) {
  const t = await getTranslations("guests");
  const { unwanted: u, unsure } = guest;
  const sure = u?.by === "guest";
  const colours = sure
    ? "border-danger/30 bg-danger-soft text-danger-soft-foreground"
    : "border-warning/30 bg-warning-soft text-warning-soft-foreground";
  return (
    <section
      className={u ? `flex flex-col gap-3 rounded-card border p-5 text-sm ${colours}` : "contents"}
      data-testid="unwanted-guest"
      data-by={u?.by}
    >
      {u ? (
        <div>
          <h2 className="font-sans text-base font-bold">{t(`here.${u.by}`, { name: u.name })}</h2>
          <p className="mt-1 wrap-anywhere" data-testid="unwanted-why">
            {asWritten(locale, u.why)}
          </p>
          <p className="mt-1 text-xs">
            {u.saidBy
              ? t("bar.saidBy", { name: u.saidBy, date: when(u.since) })
              : t("bar.since", { date: when(u.since) })}
          </p>
          {comes && sure ? (
            <p className="mt-2">
              {channel ? t("here.comesThere", { channel }) : t("here.comesDirect")}
            </p>
          ) : null}
          <Link
            href={`/reservations/guests/${u.person}`}
            className="mt-2 inline-block font-semibold underline"
          >
            {t("here.see")}
          </Link>
        </div>
      ) : null}
      {guest.can.change ? (
        <SameGuests
          pairs={
            unsure
              ? [
                  {
                    one: asSide(unsure.one, today, t, locale),
                    other: asSide(unsure.other, today, t, locale),
                    by: t(`same.by.${unsure.by}`),
                  },
                ]
              : []
          }
          both
          words={sameWords(t)}
        />
      ) : null}
    </section>
  );
}
