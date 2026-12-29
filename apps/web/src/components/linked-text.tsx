const LINK = /https?:\/\/[^\s<>"]+/g;

export interface TextPart {
  text: string;
  /** Where it leads, for the parts that are a link. */
  href?: string;
}

/** What ends a sentence, or a quotation in it, and not a link. */
const ENDS = ".,;:!?'’»";

/** A link without what ends the sentence around it: "see https://example.com/map." */
const bare = (url: string): string => {
  let to = url.length;
  while (ENDS.includes(url[to - 1]!)) to--;
  const end = url.slice(0, to);
  return end.endsWith(")") && !end.includes("(") ? end.slice(0, -1) : end;
};

/** "https://www.example.com/a/long/path?with=things" reads "example.com/a/long/path…". */
const shown = (url: string): string => {
  const [page = ""] = url.replace(/^https?:\/\/(www\.)?/, "").split(/[?#]/, 1);
  const plain = page.endsWith("/") ? page.slice(0, -1) : page;
  return plain.length > 38 ? `${plain.slice(0, 37)}…` : plain;
};

/** A text cut where its links begin and end. */
export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const found of text.matchAll(LINK)) {
    const href = bare(found[0]);
    if (found.index > from) parts.push({ text: text.slice(from, found.index) });
    parts.push({ text: shown(href), href });
    from = found.index + href.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/**
 * What somebody wrote, with its links to press. They open next to this page and say where they
 * lead; a long one is shortened, and nothing runs out of its bubble.
 */
export function LinkedText({ children }: { children: string }) {
  return textParts(children).map((p, i) =>
    p.href ? (
      <a
        key={i}
        href={p.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        title={p.href}
        dir="ltr"
        className="font-medium wrap-anywhere underline underline-offset-2"
      >
        {p.text}
      </a>
    ) : (
      p.text
    ),
  );
}
