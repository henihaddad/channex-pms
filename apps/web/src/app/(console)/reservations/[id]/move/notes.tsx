import { Alert, LinkButton, SubmitButton } from "@/components/ui";
import { channelName } from "@/lib/channels";
import { listWords } from "@/lib/nights";
import type { GuestNames } from "@/server/guest-name";
import type { Clash, MovedNote } from "@/server/moves";
import { writeToGuestAction } from "../../../inbox/inbox.actions";
import { clashNights } from "./clash-card";
import { MoveBack } from "./move-back";
import { placeName } from "@/lib/place-name";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** On the reservation: it is booked twice, and one press leads to the way out (spec 06 §6.2b). */
export function ClashNote({
  clash,
  bookingId,
  names,
  open,
  t,
  locale,
}: {
  clash: Clash;
  bookingId: string;
  names: GuestNames;
  /** The stay can still go somewhere else. */
  open: boolean;
  t: Say;
  locale: string;
}) {
  const here = clash.stays.find((s) => s.bookingId === bookingId);
  if (!here) return null;
  const others = clash.stays.filter((s) => s.bookingId !== bookingId);
  const words = {
    place: placeName(here),
    nights: clashNights(clash.nights, locale),
    names: listWords([...new Set(others.map((s) => names.other(s.guest?.short)))], locale),
  };
  return (
    <Alert
      tone={clash.accepted ? "default" : "error"}
      live={false}
      data-testid="clash-note"
      data-accepted={clash.accepted}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <span className="min-w-0 flex-1 basis-64">
          <strong className="font-semibold">
            {t(
              clash.kind === "closed"
                ? "clash.bannerClosed"
                : others.length > 0
                  ? "clash.bannerStays"
                  : "clash.bannerAlone",
              words,
            )}
          </strong>
          {clash.accepted ? <>. {t("clash.accepted")}</> : null}
        </span>
        {open ? (
          <LinkButton
            href={`/reservations/${bookingId}/move?room=${here.bookingRoomId}`}
            variant={clash.accepted ? "outline" : "danger"}
            size="sm"
            data-testid="settle-clash"
          >
            {t("clash.bannerGo")}
          </LinkButton>
        ) : null}
      </div>
    </Alert>
  );
}

/**
 * On a stay that is somewhere else than the channel thinks: where it came from, whether the guest
 * knows, and the way back.
 */
export function MovedNoteCard({
  moved,
  bookingId,
  propertyId,
  here,
  otaName,
  direct,
  name,
  canMoveBack,
  when,
  t,
}: {
  moved: MovedNote;
  bookingId: string;
  propertyId: string;
  /** Where the guest is now, in words. */
  here: string;
  otaName: string | null;
  direct: boolean;
  name: string;
  canMoveBack: boolean;
  when: (iso: string) => string;
  t: Say;
}) {
  const from = moved.soldAs ?? moved.from.title;
  return (
    <Alert tone="info" live={false} data-testid="moved-note" data-told={moved.toldAt !== null}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <span className="min-w-0 flex-1 basis-64">
          <strong className="font-semibold">{t("moved.title", { from })}</strong>
          <span className="mt-0.5 block text-xs opacity-90">
            {[
              moved.byName
                ? t("moved.by", { name: moved.byName, when: when(moved.at) })
                : when(moved.at),
              direct ? null : t("moved.channel", { channel: channelName(otaName), from }),
              moved.toldAt ? t("moved.told", { name, when: when(moved.toldAt) }) : null,
              canMoveBack && !moved.wayBack
                ? t("moved.noWayBack", { place: moved.from.title })
                : null,
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
        </span>
        <span className="flex flex-wrap items-start gap-2">
          {moved.toldAt ? null : (
            <form action={writeToGuestAction}>
              <input type="hidden" name="bookingId" value={bookingId} />
              <input type="hidden" name="propertyId" value={propertyId} />
              <input type="hidden" name="write" value="moved" />
              <SubmitButton size="sm" testId="tell-guest">
                {t("moved.tell", { name })}
              </SubmitButton>
            </form>
          )}
          {canMoveBack && moved.wayBack ? (
            <MoveBack
              bookingId={bookingId}
              propertyId={propertyId}
              labels={{
                go: t("moved.back"),
                going: t("going"),
                title: t("moved.backTitle", { name, place: moved.from.title }),
                body: t("moved.backBody", { here }),
                keep: t("moved.backKeep"),
              }}
            />
          ) : null}
        </span>
      </div>
    </Alert>
  );
}
