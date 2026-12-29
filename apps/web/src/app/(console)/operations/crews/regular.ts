import type { CrewsPage } from "@/server/crews";

export interface Regularly {
  /** Named for all places, so also for those that are added later. */
  all: boolean;
  places: Array<{ id: string; title: string }>;
}

/** Where one person cleans regularly (CLN-2): what a place says itself counts before what all say. */
export const cleansRegularly = (
  { all, places }: CrewsPage["habits"],
  userId: string | undefined,
): Regularly => {
  const theirs = places.filter(
    (p) => userId !== undefined && (p.own.who === undefined ? all.who : p.own.who) === userId,
  );
  return {
    all: theirs.length > 0 && theirs.length === places.length && all.who === userId,
    places: theirs.map((p) => ({ id: p.propertyId, title: p.title })),
  };
};
