/**
 * Photos of a clean (spec 08 OPS-8): that a step of the list was done, how the home was left, what
 * is broken there. The phone makes them small before it sends them.
 */
export const CLEAN_PHOTOS = {
  /** One the phone made small has a fifth of that. */
  bytes: 1_500_000,
  /** Every room, every step twice, and a broken thing from three sides. */
  perClean: 40,
  /** As long as a guest may still complain and a channel may still ask (spec 13 §13.4). */
  days: 90,
} as const;

/** Whatever its sender calls it: a photo in this format begins like this. */
export const isJpeg = (file: Uint8Array): boolean =>
  file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff;

/** Before this no phone took a photo for us: its clock is wrong. */
const LONG_AGO = Date.parse("2020-01-01T00:00:00Z");

/**
 * When a photo was taken, as the phone says. One from last week stays from last week, which is worth
 * knowing; what cannot be true, a time to come or a clock that was never set, is now.
 */
export function photoTaken(said: string, nowMs: number): string {
  const ms = Date.parse(said);
  return new Date(ms >= LONG_AGO && ms <= nowMs ? ms : nowMs).toISOString();
}
