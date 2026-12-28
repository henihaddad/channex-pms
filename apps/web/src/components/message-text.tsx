import { messageParts, shortAddress } from "./message-parts";

/**
 * What the host wrote, with the web addresses in it to press (the payment link, the guide, a
 * map), shown without the long key behind them. Only for words of the host: an address a guest
 * wrote stays text, so that nobody on the team opens a stranger's page by accident.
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
            title={p.href}
            className="font-semibold underline underline-offset-2"
          >
            <bdi dir="ltr">{shortAddress(p.href)}</bdi>
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}
