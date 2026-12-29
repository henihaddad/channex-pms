/** The separator between a plan's title and its room type's on the provider. */
const BETWEEN = " · ";

/**
 * Channex requires rate plan titles to be unique per property (docs: Rate Plans Collection;
 * "Duplication in Rate Plan title is not allowed!" on staging), while here the same plan title
 * ("Standard") recurs on every room type. A property with several room types therefore names
 * its plans "Standard · Double Room" on the provider; a single room type keeps the plain title.
 */
export function remoteRatePlanTitle(
  title: string,
  roomTypeTitle: string,
  roomTypes: number,
): string {
  return roomTypes > 1 ? `${title}${BETWEEN}${roomTypeTitle}` : title;
}

/** The plain title back from a provider-side one, for adoption (Q7). */
export function localRatePlanTitle(remoteTitle: string, roomTypeTitle: string): string {
  const suffix = `${BETWEEN}${roomTypeTitle}`;
  return roomTypeTitle && remoteTitle.endsWith(suffix)
    ? remoteTitle.slice(0, -suffix.length)
    : remoteTitle;
}
