import NextLink from "next/link";
import type { ComponentProps } from "react";

/**
 * The app's Link: no prefetching unless a caller asks for it. Every console page renders per
 * request (tenant data behind RLS), and under vinext (ADR-0013) a prefetch of such a page is a
 * full server render whose result is not kept for the navigation: on 2026-12-18 one dashboard view
 * fired 21 of them (about 500 queries) and each click 6 to 12 more, slowing the page actually
 * asked for. The click itself fetches the page once.
 */
export default function Link({ prefetch = false, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...props} />;
}
