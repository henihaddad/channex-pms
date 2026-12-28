import { amenityKey, type AmenityKey } from "@pms/core";

type Words = (key: AmenityKey) => string;

/** An amenity in the reader's language; something only this host has stays as they wrote it. */
export function amenityName(raw: string, t: Words): string {
  const key = amenityKey(raw);
  if (key) return t(key);
  const said = raw.trim();
  return said.charAt(0).toLocaleUpperCase() + said.slice(1);
}
