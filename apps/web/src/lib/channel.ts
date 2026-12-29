import { channelKey, channelTitle } from "@pms/core";

/** A booking's channel as the design shows it: a name and its brand colour as a dot ("● Airbnb"). */
export interface ChannelLook {
  label: string;
  color: string;
  direct: boolean;
}

const COLOR = {
  airbnb: "#ff385c",
  booking_com: "#003580",
  expedia: "#fbc02d",
  vrbo: "#3b5ba9",
  direct: "#0f766e",
  other: "#94a3b8",
} as const;

/** Whatever spelling the booking carries; bookings of our own (staff, phone, walk-in) are direct. */
export function channelLook(otaName: string | null | undefined): ChannelLook {
  const key = channelKey(otaName);
  return {
    label: channelTitle(otaName) ?? "Direct",
    color: COLOR[key],
    direct: key === "direct",
  };
}
