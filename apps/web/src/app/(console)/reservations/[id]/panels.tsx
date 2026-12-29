"use client";

import { Fragment, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  openGuestPortalAction,
  revealGuestPii,
  revealInstrument,
  type GuestContactDetails,
} from "../reservations.actions";
import { sendConfirmationAction } from "../money.actions";
import { moveRoomsAction, undoStayAction } from "../../calendar/rooms.actions";
import { RoomPicker } from "@/components/calendar/room-picker";
import { StayDates } from "@/components/calendar/stay-dates";
import { usePasswordAgain } from "@/components/password-again";
import { Button, useToast } from "@/components/ui";
import { money } from "@/lib/format";

/** A small key hint next to a button ("C"); not on a phone, which has no keys to press. */
export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="ms-1 rounded-md border border-current/25 px-1.5 py-px font-sans text-[11px] font-semibold opacity-70 pointer-coarse:hidden">
      {children}
    </kbd>
  );
}

/**
 * The page's single keys (Shortcuts board): C check in, M move, D change dates, $ record a
 * payment, O open the guest portal. Each presses the visible control marked `data-hotkey`, so a key
 * does exactly what the button does. Nothing fires while typing, with a modifier, or as the second
 * key of the console's "g" chord.
 */
export function ReservationHotkeys() {
  useEffect(() => {
    let lastG = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // a dialog is a question of its own: no key acts on the page behind it
      if (document.querySelector("dialog[open]")) return;
      const k = e.key === "$" ? "$" : e.key.toLowerCase();
      if (k === "g") {
        lastG = Date.now();
        return;
      }
      if (Date.now() - lastG < 1200) return;
      if (!["c", "m", "d", "$", "o"].includes(k)) return;
      const target = document.querySelector<HTMLElement>(`[data-hotkey="${k}"]`);
      if (!target || target.getAttribute("aria-disabled") === "true") return;
      e.preventDefault();
      target.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}

/**
 * How to reach the guest, and where they live when they said so. It stays sealed until a
 * `booking:read_pii` reader asks; every reveal is audited.
 */
export function GuestContact({
  bookingId,
  guestId,
  has,
}: {
  bookingId: string;
  guestId: string;
  /** What is on file. `address`: the address or the company they gave for this stay. */
  has: Record<"email" | "phone" | "address", boolean>;
}) {
  const t = useTranslations("reservations.guestCard");
  const [pii, setPii] = useState<GuestContactDetails | null>(null);
  const [pending, start] = useTransition();
  const { address, company } = pii ?? {};
  const words = (parts: ReadonlyArray<string | undefined>, between: string) =>
    parts.filter(Boolean).join(between);
  const rows: Array<{ key: string; on: boolean; value: string | null | undefined }> = [
    { key: "email", on: has.email, value: pii?.email },
    { key: "phone", on: has.phone, value: pii?.phone },
  ];
  if (has.address && (!pii || address))
    rows.push({
      key: "address",
      on: true,
      value: words([address?.line, words([address?.postcode, address?.city], " ")], ", "),
    });
  if (company)
    rows.push({
      key: "company",
      on: true,
      value: words([company.name, words([company.numberKind, company.number], " ")], " · "),
    });
  const first = rows.find((r) => r.on);
  return (
    <>
      {rows.map((r) => (
        <Fragment key={r.key}>
          <dt className="text-muted">{t(r.key)}</dt>
          <dd className="min-w-0 wrap-anywhere">
            <bdi className="me-2">{pii ? (r.value ?? "—") : r.on ? t("onFile") : "—"}</bdi>
            {!pii && r === first ? (
              <button
                type="button"
                className="text-xs font-semibold text-accent underline"
                disabled={pending}
                data-testid="reveal-pii"
                onClick={() =>
                  start(async () => setPii(await revealGuestPii({ bookingId, guestId })))
                }
              >
                {t("show")}
              </button>
            ) : null}
            {pii && r === rows.at(-1) ? (
              <span className="block text-xs text-muted" data-testid="guest-pii">
                {t("revealedFor", { name: `${pii.name} ${pii.surname}` })}
              </span>
            ) : null}
          </dd>
        </Fragment>
      ))}
    </>
  );
}

/** "O": a fresh one-hour portal session for this booking, opened in a new tab. */
export function OpenPortalButton({ bookingId, label }: { bookingId: string; label: string }) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        className="font-semibold text-accent hover:underline"
        data-hotkey="o"
        data-testid="open-portal"
        disabled={pending}
        onClick={() => {
          // open the tab inside the click, so the browser does not block it as a popup
          const tab = window.open("about:blank", "_blank");
          start(async () => {
            try {
              const { url } = await openGuestPortalAction({ bookingId });
              if (tab) tab.location.href = url;
              else window.location.href = url;
            } catch (e) {
              tab?.close();
              setError(e instanceof Error ? e.message : String(e));
            }
          });
        }}
      >
        {label}
        <Kbd>O</Kbd>
      </button>
      {error ? <span className="block text-xs text-danger">{error}</span> : null}
    </>
  );
}

