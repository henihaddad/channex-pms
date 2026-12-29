/** Digits as an Arabic or a Persian keyboard types them, as the figures a number is read from. */
export const latinDigits = (text: string): string =>
  // both rows of digits start at a multiple of sixteen (U+0660, U+06F0)
  text.replace(/[٠-٩۰-۹]/g, (d) => String(d.codePointAt(0)! % 16));
