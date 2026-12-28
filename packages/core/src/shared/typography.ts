/**
 * French sets a space before ":", ";", "?" and "!" and inside "« »", and never breaks the line
 * there. The sentences are written with plain spaces, which nobody can mistype; this makes them
 * hold, so that no line on a phone starts with a colon.
 */
export const frenchSpacing = (text: string): string =>
  text.replace(/ (?=[:;?!»](?!:))/g, "\u00a0").replace(/« /g, "«\u00a0");