/** The card the channel passed on: shown after the password, each look on the record (PCI-5). */
export function InstrumentPanel({
  bookingId,
  count,
  label,
  currency,
  locale,
  words,
}: {
  bookingId: string;
  count: number;
  label: string;
  currency: string;
  locale: string;
  /** "expires {expiry}", "Virtual card balance {amount} until {date}". */
  words: { expires: string; vcc: string };
}) {
  const [rows, setRows] = useState<Array<{
    id: string;
    cardType: string | null;
    maskedNumber: string | null;
    expiry: string | null;
    vccBalanceMinor: number | null;
    vccEffectiveTo: string | null;
  }> | null>(null);
  const [error, setError] = useState("");
  const [password, withPassword] = usePasswordAgain();
  const [pending, start] = useTransition();
  if (count === 0) return null;
  return (
    <div className="text-sm">
      {rows ? (
        rows.map((i) => (
          <p key={i.id} className="font-mono text-xs">
            {i.cardType} {i.maskedNumber} · {words.expires.replace("{expiry}", i.expiry ?? "?")}
            {i.vccBalanceMinor !== null
              ? ` · ${words.vcc
                  .replace("{amount}", money(i.vccBalanceMinor, currency, locale))
                  .replace("{date}", i.vccEffectiveTo ?? "?")}`
              : ""}
          </p>
        ))
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          data-testid="reveal-card"
          onClick={() =>
            start(async () => {
              try {
                const r = await withPassword(() => revealInstrument({ bookingId }));
                if (r.cards) setRows(r.cards);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            })
          }
        >
          {label}
        </Button>
      )}
      {password}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

/**
 * Change the dates of a stay sold here, with the form the calendar's drag opens: the new price
 * next to the agreed one, the rules it breaks and what happens to the room, before it is saved.
 */
export function ChangeDates({
  propertyId,
  bookingRoomId,
  now,
}: {
  propertyId: string;
  bookingRoomId: string;
  now: { from: string; to: string };
}) {
  const t = useTranslations("stays");
  const router = useRouter();
  const [toast, show] = useToast();
  return (
    <div className="mt-3 rounded-card border border-border p-4">
      <StayDates
        key={`${now.from}|${now.to}`}
        propertyId={propertyId}
        bookingRoomId={bookingRoomId}
        now={now}
        onDone={({ undo, message }) => {
          router.refresh();
          show({
            text: message,
            action: {
              label: t("undo"),
              run: async () => {
                const r = await undoStayAction(undo).catch(() => null);
                router.refresh();
                show(r?.ok ? { text: t("undone") } : { text: t("undoLost"), error: true });
              },
            },
          });
        }}
      />
      {toast}
    </div>
  );
}

/** The room of one stay on the reservation's own page: move it, keep it, take it out. */
export function StayRoom(
  props: Omit<Parameters<typeof RoomPicker>[0], "onMoved" | "onLocked" | "roomTypeTitle">,
) {
  const t = useTranslations("stays");
  const router = useRouter();
  const [toast, show] = useToast();
  return (
    <div className="max-w-sm">
      <RoomPicker
        {...props}
        roomTypeTitle={null}
        onMoved={(undo, message) => {
          router.refresh();
          show({
            text: message,
            action: {
              label: t("undo"),
              run: async () => {
                const r = await moveRoomsAction({
                  propertyId: props.propertyId,
                  moves: undo,
                }).catch(() => null);
                router.refresh();
                show(r?.ok ? { text: t("undone") } : { text: t("undoLost"), error: true });
              },
            },
          });
        }}
      />
      {toast}
    </div>
  );
}

/** The guest's confirmation once more, for the one who deleted it or wrote a wrong address first. */
export function SendConfirmation({
  bookingId,
  propertyId,
  name,
}: {
  bookingId: string;
  propertyId: string;
  name: string;
}) {
  const t = useTranslations("reservations");
  const [toast, show] = useToast();
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="secondary"
        fullWidth
        disabled={pending}
        data-testid="send-confirmation"
        onClick={() =>
          start(async () => {
            const fd = new FormData();
            fd.set("bookingId", bookingId);
            fd.set("propertyId", propertyId);
            await sendConfirmationAction(fd).then(
              () => show({ text: t("actions.confirmationSent", { name }) }),
              () => show({ text: t("pay.failed"), error: true }),
            );
          })
        }
      >
        {t("actions.confirmation")}
      </Button>
      {toast}
    </>
  );
}
