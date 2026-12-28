import { addressLine, type Crypto, type Letterhead } from "@pms/core";
import {
  DrizzleLetterheadRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";

/** Who a booking's mails go to, in which language, and whose name they carry. */
export interface GuestContact {
  name: string;
  fullName: string;
  email: string | null;
  locale: string;
  /** The organization, as guests know it. */
  brand: string;
  propertyId: string;
  propertyTitle: string;
  /** In one line, in the guest's language. */
  address: string;
  photoUrl: string | null;
  reference: string;
  letterhead: Letterhead;
}

export async function guestContact(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<GuestContact | null> {
  const [r] = await rawRows<{
    propertyId: string;
    code: string | null;
    guestId: string | null;
    language: string | null;
  }>(
    tx,
    sql`select b.property_id as "propertyId", coalesce(b.ota_reservation_code, b.channex_booking_id) as code,
          b.guest_id as "guestId", g.language
        from booking b left join guest g on g.id = b.guest_id where b.id = ${bookingId}`,
  );
  const head = r && (await new DrizzleLetterheadRepository(tx, orgId).forProperty(r.propertyId));
  if (!r || !head) return null;
  const pii = r.guestId
    ? await new DrizzleReservationRepository(tx, orgId, deps.crypto).guestPii(r.guestId)
    : null;
  const { address, ...letterhead } = head;
  const locale = r.language ?? "en";
  return {
    name: pii?.name ?? "",
    fullName: `${pii?.name ?? ""} ${pii?.surname ?? ""}`.trim(),
    email: pii?.email ?? null,
    locale,
    brand: head.brand,
    propertyId: r.propertyId,
    propertyTitle: head.property,
    address: addressLine(address, locale),
    photoUrl: head.photo,
    reference: r.code ?? bookingId,
    letterhead,
  };
}
