/** A listing goes by its own name, one of several room types in a property by both. */
export const placeName = (p: { propertyTitle: string; roomTypeTitle: string }): string =>
  p.roomTypeTitle === "" || p.roomTypeTitle === p.propertyTitle
    ? p.propertyTitle
    : `${p.propertyTitle} · ${p.roomTypeTitle}`;
