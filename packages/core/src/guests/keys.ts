import type { Crypto } from "../identity/ports.js";
import { mailbox, nameKey, phoneEnd, type Booker } from "./who.js";

/** The rules the keys are made by. Rows written under an older number are done again at night. */
export const GUEST_KEYS_VERSION = 1;

/**
 * What a guest is found by: address, number and full name as fingerprints, since the text itself is
 * sealed and no two seals are alike. The same guest has other keys in another organization.
 */
export interface GuestKeys {
  email: string | null;
  phone: string | null;
  name: string | null;
}

export function guestKeys(
  crypto: Pick<Crypto, "fingerprint">,
  orgId: string,
  booker: Booker,
): GuestKeys {
  const key = (of: string, text: string | null): string | null =>
    text === null ? null : crypto.fingerprint(`${orgId}:guest.${of}:${text}`);
  return {
    email: key("email", mailbox(booker.email)),
    phone: key("phone", phoneEnd(booker.phone)),
    name: key("name", nameKey(booker.name, booker.surname)),
  };
}
