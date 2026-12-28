import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";

/** What the root layout sends to every page; the console's frame passes it on. */
export const EVERY_PAGE = ["apiKeys", "oauth", "payments", "system"] as const;
/** A nested provider replaces the outer one: what every client tree needs is always kept. */
const SHARED = ["system"] as const;

type Tree = Record<string, unknown>;

/** `replies.hours` of the catalogue, still under its own path, laid into `into`. */
function take(all: Tree, path: string, into: Tree) {
  const keys = path.split(".");
  let from: unknown = all;
  for (const k of keys) from = (from as Tree | undefined)?.[k];
  if (from === undefined) return;
  let at = into;
  for (const k of keys.slice(0, -1)) at = (at[k] ??= {}) as Tree;
  at[keys[keys.length - 1]!] = from;
}

/**
 * Send more of the catalogue to the client components of one page, and only of that page: the
 * root layout sends four small namespaces on purpose (the whole catalogue is about 45 KB). A
 * dotted name (`replies.hours`) sends only that part of a namespace.
 */
export async function ClientMessages({
  namespaces,
  children,
}: {
  namespaces: readonly string[];
  children: ReactNode;
}) {
  const [locale, all] = await Promise.all([getLocale(), getMessages()]);
  const messages: Tree = {};
  for (const path of [...SHARED, ...namespaces]) take(all, path, messages);
  return (
    <NextIntlClientProvider locale={locale} messages={messages as typeof all}>
      {children}
    </NextIntlClientProvider>
  );
}
