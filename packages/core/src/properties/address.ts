/** A property's address as the forms store it (spec 03 §3.2a); every part may be missing. */
export type PropertyAddress = Partial<
  Record<"street" | "postcode" | "city" | "state" | "country", string>
>;

/**
 * The address on one line, for somebody who has to find the door: "Rua do Duque 21, 1200-159
 * Lisbon". Null without a street: a town alone leads nobody there.
 */
export function addressLine(a: PropertyAddress | null | undefined): string | null {
  const part = (x: string | undefined) => x?.trim() ?? "";
  const street = part(a?.street);
  if (street === "") return null;
  const town = [part(a?.postcode), part(a?.city)].filter(Boolean).join(" ");
  return town === "" ? street : `${street}, ${town}`;
}
