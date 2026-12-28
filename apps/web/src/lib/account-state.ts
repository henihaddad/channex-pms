/** The state of an organization's account in words; a state nobody has written words for as it is. */
export function accountState(
  state: string,
  t: ((key: string) => string) & { has: (key: string) => boolean },
): string {
  return t.has(state) ? t(state) : state;
}
