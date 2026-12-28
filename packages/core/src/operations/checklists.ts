import type { ChecklistItem } from "./types.js";

/** What is ticked off in a clean of one kind: everywhere, or in addition at one place (OPS-14). */
export interface Checklist {
  taskType: string;
  /** Null: at every place. */
  propertyId: string | null;
  items: readonly ChecklistItem[];
}

/** These are all the whole place: one list does for them until one gets its own. */
const WHOLE_PLACE = ["changeover", "departure"] as const;
const isWholePlace = (type: string): boolean =>
  type === "extra" || type === "deep" || WHOLE_PLACE.some((t) => t === type);

const keyOf = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");

/**
 * A list as it is kept. Empty rows go; a row that was there keeps its key, so that what a cleaner
 * has ticked stays ticked; a new one is named after its words in any script ("ترتيب الأسرّة" stays
 * Arabic). No two rows share a key, or a tick would land on the wrong one.
 */
export function checklistItems(
  rows: ReadonlyArray<{ key?: string | undefined; label: string; requiresPhoto: boolean }>,
): ChecklistItem[] {
  const kept = rows.map((r) => ({ ...r, label: r.label.trim() })).filter((r) => r.label !== "");
  const theirs = new Set(kept.map((r) => r.key));
  const seen = new Set<string>();
  return kept.map((r, i) => {
    const wanted = r.key || keyOf(r.label) || `item_${String(i + 1)}`;
    let key = wanted;
    for (let n = 2; seen.has(key) || (!r.key && theirs.has(key)); n++)
      key = `${wanted}_${String(n)}`;
    seen.add(key);
    return { key, label: r.label, requiresPhoto: r.requiresPhoto };
  });
}

/** What is ticked off in one clean: the list of its kind, then what only this place needs. */
export function checklistFor(
  lists: readonly Checklist[],
  type: string,
  propertyId: string,
): ChecklistItem[] {
  const kinds = isWholePlace(type) ? [type, ...WHOLE_PLACE] : [type];
  const at = (place: string | null): readonly ChecklistItem[] =>
    kinds
      .map((k) => lists.find((l) => l.propertyId === place && l.taskType === k)?.items)
      .find((items) => items !== undefined) ?? [];
  return checklistItems([...at(null), ...at(propertyId)]);
}
