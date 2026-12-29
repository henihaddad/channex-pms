import { plainWords } from "./html.js";
import type { Letter } from "./types.js";

/** The same letter for a mailbox that shows no HTML, and for people who prefer it that way. */
export function letterText(l: Letter): string {
  const parts: string[] = [
    l.about ? `${l.sender} · ${l.about}` : l.sender,
    l.title,
    ...(l.hello ? [l.hello] : []),
    ...l.lead,
    ...(l.quote ? [l.quote.replace(/\r\n?/g, "\n")] : []),
    ...(l.days ? [l.days.map((d) => `${d.label}: ${d.day}, ${d.time}`).join("\n")] : []),
    ...(l.facts?.length ? [l.facts.map((f) => `${f.label}: ${f.value}`).join("\n")] : []),
    ...(l.items ?? []).map((i) => [i.title, ...(i.text ? [i.text] : []), i.url].join("\n")),
    ...(l.howTo ? [`${l.howTo.title}:\n${l.howTo.words.replace(/\r\n?/g, "\n")}`] : []),
    ...(l.button ? [`${l.button.label}:\n${l.button.url}`] : []),
    ...(l.after ?? []),
    ...(l.regards
      ? [
          [l.regards.words, l.regards.name, ...(l.regards.phone ? [l.regards.phone] : [])].join(
            "\n",
          ),
        ]
      : []),
    ...(l.footer.length > 0
      ? [`--\n${l.footer.map((n) => (n.link ? `${n.text}\n${n.link.url}` : n.text)).join("\n")}`]
      : []),
  ];
  return plainWords(`${parts.join("\n\n")}\n`);
}
