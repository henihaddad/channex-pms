import { channelKey } from "../pricing/defaults.js";

const TITLES = {
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  vrbo: "Vrbo",
  expedia: "Expedia",
} as const;

/** "hopper_homes" as a name: "Hopper Homes". What somebody wrote with a capital stays as it is. */
const readable = (raw: string): string =>
  /^[a-z0-9_]+$/.test(raw)
    ? raw
        .split("_")
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    : raw;

/**
 * A channel's name as people write it, from whichever spelling a booking, a connection or an
 * adapter carries. Null for a direct booking, which each language names itself; a channel nobody
 * listed keeps the name it came with, and its code is written as a name.
 */
export function channelTitle(raw: string | null | undefined): string | null {
  const key = channelKey(raw);
  if (key === "direct") return null;
  return key === "other" ? readable(raw ?? "") : TITLES[key];
}
