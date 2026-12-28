/** A rate plan as a file with prices may name it. */
export interface NamedPlan {
  id: string;
  title: string;
  /** The room type it sells: a guesthouse has a "Standard" for every room. */
  room?: string;
}

/** How a name reads whatever stands between its words: "Double room / Standard" is "Double Room-Standard". */
const plain = (name: string): string =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const goesBy = ({ id, title, room }: NamedPlan): string[] =>
  [id, title, ...(room ? [room, `${room} ${title}`, `${title} ${room}`] : [])].map(plain);

/**
 * Which rate plan each listing in a file means (spec 06 §6.7): the one it was matched to before, the
 * only one whose id, name or room it is, or the only one there is when the file is about one listing.
 * The rest stays out, for a person to match: a guess here would put one flat's prices on another.
 */
export function matchListings(
  refs: readonly string[],
  plans: readonly NamedPlan[],
  matched: Readonly<Record<string, string>>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const ref of new Set(refs)) {
    const before = plans.find((p) => p.id === matched[ref]);
    const name = plain(ref);
    const named = name === "" ? [] : plans.filter((p) => goesBy(p).includes(name));
    const plan = before ?? (named.length === 1 ? named[0] : undefined);
    if (plan) out.set(ref, plan.id);
  }
  const [ref, ...others] = [...new Set(refs)];
  const [only, ...more] = plans;
  if (ref !== undefined && others.length === 0 && only && more.length === 0) out.set(ref, only.id);
  return out;
}
