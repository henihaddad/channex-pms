"use client";

import { useLocale, useTranslations } from "next-intl";
import type { CalendarLabels } from "@/components/calendar-labels";
import type { Block, Elsewhere, FromLink, GridProperty } from "@/components/calendar-shared";
import { Button, Dialog, LinkButton } from "@/components/ui";
import { nightsBetween, stay as stayRange } from "@/lib/format";
import { placeName } from "@/lib/place";
import { blockWords, guestWords } from "./row-bars";

/** What a linked site says about some nights, opened from their bar. */
export interface OpenLinked {
  /** Nights with a reason are only closed over there; without one, a guest has them. */
  nights: Elsewhere | (Block & { link: FromLink });
  /** The listing, with the room type where it has several. */
  place: string;
  /** The only room of its kind: a guest who is typed in is still one guest. */
  oneRoom: boolean;
}

/** The card for a guest of a linked site, or for nights it keeps closed. */
export function whatLinkSays(
  data: readonly GridProperty[],
  x: Elsewhere | Block,
): OpenLinked | null {
  const property = data.find((p) => p.id === x.propertyId);
  const roomType = property?.roomTypes.find((rt) => rt.id === x.roomTypeId);
  if (!x.link || !property || !roomType) return null;
  return {
    nights: { ...x, link: x.link },
    place: placeName(property.title, roomType.title),
    oneRoom: roomType.countOfRooms === 1,
  };
}

/**
 * A guest of a linked site, or nights it keeps closed (spec 06 §6.7a). The site never says who
 * comes, so the way on is to type them in: then the stay has a name and a price here.
 */
export function LinkedCard({
  L,
  open,
  onClose,
}: {
  L: CalendarLabels;
  open: OpenLinked | null;
  onClose: () => void;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  if (!open) return <Dialog open={false} onClose={onClose} title="" />;
  const { nights: x, place, oneRoom } = open;
  const { link } = x;
  const closed = "reason" in x;
  const typeIn = !closed && oneRoom && link.mayTypeIn;
  const stay = new URLSearchParams({
    propertyId: x.propertyId,
    roomTypeId: x.roomTypeId,
    arrivalDate: x.from,
    departureDate: x.to,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      testId="linked-card"
      title={closed ? blockWords(x, L) : guestWords(x, L)}
      description={[
        place,
        stayRange(x.from, x.to, locale),
        t("nights", { n: nightsBetween(x.from, x.to) }),
      ].join(" · ")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("close")}
          </Button>
          {link.mayOpen ? (
            <LinkButton
              href={`/channels/calendars/${link.id}`}
              variant={typeIn ? "secondary" : "primary"}
            >
              {t("linked.open")}
            </LinkButton>
          ) : null}
          {typeIn ? (
            <LinkButton
              href={`/reservations/new?${stay.toString()}`}
              variant="primary"
              data-testid="type-in"
            >
              {t("linked.typeIn")}
            </LinkButton>
          ) : null}
        </>
      }
    >
      <p className="text-sm text-muted">
        {t(closed ? "linked.closed" : oneRoom ? "linked.guest" : "linked.guestSomewhere", {
          site: link.name,
        })}
      </p>
    </Dialog>
  );
}
