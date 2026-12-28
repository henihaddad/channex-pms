import { hexColour } from "./colour.js";
import { webAddress } from "./html.js";

/** How guests reach the host (spec 10 §10.6): set once for the organization, on every letter. */
export interface HostContact {
  /** Where an answer to a letter goes. Without it a letter says that nobody reads answers. */
  email: string | null;
  phone: string | null;
  /** Who signs the letters; the organization's name when empty. */
  signature: string | null;
}

export const NO_CONTACT: HostContact = { email: null, phone: null, signature: null };

const text = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
  return s === "" ? null : s;
};

/** An address one person can be written to at: one "@", a dot after it, nothing a header could trip over. */
export const isMailAddress = (s: string): boolean =>
  s.length <= 254 &&
  /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+\.[^\s<>@,;:"()[\]\\.]{2,}$/.test(s);

/** Digits with the marks people write between them, enough of them to call. */
export const isPhone = (s: string): boolean =>
  /^[+\d][\d\s().\-/]*$/.test(s) && s.replace(/\D/g, "").length >= 5;

/** The contact as stored (`organization.settings.guest_contact`), whatever is in there. */
export function parseHostContact(raw: unknown): HostContact {
  const o = (raw ?? {}) as Record<string, unknown>;
  const email = text(o.email, 254);
  const phone = text(o.phone, 40);
  return {
    email: email && isMailAddress(email) ? email : null,
    phone: phone && isPhone(phone) ? phone : null,
    signature: text(o.signature, 80),
  };
}

/** Whose letter it is and what it looks like: the organization and the place it is about. */
export interface Letterhead {
  brand: string;
  property: string;
  photo: string | null;
  /** The colour of the place's booking site. */
  colour: string | null;
  contact: HostContact;
}

/** The part of a letter's parameters that every letter to a guest has. */
export function letterheadParams(h: Letterhead): Record<string, string> {
  const photo = webAddress(h.photo ?? undefined);
  const colour = hexColour(h.colour);
  return {
    brand: h.brand,
    property: h.property,
    ...(photo ? { photo } : {}),
    ...(colour ? { colour } : {}),
    ...(h.contact.email ? { replyTo: h.contact.email } : {}),
    ...(h.contact.phone ? { phone: h.contact.phone } : {}),
    ...(h.contact.signature ? { signature: h.contact.signature } : {}),
  };
}
