/** "Alfama Loft", or "Casa do Fado · Room 3" where a place has several rooms. */
export const placeName = (property: string, unit: string | null | undefined): string =>
  unit && unit !== property ? `${property} · ${unit}` : property;
