/**
 * The unit picker of the block and issue forms sends "property:roomType:unit" (or
 * "property:unit"), so the action knows the unit's property for the permission scope.
 */
export function parseUnitChoice(value: string, parts: 2 | 3): string[] {
  const out = value.split(":");
  return Array.from({ length: parts }, (_, i) => out[i] ?? "");
}
