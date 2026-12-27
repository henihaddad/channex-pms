/** The interface languages that read from right to left. */
const RTL_LOCALES: ReadonlySet<string> = new Set(["ar"]);

export const isRtl = (locale: string): boolean => RTL_LOCALES.has(locale);
