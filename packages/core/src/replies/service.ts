import type { GuideSection } from "../guides/types.js";
import type { ReplyPhrases } from "./types.js";

const field = (key: string, phrases: ReplyPhrases): string =>
  phrases.fieldLabels?.[key] ?? key.replace(/^[a-z_]+?_/, "").replace(/_/g, " ");

/** One section as the guest would read it: its fields as labelled lines, then its prose. */
export function sectionText(section: GuideSection, phrases: ReplyPhrases): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(section.fields ?? {})) {
    if (value.trim()) lines.push(`${field(`${section.kind}_${name}`, phrases)}: ${value.trim()}`);
  }
  if (section.body.trim()) lines.push(section.body.trim());
  return lines.join("\n");
}
