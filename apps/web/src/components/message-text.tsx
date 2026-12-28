import { messageParts } from "./message-parts";

/**
 * What the host wrote, with the web addresses in it to press (the payment link, the guide, a
 * map). Only for words of the host: an address a guest wrote stays text, so that nobody on the
 * team opens a stranger's page by accident.
 */
export function MessageText({ text }: { text: string }) {
  return (
    <>
      {messageParts(text).map((p, i) =>
        p.href ? (
          <a
            key={i}
            href={p.href}
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline underline-offset-2"
          >
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
