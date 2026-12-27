import type { Crypto } from "@pms/core";
import { DrizzleReservationRepository, rawRows, sql, type Tx } from "@pms/db";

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
  address: string;
  photoUrl: string | null;
  reference: string;
}

export async function guestContact(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<GuestContact | null> {
  const [r] = await rawRows<{
    propertyId: string;
    title: string;
    brand: string;
    address: Record<string, string> | null;
    photo: string | null;
    code: string | null;
    guestId: string | null;
    language: string | null;
  }>(
    tx,
    sql`select p.id as "propertyId", p.title, o.name as brand, p.address, coalesce(b.ota_reservation_code, b.channex_booking_id) as code,
          b.guest_id as "guestId", g.language,
          coalesce((select ph.storage_key from photo ph where ph.property_id = p.id order by ph.position limit 1), p.settings #>> '{content,photos,0}') as photo
        from booking b join property p on p.id = b.property_id join organization o on o.id = b.org_id
        left join guest g on g.id = b.guest_id where b.id = ${bookingId}`,
  );
  if (!r) return null;
  const pii = r.guestId
    ? await new DrizzleReservationRepository(tx, orgId, deps.crypto).guestPii(r.guestId)
    : null;
  return {
    name: pii?.name ?? "",
    fullName: `${pii?.name ?? ""} ${pii?.surname ?? ""}`.trim(),
    email: pii?.email ?? null,
    locale: r.language ?? "en",
    brand: r.brand,
    propertyId: r.propertyId,
    propertyTitle: r.title,
    address: Object.values(r.address ?? {})
      .filter(Boolean)
      .join(", "),
    photoUrl: r.photo,
    reference: r.code ?? bookingId,
  };
}
