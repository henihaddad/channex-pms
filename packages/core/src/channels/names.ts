import { channelKey } from "../pricing/defaults.js";

const TITLES = {
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  vrbo: "Vrbo",
  expedia: "Expedia",
} as const;

/**
 * A channel's name as people write it, from whichever spelling a booking, a connection or an
 * adapter carries. Null for a direct booking, which each language names itself; a channel nobody
 * listed keeps the name it came with.
 */
export function channelTitle(raw: string | null | undefined): string | null {
  const key = channelKey(raw);
  if (key === "direct") return null;
  return key === "other" ? (raw ?? null) : TITLES[key];
}
