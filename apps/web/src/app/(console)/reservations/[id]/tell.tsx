import type { ReactNode } from "react";
import Link from "@/components/link";
import { Alert } from "@/components/ui";
import { exactMoney, moment } from "@/lib/format";
import { noShowFee } from "@/server/no-shows";
import type { ReservationView } from "../reservations.actions";
import { AskFirst, type AskFirstWords } from "./end-stay";
import { endForCardAction, reportCardAction, tellNoShowAction } from "./tell.actions";
import { cardNote, noShowNote, type Note, type Telling } from "./tell-words";

/**
 * What the channel that sold a stay knows about it (spec 05 BK-13; persona: front office): that
 * nobody came, or that the guest's card does not work. It says what the channel answered, what
 * happens next by itself, and offers the one button that moves it on.
 */
interface ToldProps {
  view: ReservationView;
  /** The guest, by the name the rest of the page uses. */
  name: string;
  channel: string;
  say: Telling["say"];
  locale: string;
}

const teller = ({ view: v, name, channel, say, locale }: ToldProps): Telling => ({
  ...{ say, channel, name, locale },
  ...{ timezone: v.detail.timezone, today: v.today },
});

function Said({ note }: { note: Note }) {
  return (
    <Alert tone={note.tone} live={false}>
      {note.text.join(" ")}
    </Alert>
  );
}

/** What the three dialogs say alike. */
const common = ({ channel, say }: ToldProps): Pick<AskFirstWords, "keep" | "pending" | "done"> => ({
  keep: say("later"),
  pending: say("telling", { channel }),
  done: "",
});

const stay = ({ view: { detail: d } }: ToldProps) => ({
  bookingId: d.id,
  propertyId: d.propertyId,
});

/** Under the actions of a stay nobody came for. */
export function NoShowTold({
  guest,
  ...p
}: ToldProps & { /** For a new reservation. */ guest: string }) {
  const { view: v, channel, say, locale } = p;
  const d = v.detail;
  if (!v.talk) return null;
  const { note, button } = noShowNote(v.talk.noShow, teller(p));
  const ended = v.talk.noShow.last?.state === "told" && v.can.move && d.departureDate > v.today;
  const again = new URLSearchParams({
    ...{ propertyId: d.propertyId, guest },
    arrivalDate: d.arrivalDate > v.today ? d.arrivalDate : v.today,
    departureDate: d.departureDate,
  });
  const fee = noShowFee(v.folios);
  const collectsHere = d.paymentCollect !== "ota";
  const says = d.status === "cancelled" ? null : note;
  const tells = button !== null && v.can.checkIn;
  if (!says && !tells && !ended) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="channel-told">
      {says ? <Said note={says} /> : null}
      {tells ? (
        <AskFirst
          action={tellNoShowAction}
          hidden={stay(p)}
          words={{
            ...common(p),
            title: say("title", { channel }),
            trigger: say(button, { channel }),
            effects: [
              say("does", { channel }),
              ...(v.talk.noShow.doubtful ? [say("doubt", { channel })] : []),
              ...(!collectsHere
                ? []
                : [
                    fee > 0
                      ? say("fee", { amount: exactMoney(fee, d.currency, locale) })
                      : say("free"),
                  ]),
            ],
            waive: collectsHere
              ? null
              : { label: say("waive"), hint: say("waiveHint", { channel }) },
            confirm: say("button", { channel }),
          }}
          confirmVariant="danger"
          size="md"
          className="w-full"
          testId="tell-no-show"
        />
      ) : null}
      {ended ? (
        <p className="text-sm text-muted" data-testid="book-again">
          {say("instead", { channel })}{" "}
          <Link
            href={`/reservations/new?${again.toString()}`}
            className="font-semibold text-accent hover:underline"
          >
            {say("makeNew")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** The card that came with the booking: shown by the button in `children`, and what the channel can do about it. */
export function CardTold({ children, ...p }: ToldProps & { children: ReactNode }) {
  const { view: v, name, channel, say, locale } = p;
  if (v.detail.instruments.length === 0) return null;
  const card = v.detail.status === "cancelled" ? null : v.talk?.card;
  const { note, report, end } = card ? cardNote(card, teller(p)) : NOTHING;
  const time = (ms: number) => moment(new Date(ms).toISOString(), v.detail.timezone, locale);
  return (
    <div className="flex flex-col gap-2" data-testid="card-told">
      {note ? <Said note={note} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {card && report && v.can.collect ? (
          <AskFirst
            action={reportCardAction}
            hidden={stay(p)}
            words={{
              ...common(p),
              title: say("card.title", { channel }),
              trigger: say(report),
              effects: [
                say("card.does", { channel, name }),
                say("card.time", { until: time(card.timeUntil) }),
              ],
              confirm: say("card.confirm"),
            }}
            size="sm"
            testId="report-card"
          />
        ) : null}
        {end && v.can.cancel ? (
          <AskFirst
            action={endForCardAction}
            hidden={stay(p)}
            words={{
              ...common(p),
              title: say("card.endTitle"),
              trigger: say(end),
              effects: [say("card.endDoes", { channel, name }), say("card.endNights")],
              confirm: say("card.endConfirm"),
            }}
            confirmVariant="danger"
            size="sm"
            className="text-danger"
            testId="end-for-card"
          />
        ) : null}
      </div>
    </div>
  );
}

const NOTHING: ReturnType<typeof cardNote> = { note: null, report: null, end: null };
