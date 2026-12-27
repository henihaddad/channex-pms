import { channelKey, OTA_CHANNELS, type MarkupProblem, type OtaChannel } from "@pms/core";
import { DrizzlePricingDefaultsRepository, type Tx } from "@pms/db";

/** Airbnb authorised through Channex (CH-5): the provider channel belongs to the host's account. */
export function isAirbnbViaChannex(conn: {
  adapterCode: string;
  settings: Record<string, unknown>;
}): boolean {
  return conn.adapterCode === "AirBNB" && conn.settings.managedIn === "channex";
}

/**
 * Whether prices go to this connection now. A paused Airbnb listing has no mapping to carry
 * them, and a connection that is not set up or in trouble gets them when it sells again.
 */
export const takesPrices = (c: {
  channexChannelId: string | null;
  state: string;
  adapterCode: string;
  settings: Record<string, unknown>;
}): boolean =>
  c.channexChannelId !== null &&
  (c.state === "active" || (c.state === "paused" && !isAirbnbViaChannex(c)));

/** What the host asked to add on this connection's channel, in basis points (spec 06 §6.6a). */
export async function wantedMarkup(
  tx: Tx,
  conn: { propertyId: string; adapterCode: string },
): Promise<number> {
  const channel = channelKey(conn.adapterCode);
  if (!(OTA_CHANNELS as readonly string[]).includes(channel)) return 0;
  const pricing = await new DrizzlePricingDefaultsRepository(tx).get(conn.propertyId);
  return pricing.markupBps[channel as OtaChannel] ?? 0;
}

/** The connection's own note of what the provider was given, for a mapping created with its markup. */
export const markupSent = (
  bps: number,
  at: string,
): { sentMarkupBps: number; markupSentAt: string; markupProblem: MarkupProblem | null } => ({
  sentMarkupBps: bps,
  markupSentAt: at,
  markupProblem: null,
});
