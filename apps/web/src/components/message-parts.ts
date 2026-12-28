export interface MessagePart {
  text: string;
  /** Set for a web address; http and https only. */
  href?: string;
}

const ADDRESS = /https?:\/\/[^\s<>"«»“”]+/g;
/** A sentence may end right behind an address; its full stop does not belong to it. */
const TRAILING = /[.,;:!?…'’)\]}،؛؟]+$/;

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

/** `(see https://a.example/map)` ends before the bracket; `https://a.example/Lisbon_(city)` does not. */
function withoutTrailing(raw: string): string {
  let address = raw;
  for (;;) {
    const cut = address.replace(TRAILING, (tail) => {
      const opened = (address.match(/\(/g) ?? []).length;
      const closed = (address.match(/\)/g) ?? []).length;
      return tail.startsWith(")") && opened >= closed ? ")" : "";
    });
    if (cut === address) return address;
    address = cut;
  }
}
