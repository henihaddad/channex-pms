import { MOMENTS } from "./moments.js";
import { fieldsOf, isTemplateField } from "./templates.js";
import type { AutomationRule } from "./types.js";

/** An automatic message as somebody writes it, before it is kept. */
export type MessageDraft = Pick<
  AutomationRule,
  | "name"
  | "trigger"
  | "offsetDays"
  | "atLocalTime"
  | "conditions"
  | "texts"
  | "mainLocale"
  | "quietHours"
>;

export type MessageProblem =
  | { what: "name" | "text" | "days" | "time" | "hours" | "nights" }
  /** A field that does not exist: guests would never get this message (MSG-19). */
  | { what: "field"; field: string; language: string };

/** Texts as they are kept: one kind of line end, no blank languages. */
export const tidyTexts = (texts: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(texts)
      .map(([language, text]) => [language, text.replace(/\r\n?/g, "\n").trim()] as const)
      .filter(([, text]) => text !== ""),
  );

/** What is wrong with it; nothing when it can be kept and switched on. */
export function messageProblems(m: MessageDraft): MessageProblem[] {
  const out: MessageProblem[] = [];
  const spec = MOMENTS[m.trigger];
  if (m.name.trim() === "") out.push({ what: "name" });
  if (!m.texts[m.mainLocale]?.trim()) out.push({ what: "text" });
  if (
    m.offsetDays !== undefined &&
    (spec.days === null || m.offsetDays < spec.days.min || m.offsetDays > spec.days.max)
  )
    out.push({ what: "days" });
  if (m.atLocalTime !== undefined && spec.time === null) out.push({ what: "time" });
  if (
    m.quietHours
      ? m.quietHours.from === m.quietHours.to
      : // the hours are what this one is about
        m.trigger === "message_outside_hours"
  )
    out.push({ what: "hours" });
  const { minNights, maxNights } = m.conditions ?? {};
  if (minNights !== undefined && maxNights !== undefined && minNights > maxNights)
    out.push({ what: "nights" });
  for (const [language, text] of Object.entries(m.texts))
    for (const f of fieldsOf(text))
      if (!isTemplateField(f.name)) out.push({ what: "field", field: f.name, language });
  return out;
}
