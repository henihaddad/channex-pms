/** Messages other pages send people here to finish: `?write=` names one, and the box opens with it. */
const WRITTEN = ["stay-on", "moved"] as const;
export type Written = (typeof WRITTEN)[number];

export const isWritten = (x: string | undefined): x is Written =>
  (WRITTEN as readonly (string | undefined)[]).includes(x);
