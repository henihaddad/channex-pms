import { localToInstant } from "../shared/zone-time.js";
import type { CredentialWindow } from "./types.js";

/** The validity window: from check-in minus a grace period to check-out plus one (spec 03 §3.5 AccessCredential). */
export function credentialWindow(input: {
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  checkInTime?: string;
  checkOutTime?: string;
  graceMinutes?: number;
}): CredentialWindow {
  const from =
    localToInstant(input.arrivalDate, input.checkInTime ?? "15:00", input.timezone) -
    (input.graceMinutes ?? 60) * 60_000;
  const to =
    localToInstant(input.departureDate, input.checkOutTime ?? "10:00", input.timezone) +
    (input.graceMinutes ?? 60) * 60_000;
  return { validFrom: new Date(from).toISOString(), validTo: new Date(to).toISOString() };
}

/**
 * Never logged, never shown whole by default (spec 08 §8.2): enough of the end to tell two codes
 * apart, and never more than a quarter of it, for half of four digits is as good as all of them.
 */
export function maskCredential(value: string): string {
  const seen = Math.min(2, Math.floor(value.length / 4));
  return "•".repeat(Math.max(2, value.length - seen)) + value.slice(value.length - seen);
}
