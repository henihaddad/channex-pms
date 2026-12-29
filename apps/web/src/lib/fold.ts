/** A text as somebody in a hurry types it: without accents, capitals or spaces around it. */
export const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
