"use client";

import NextLink from "next/link";
import type { ComponentProps } from "react";
import { useClosed } from "./doors";

/**
 * The app's Link: no prefetching unless a caller asks for it. Every console page renders per
 * request (tenant data behind RLS), and under vinext (ADR-0013) a prefetch of such a page is a
 * full server render whose result is not kept for the navigation: on 2026-12-18 one dashboard view
 * fired 21 of them (about 500 queries) and each click 6 to 12 more, slowing the page actually
 * asked for. The click itself fetches the page once.
 *
 * A page that does not open for whoever reads this one is not a link (spec 02 §2.4a): what stands
 * there keeps its words, a guest's name say, and `closed="gone"` leaves out what only led there.
 */
export default function Link({
  prefetch = false,
  closed = "words",
  ...props
}: ComponentProps<typeof NextLink> & { closed?: "words" | "gone" }) {
  if (!useClosed(props.href)) return <NextLink prefetch={prefetch} {...props} />;
  if (closed === "gone") return null;
  const { id, title, dir, lang, children, className } = props;
  return (
    <span id={id} title={title} dir={dir} lang={lang} className={plain(className)}>
      {children}
    </span>
  );
}

/** The same place on the page without the look of a link. */
const plain = (className: string | undefined): string | undefined =>
  className
    ?.split(/\s+/)
    .filter((c) => !/^(hover:|group-hover:|underline|text-accent)/.test(c))
    .join(" ");
