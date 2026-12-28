/** The part of a translator these words need: `owners`. */
type Say = ((key: string, values?: Record<string, string>) => string) & {
  has: (key: string) => boolean;
};

/**
 * Why a transfer to an owner failed, in the reader's language. A provider's own sentence stays as
 * it wrote it; a code nobody has words for is named, so it can be looked up.
 */
export function payoutReason(reason: string, t: Say): string {
  const key = `payoutReasons.${reason}`;
  if (/^[a-z_]+$/.test(reason) && reason !== "other" && t.has(key)) return t(key);
  return /\s/.test(reason) ? reason : t("payoutReasons.other", { code: reason });
}
