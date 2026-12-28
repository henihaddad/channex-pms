import { codeProblem, type CodeProblem, type Opens, type Setter, type Way } from "@pms/core";
import type { PlaceWays, ShownWay, WaySaid, WaysChange } from "@/server/getting-in";

/** Whether the rooms of a place have codes of their own, and which kind: one answer for all. */
export const ROOM_WAYS = ["none", "fixed", "per_guest"] as const;
export type RoomWay = (typeof ROOM_WAYS)[number];

/** What is being said about one place, as it stands in the panel. */
export interface Draft {
  way: Way | null;
  opens: Opens;
  /** What was typed; null while the code there is stays. */
  code: string | null;
  digits: number;
  setter: Setter;
  notes: Record<string, string>;
  main: string;
  staff: string;
  rooms: RoomWay;
  roomDigits: number;
  roomSetter: Setter;
  room: Record<string, { code: string | null; notes: Record<string, string> }>;
}

/** The usual number of digits: most locks take it, and Nuki no other. */
const USUAL_DIGITS = 6;

/** What is kept of a place, ready to be changed; `language` is where a new text starts. */
export function draftOf(place: PlaceWays, language: string): Draft {
  const { own } = place;
  const first = place.rooms.find((r) => r.way)?.way;
  const main = own?.mainLocale ?? language;
  return {
    way: own?.way ?? null,
    opens: own?.opens ?? "door",
    code: own?.codeMasked ? null : "",
    digits: own?.way === "per_guest" ? own.digits : USUAL_DIGITS,
    setter: own?.setter ?? "office",
    notes: { [main]: "", ...own?.notes },
    main,
    staff: own?.staffNote ?? "",
    rooms: first ? (first.way === "fixed" ? "fixed" : "per_guest") : "none",
    roomDigits: first?.way === "per_guest" ? first.digits : USUAL_DIGITS,
    roomSetter: first?.setter ?? "office",
    room: Object.fromEntries(
      place.rooms.map((r) => [
        r.unitId,
        { code: r.way?.codeMasked ? null : "", notes: { ...r.way?.notes } },
      ]),
    ),
  };
}

const text = (notes: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(notes).filter(([, said]) => said.trim() !== ""));

/** What the draft says, to be kept. Rooms whose code was left empty have none. */
export function saidOf(draft: Draft, place: PlaceWays): WaysChange {
  const { way } = draft;
  const mainLocale = draft.main;
  if (way === null) return { propertyId: place.id, own: null, rooms: [] };
  const code = (typed: string | null): string | null => typed?.trim() ?? null;
  return {
    propertyId: place.id,
    own: {
      way,
      opens: draft.opens,
      code: way === "fixed" ? code(draft.code) : null,
      digits: draft.digits,
      setter: place.rooms.length > 0 ? "office" : draft.setter,
      notes: text(draft.notes),
      mainLocale,
      staffNote: draft.staff.trim() || null,
    },
    rooms: place.rooms.flatMap((r) => {
      const said = draft.room[r.unitId];
      if (draft.rooms === "none" || !said) return [];
      if (draft.rooms === "fixed" && said.code?.trim() === "") return [];
      return [
        {
          unitId: r.unitId,
          way: draft.rooms,
          opens: "door" as const,
          code: draft.rooms === "fixed" ? code(said.code) : null,
          digits: draft.roomDigits,
          setter: draft.roomSetter,
          notes: text(said.notes),
          mainLocale,
          staffNote: null,
        },
      ];
    }),
  };
}

/** What still has to be put right: `way`, `code`, `notes`, or `room:<id>` for a room's code. */
export type Troubles = ReadonlyMap<string, "missing" | CodeProblem>;
export function troublesOf(draft: Draft, place: PlaceWays): Troubles {
  const out = new Map<string, "missing" | CodeProblem>();
  if (draft.way === null) out.set("way", "missing");
  if (draft.way === "fixed" && draft.code !== null) {
    const why = codeProblem(draft.code);
    if (why) out.set("code", why);
  }
  if (draft.way === "met" && Object.keys(text(draft.notes)).length === 0)
    out.set("notes", "missing");
  if (draft.rooms === "fixed")
    for (const r of place.rooms) {
      const typed = draft.room[r.unitId]?.code;
      const why = typed?.trim() ? codeProblem(typed) : null;
      if (why) out.set(`room:${r.unitId}`, why);
    }
  return out;
}

/** The code stands in the words guests read: they would go on reading it after it has changed. */
export const codeInWords = (draft: Draft): boolean => {
  const code = draft.way === "fixed" ? draft.code?.trim() : "";
  return !!code && codeProblem(code) === null
    ? Object.values(draft.notes).some((said) => said.includes(code))
    : false;
};

/**
 * The doors whose codes stop counting with this (null is the place's own): whoever was told one
 * has to be told another.
 */
export function codesTakenAway(draft: Draft, place: PlaceWays): Set<string | null> {
  const out = new Set<string | null>();
  const another = (typed: string | null): boolean => typed !== null && codeProblem(typed) === null;
  const { own } = place;
  if (own?.way === "fixed" && (draft.way !== "fixed" || another(draft.code))) out.add(null);
  // a new lock does not know the codes of the old one
  if (own?.way === "per_guest" && (draft.way !== "per_guest" || draft.opens !== own.opens))
    out.add(null);
  for (const r of place.rooms) {
    const typed = draft.room[r.unitId]?.code ?? null;
    if (
      r.way?.way === "fixed" &&
      (draft.rooms !== "fixed" || typed?.trim() === "" || another(typed))
    )
      out.add(r.unitId);
    if (r.way?.way === "per_guest" && draft.rooms !== "per_guest") out.add(r.unitId);
  }
  return out;
}

/** A way in as it is kept, said again as it stands. */
const again = (w: ShownWay): WaySaid => ({
  way: w.way,
  opens: w.opens,
  code: null,
  digits: w.digits,
  setter: w.setter,
  notes: w.notes,
  mainLocale: w.mainLocale,
  staffNote: w.staffNote,
});

export type SpreadPart = "way" | "notes" | "staff";
/** What one place says, said of another; what is not copied stays as that place has it. */
export function saidThere(
  from: WaySaid,
  place: PlaceWays,
  parts: ReadonlySet<SpreadPart>,
): WaysChange {
  const own = place.own && again(place.own);
  const way = parts.has("way") || !own ? from : own;
  const notes = parts.has("notes") || !own ? from : own;
  const staff = parts.has("staff") ? from : own;
  return {
    propertyId: place.id,
    own: {
      way: way.way,
      opens: way.opens,
      code: null,
      digits: way.digits,
      setter: place.rooms.length > 0 ? "office" : way.setter,
      notes: notes.notes,
      mainLocale: notes.mainLocale,
      staffNote: staff?.staffNote ?? null,
    },
    rooms: place.rooms.flatMap((r) => (r.way ? [{ unitId: r.unitId, ...again(r.way) }] : [])),
  };
}
