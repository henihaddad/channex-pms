/**
 * A text without some characters at its end, and without them at both ends. Loops instead of
 * `/\/+$/`: that pattern starts over at every one of a long run of slashes, which somebody can send.
 */
export function withoutEnding(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

export function withoutEdges(text: string, chars: string): string {
  const rest = withoutEnding(text, chars);
  let start = 0;
  while (start < rest.length && chars.includes(rest.charAt(start))) start += 1;
  return rest.slice(start);
}

/** What stands between the first `open` and the next `close`, or null when either is missing. */
export function between(text: string, open: string, close: string): string | null {
  const at = text.indexOf(open);
  if (at < 0) return null;
  const end = text.indexOf(close, at + open.length);
  return end < 0 ? null : text.slice(at + open.length, end);
}
