/** How long a password counts for sensitive actions (spec 02 §2.6). */
const WINDOW_SECONDS = 5 * 60;

/** Seconds a password typed at `stepUpAt` still counts; 0 when it is time to ask again. */
export function passwordCountsFor(stepUpAt: string | null | undefined, nowMs: number): number {
  if (!stepUpAt) return 0;
  const left = WINDOW_SECONDS - (nowMs - Date.parse(stepUpAt)) / 1000;
  return left > 0 && left <= WINDOW_SECONDS ? Math.ceil(left) : 0;
}
