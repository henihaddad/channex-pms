import { Fragment, type ReactNode } from "react";

/**
 * "Alfama Loft · 27 Dec · Airbnb": facts in a row, each keeping its own direction, so in Arabic a
 * Latin name does not pull its neighbours out of order. Empty parts are left out.
 */
export function Dotted({ parts }: { parts: ReadonlyArray<ReactNode> }) {
  return parts
    .filter((p) => p !== null && p !== undefined && p !== false && p !== "")
    .map((p, i) => (
      <Fragment key={i}>
        {i > 0 ? " · " : null}
        <bdi>{p}</bdi>
      </Fragment>
    ));
}
