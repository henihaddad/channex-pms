/** Days, clock times and codes in their own order, character by character. For names use a collator. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
