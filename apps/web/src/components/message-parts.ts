import { trimEndOf } from "@pms/core";

export interface MessagePart {
  text: string;
  /** Set for a web address; http and https only. */
  href?: string;
}

const ADDRESS = /https?:\/\/[^\s<>"«»“”]+/g;
/** A sentence may end right behind an address; its full stop does not belong to it. */
const TRAILING = ".,;:!?…'’)]}،؛؟";

/** A message cut into its words and its web addresses; put together again they are the message. */
export function messageParts(text: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let at = 0;
  for (const m of text.matchAll(ADDRESS)) {
    const address = withoutTrailing(m[0]);
    if (!URL.canParse(address)) continue;
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: address, href: address });
    at = m.index + address.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Room for a site and a page on a phone; what is behind it is for the machine that opens it. */
const SHOWN = 38;

/**
 * An address as somebody would say it: "stay.example/guest" for one with a key of 43 letters behind
 * it. Where it leads never changes; the whole of it is one press, or one look at the link, away.
 */
export function shortAddress(href: string): string {
  const { host, pathname } = new URL(href);
  const site = `${host.replace(/^www\./, "")}${pathname === "/" ? "" : pathname}`;
  return site.length > SHOWN ? `${site.slice(0, SHOWN - 1)}…` : site;
}

/** `(see https://a.example/map)` ends before the bracket; `https://a.example/Lisbon_(city)` does not. */
function withoutTrailing(raw: string): string {
  let address = raw;
  for (;;) {
    const words = trimEndOf(address, TRAILING);
    const opened = (address.match(/\(/g) ?? []).length;
    const closed = (address.match(/\)/g) ?? []).length;
    const cut = address[words.length] === ")" && opened >= closed ? `${words})` : words;
    if (cut === address) return address;
    address = cut;
  }
}
