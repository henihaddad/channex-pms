import { composeAnswers, type HouseAnswers, type HouseAsk } from "@pms/core";
import type { ThreadAnswers } from "@pms/jobs";
import { comesAt } from "@/lib/format";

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
  /** When the guest says they come (spec 05 BK-12). */
  expect?: string;
  house: Array<{ ask: HouseAsk; answer: "yes" | "no" }>;
}
export function promises(a: ThreadAnswers, choices: Choices, known: HouseAnswers): Promises {
  const out: Promises = { house: [] };
  for (const o of chosen(a, choices)) {
    if (o.agree?.checkIn && o.agree.checkIn !== a.stay?.checkIn) out.checkIn = o.agree.checkIn;
    if (o.agree?.checkOut && o.agree.checkOut !== a.stay?.checkOut) out.checkOut = o.agree.checkOut;
    if (o.expect) out.expect = o.expect;
    if (o.remember && known[o.remember.ask] !== o.remember.answer) out.house.push(o.remember);
  }
  return out;
}

type Say = (key: string, values?: Record<string, string>) => string;

/** What sending also writes down, in a line beside the reply; empty when it writes nothing. */
export const willWrite = (x: Promises, place: string, t: Say): string =>
  [
    ...(x.checkIn ? [t("willAgreeIn", { time: x.checkIn })] : []),
    ...(x.checkOut ? [t("willAgreeOut", { time: x.checkOut })] : []),
    ...(x.expect && !x.checkIn ? [t("willExpect", comesAt(x.expect))] : []),
    ...x.house.map((h) => t("willRemember", { ask: t(`asks.${h.ask}`), answer: h.answer, place })),
  ].join(" ");

/** The same once it is written. */
export const wasWritten = (x: Promises, t: Say): string =>
  [
    ...(x.checkIn ? [t("agreedIn", { time: x.checkIn })] : []),
    ...(x.checkOut ? [t("agreedOut", { time: x.checkOut })] : []),
    ...(x.expect && !x.checkIn ? [t("expects", comesAt(x.expect))] : []),
    ...(x.house.length > 0 ? [t("remembered")] : []),
  ].join(" ");

/** Changes whenever the guest's questions or the facts behind the answers do. */
export const deskKey = (a: ThreadAnswers): string =>
  JSON.stringify(
    a.cards.map((c) => [c.ask.kind, c.ask.time, c.fact, c.options.map((o) => o.text)]),
  );
