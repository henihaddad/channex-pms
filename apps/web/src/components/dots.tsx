import { Fragment } from "react";

/**
 * "Alfama Terrace · 27 Dec–29 Dec · via Airbnb". Each part keeps its own direction: without
 * that, a Latin name followed by a number turns an Arabic line inside out.
 */
export function Dots({ parts }: { parts: readonly (string | null | undefined | false)[] }) {
  return parts
    .filter((p): p is string => typeof p === "string" && p !== "")
    .map((p, i) => (
      <Fragment key={i}>
        {i > 0 ? " · " : ""}
        <bdi>{p}</bdi>
      </Fragment>
    ));
}
