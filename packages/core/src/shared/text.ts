/**
 * Small things that are done with text in more than one module. Each of them looks at a character
 * once: how long an answer takes must not depend on what somebody pasted.
 */

/** Without the characters of `chars` at its end. */
export function trimEndOf(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** Without the characters of `chars` at its start. */
export function trimStartOf(text: string, chars: string): string {
  let start = 0;
  while (start < text.length && chars.includes(text[start]!)) start++;
  return text.slice(start);
}

/** The address of a site as the front of a longer one: without a slash at its end. */
export const baseUrl = (url: string): string => trimEndOf(url, "/");

/** Whether it has the form of a mail address. Whether it exists, only a mail finds out. */
export const isMailAddress = (text: string): boolean =>
  /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(text);

/** The order of dates, ids and keys: by character, the same on every machine and in every language. */
export const byCharacter = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};
