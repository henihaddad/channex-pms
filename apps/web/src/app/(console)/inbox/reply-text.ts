import { composeAnswers, type HouseAnswers, type HouseAsk } from "@pms/core";
import type { ThreadAnswers } from "@pms/jobs";

/** Which answer is chosen for each thing the guest asked, by position; null is none. */
export type Choices = ReadonlyArray<string | null>;

export const recommended = (a: ThreadAnswers): Choices =>
  a.cards.map((c) => c.options.find((o) => o.recommended)?.key ?? null);

const chosen = (a: ThreadAnswers, choices: Choices) =>
  a.cards.flatMap((c, i) => c.options.filter((o) => o.key === choices[i]));

/** The reply made of the chosen answers, in the guest's language. */
export const composed = (a: ThreadAnswers, choices: Choices): string =>
  composeAnswers(
    chosen(a, choices).map((o) => o.text),
    a,
    { problem: a.cards.some((c, i) => c.ask.kind === "problem" && choices[i] !== null) },
  );

/** The same reply in the reader's own language; null when they read the guest's, or it is all quoted. */
export const meant = (a: ThreadAnswers, choices: Choices): string | null => {
  const said = chosen(a, choices);
  return said.some((o) => o.meaning !== undefined)
    ? said.map((o) => o.meaning ?? o.text).join("\n")
    : null;
};

/**
 * One answer changed in a text somebody has already edited: its paragraph is replaced where it
 * stands, and only that. A paragraph the person rewrote is theirs, so the new one is added beside
 * it, before the closing line when there is one.
 */
export function swapParagraph(text: string, was: string, next: string, closing: string): string {
  const tidy = (s: string): string => s.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
  if (was !== "" && text.includes(was)) return tidy(text.replace(was, () => next));
  if (next === "" || text.includes(next)) return text;
  const end = text.trimEnd();
  if (closing !== "" && end.endsWith(closing))
    return tidy(`${end.slice(0, end.length - closing.length)}${next}\n\n${closing}`);
  return end === "" ? next : `${end}\n\n${next}`;
}

/**
 * A passage put into the text, and where one goes on writing after it: at the cursor, or while
 * nobody has put the cursor anywhere (`at` null) as a paragraph before the closing line. At the
 * cursor it stands apart from what is there: by a space inside a paragraph, by a line otherwise.
 */
export function inserted(
  text: string,
  passage: string,
  closing: string,
  at: { from: number; to: number } | null,
): { text: string; end: number } {
  if (!at) {
    const next = swapParagraph(text, "", passage, closing);
    const found = next.lastIndexOf(passage);
    return { text: next, end: found < 0 ? next.length : found + passage.length };
  }
  const before = text.slice(0, at.from);
  const after = text.slice(at.to);
  const starts = before === "" || before.endsWith("\n");
  const ends = after === "" || after.startsWith("\n");
  const apart = passage.includes("\n") || starts || (ends && /[.!?؟…]["'”’»)]?$/.test(before));
  const gap = apart ? "\n\n" : " ";
  const head = before === "" || /[\s([«“"'’]$/.test(before) ? before : before + gap;
  const tail = after === "" || /^[\s.,;:!?؟،…)\]»”"'’]/.test(after) ? after : gap + after;
  return { text: head + passage + tail, end: head.length + passage.length };
}

/** What the chosen answers promise, to be written down once the reply has left. */
export interface Promises {
  checkIn?: string;
  checkOut?: string;
  house: Array<{ ask: HouseAsk; answer: "yes" | "no" }>;
}
export function promises(a: ThreadAnswers, choices: Choices, known: HouseAnswers): Promises {
  const out: Promises = { house: [] };
  for (const o of chosen(a, choices)) {
    if (o.agree?.checkIn && o.agree.checkIn !== a.stay?.checkIn) out.checkIn = o.agree.checkIn;
    if (o.agree?.checkOut && o.agree.checkOut !== a.stay?.checkOut) out.checkOut = o.agree.checkOut;
    if (o.remember && known[o.remember.ask] !== o.remember.answer) out.house.push(o.remember);
  }
  return out;
}

/** Changes whenever the guest's questions or the facts behind the answers do. */
export const deskKey = (a: ThreadAnswers): string =>
  JSON.stringify(
    a.cards.map((c) => [c.ask.kind, c.ask.time, c.fact, c.options.map((o) => o.text)]),
  );
