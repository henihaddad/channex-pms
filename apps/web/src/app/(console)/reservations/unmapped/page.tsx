import { getLocale, getTranslations } from "next-intl/server";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, EmptyState, LinkButton, PageHeader, Select, SubmitButton } from "@/components/ui";
import { channelLabel, stay } from "@/lib/format";
import { guard } from "@/server/guard";
import { loadUnmappedQueue, resolveUnmappedAction } from "../reservations.actions";

export async function generateMetadata() {
  const t = await getTranslations("reservations");
  return { title: t("unmappedQueue") };
}

/**
 * Reservations that need a room (spec 08 §8.5): the channel's room and rate codes, ranked
 * suggestions, one click to give the stay a room; then match rooms so it does not happen again.
 */
export default async function UnmappedPage() {
  const [t, locale] = await Promise.all([getTranslations("reservations"), getLocale()]);
  const queue = await guard(() => loadUnmappedQueue());
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("unmappedQueue")}
        description={t("unmappedLead")}
        actions={
          queue.length > 0 ? (
            <LinkButton href="/channels/rooms" size="sm">
              {t("matchRooms")}
            </LinkButton>
          ) : null
        }
      />
      {queue.length === 0 ? (
        <EmptyState
          title={t("queueEmpty")}
          action={
            <LinkButton href="/reservations" variant="secondary" size="sm">
              {t("backToReservations")}
            </LinkButton>
          }
        />
      ) : (
        <Card>
          <ul className="divide-y divide-border">
            {queue.map((b) => (
              <li
                key={b.id}
                className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                data-testid="unmapped-row"
              >
                <div>
                  <h2 className="font-sans text-sm font-semibold">
                    <Link href={`/reservations/${b.id}`} className="hover:underline">
                      {stay(b.arrivalDate, b.departureDate, locale)}
                    </Link>
                  </h2>
                  <p className="text-sm text-muted">
                    <Dotted
                      parts={[
                        b.propertyTitle,
                        channelLabel(b.otaName, t("direct")),
                        b.otaReservationCode,
                      ]}
                    />
                  </p>
                  {(b.rooms[0]?.otaRoomCode ?? b.rooms[0]?.otaRateCode) ? (
                    <p className="mt-0.5 text-xs text-muted">
                      {t("channelCodes", {
                        room: b.rooms[0]?.otaRoomCode ?? "?",
                        rate: b.rooms[0]?.otaRateCode ?? "?",
                      })}
                    </p>
                  ) : null}
                </div>
                {b.suggestions.length === 0 ? (
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                    {t("noRoomToGive", { place: b.propertyTitle })}
                    <LinkButton href="/properties/rooms" size="sm">
                      {t("addRoom")}
                    </LinkButton>
                  </p>
                ) : (
                  <form action={resolveUnmappedAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="bookingId" value={b.id} />
                    <input type="hidden" name="propertyId" value={b.propertyId} />
                    <div className="w-full max-w-md">
                      <Select
                        name="pick"
                        id={`pick-${b.id}`}
                        label={t("roomAndRate")}
                        defaultValue={`${b.suggestions[0]!.roomTypeId}|${b.suggestions[0]!.ratePlanId}`}
                      >
                        {b.suggestions.map((s) => (
                          <option key={s.ratePlanId} value={`${s.roomTypeId}|${s.ratePlanId}`}>
                            {s.roomTypeTitle} / {s.ratePlanTitle}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <SubmitButton testId="resolve" variant="primary">
                      {t("resolve")}
                    </SubmitButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
