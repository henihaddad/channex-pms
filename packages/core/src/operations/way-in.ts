import { writtenLocale } from "../shared/amount-text.js";
import type { CredentialWindow } from "./types.js";

/**
 * How guests get in (spec 08 §8.4a, OPS-15 to OPS-18). A place says one of three things: the same
 * code for everybody, a new one for each guest, or somebody who lets them in. A room can have a
 * code of its own on top of the place's: first the front door, then the room. Where nobody has said
 * anything, no code is made up.
 */
export const WAYS = ["fixed", "per_guest", "met"] as const;
export type Way = (typeof WAYS)[number];

export const OPENS = ["door", "key_box"] as const;
export type Opens = (typeof OPENS)[number];

/**
 * Who puts a guest's own code on the door: the office, in the lock's app, which keeps many codes at
 * once and each for its days; or whoever cleans before the guest, on the spot, where the door knows
 * one code at a time.
 */
export const SETTERS = ["office", "cleaner"] as const;
export type Setter = (typeof SETTERS)[number];

export const CODE_DIGITS = { min: 4, max: 8 } as const;

/** The way into a place (`unitId` null), or into one of its rooms. */
export interface WayIn {
  unitId: string | null;
  way: Way;
  opens: Opens;
  /** What everybody types; only where the code is the same for all. */
  code: string | null;
  /** For codes we make: how long they are, and who puts them on the door. */
  digits: number;
  setter: Setter;
}

/** Why a guest's code stops counting. */
export type CodeGone = "cancelled" | "no_show" | "room_changed" | "code_changed" | "way_changed";

/**
 * Where the way in of one stay stands: somebody lets them in; they were told their code; the door
 * knows it and they will be told; the door does not know it yet; their room has a code of its own
 * and they have no room; nobody has said how guests get in.
 */
export type WayInState = "met" | "told" | "ready" | "not_set" | "no_room" | "none";

/** A stay, as far as doors are concerned. */
export interface StayToOpen {
  /** Cancelled, or nobody came: there is no door to open for anybody. */
  over: "cancelled" | "no_show" | null;
  window: CredentialWindow;
  /** The rooms somebody is expected in; no unit while none has been given to them. */
  rooms: ReadonlyArray<{ unitId: string | null; window: CredentialWindow }>;
}

/** A code one stay has. `hand`: somebody typed it for this stay alone. */
export type CodeMaker = "fixed" | "guest" | "hand";
export interface CodeInForce {
  id: string;
  unitId: string | null;
  madeBy: CodeMaker;
  opens: Opens;
  code: string;
  window: CredentialWindow;
  /** Since when the door knows it. */
  setAt: string | null;
  /** The hours the lock was told with it; null where it was told none and just opens. */
  setHours: CredentialWindow | null;
  /**
   * The door is of a place the guest was moved away from (§8.4b): `until` is the end of the day they
   * left it, null when they never slept there.
   */
  elsewhere?: { until: string | null } | null;
}

export type CodeStep =
  | {
      do: "issue";
      unitId: string | null;
      opens: Opens;
      window: CredentialWindow;
      /** The code of the place, which the door knows already; else we make one so long. */
      code: string | null;
      digits: number;
    }
  /** `bring_back`: a code that had stopped counting, for a door it still fits. */
  | { do: "keep" | "bring_back"; id: string; opens: Opens; window: CredentialWindow }
  | { do: "revoke"; id: string; why: CodeGone };

interface Door {
  unitId: string | null;
  way: WayIn;
  window: CredentialWindow;
}

/** The doors with a code that a stay passes: the place's own, then those of its rooms. */
function doorsOf(stay: StayToOpen, ways: readonly WayIn[]): Door[] {
  const behind = (unitId: string | null, window: CredentialWindow): Door[] =>
    ways
      .filter((w) => w.unitId === unitId && w.way !== "met")
      .map((way) => ({ unitId, way, window }));
  return [
    ...behind(null, stay.window),
    ...stay.rooms.flatMap((r) => (r.unitId === null ? [] : behind(r.unitId, r.window))),
  ];
}

const HALF_A_DAY = 12 * 3_600_000;

/**
 * What somebody still has to do at the door, or in the lock's app: put the code in, or give it the
 * hours of the stay, for with the old ones it would not open in time, or on days that are not theirs.
 */
export function dueAtDoor(
  c: Pick<CodeInForce, "setAt" | "setHours">,
  stay: CredentialWindow,
): "code" | "hours" | null {
  if (c.setAt === null) return "code";
  if (c.setHours === null) return null;
  const from = Date.parse(stay.validFrom) - Date.parse(c.setHours.validFrom);
  const to = Date.parse(stay.validTo) - Date.parse(c.setHours.validTo);
  return from < 0 || to > 0 || from >= HALF_A_DAY || to <= -HALF_A_DAY ? "hours" : null;
}

const sameWindow = (a: CredentialWindow, b: CredentialWindow): boolean =>
  Date.parse(a.validFrom) === Date.parse(b.validFrom) &&
  Date.parse(a.validTo) === Date.parse(b.validTo);

/** Whether the code a stay has is the one this door asks for, in the hours it would have now. */
function fits(c: CodeInForce, way: WayIn, window: CredentialWindow): boolean {
  if (way.way === "fixed") return c.madeBy === "fixed" && c.code === way.code;
  // another lock does not know this code; one that has to be typed again takes the length of today
  return (
    c.madeBy === "guest" &&
    c.opens === way.opens &&
    (dueAtDoor(c, window) === null || c.code.length === way.digits)
  );
}

/**
 * What has to happen so that a stay has exactly the codes of its doors (INV-14): asked after a
 * booking, a change, another room, other hours, a new code for the place, and every night. Asked
 * twice, the second answer is empty. `codes` come newest first; `nowMs` keeps a stay that is over
 * from getting new ones. `was` are codes this stay had, newest first, that no newer one has taken
 * the place of in the guest's mind: whoever is moved back to a room gets the code they had there.
 */
export function planCodes(
  stay: StayToOpen,
  ways: readonly WayIn[],
  codes: readonly CodeInForce[],
  nowMs: number,
  was: readonly CodeInForce[] = [],
): CodeStep[] {
  if (stay.over) {
    const why = stay.over;
    return codes.map((c) => ({ do: "revoke", id: c.id, why }));
  }
  const doors = doorsOf(stay, ways);
  const served = new Set<string | null>();
  const steps: CodeStep[] = codes.flatMap((c) => leftBehind(c));
  for (const c of codes) {
    if (c.elsewhere) continue;
    const door = doors.find((d) => d.unitId === c.unitId);
    // the front door opens for the whole stay, a room for the nights in it
    const window =
      (c.unitId === null ? null : stay.rooms.find((r) => r.unitId === c.unitId)?.window) ??
      stay.window;
    const gone = served.has(c.unitId) ? "code_changed" : whyGone(c, door, window, stay, ways);
    if (gone) {
      steps.push({ do: "revoke", id: c.id, why: gone });
      continue;
    }
    served.add(c.unitId);
    // what somebody typed for this stay opens what they said it opens
    const opens = door && c.madeBy !== "hand" ? door.way.opens : c.opens;
    if (sameWindow(window, c.window) && opens === c.opens) continue;
    steps.push({ do: "keep", id: c.id, opens, window });
  }
  const passed = [
    { unitId: null, window: stay.window },
    ...stay.rooms.flatMap((r) => (r.unitId === null ? [] : [{ ...r, unitId: r.unitId }])),
  ];
  for (const { unitId, window } of passed) {
    if (served.has(unitId) || Date.parse(window.validTo) <= nowMs) continue;
    const way = doors.find((d) => d.unitId === unitId)?.way;
    const back = was.find(
      (c) =>
        !c.elsewhere &&
        c.unitId === unitId &&
        (c.madeBy === "hand" || (way && fits(c, way, window))),
    );
    if (!back) continue;
    served.add(unitId);
    const opens = way && back.madeBy !== "hand" ? way.opens : back.opens;
    steps.push({ do: "bring_back", id: back.id, opens, window });
  }
  for (const d of doors) {
    if (served.has(d.unitId) || Date.parse(d.window.validTo) <= nowMs) continue;
    if (d.way.way === "fixed" && d.way.code === null) continue;
    steps.push({
      do: "issue",
      unitId: d.unitId,
      opens: d.way.opens,
      window: d.window,
      code: d.way.way === "fixed" ? d.way.code : null,
      digits: d.way.digits,
    });
  }
  return steps;
}

/** They pack in the morning and move in the afternoon: the door they left opens until that night. */
function leftBehind(c: CodeInForce): CodeStep[] {
  if (!c.elsewhere) return [];
  const { until } = c.elsewhere;
  if (until === null) return [{ do: "revoke", id: c.id, why: "room_changed" }];
  if (Date.parse(c.window.validTo) <= Date.parse(until)) return [];
  return [{ do: "keep", id: c.id, opens: c.opens, window: { ...c.window, validTo: until } }];
}

function whyGone(
  c: CodeInForce,
  door: Door | undefined,
  window: CredentialWindow,
  stay: StayToOpen,
  ways: readonly WayIn[],
): CodeGone | null {
  if (c.unitId !== null && !stay.rooms.some((r) => r.unitId === c.unitId)) return "room_changed";
  if (c.madeBy === "hand") return null;
  // codes from before anybody said how guests get in stay until somebody does
  if (!door) return c.madeBy === "guest" && ways.length === 0 ? null : "way_changed";
  if (fits(c, door.way, window)) return null;
  return c.madeBy === "fixed" && door.way.way === "fixed" ? "code_changed" : "way_changed";
}

/** 2468 is as easily guessed as 3456. */
function counted(code: string): boolean {
  const step = Number(code[1]) - Number(code[0]);
  return [...code].every((d, i) => i === 0 || Number(d) - Number(code[i - 1]) === step);
}

/** After so many tries on a door that knows this many codes, one that somebody had is taken. */
const TRIES = 200;

/**
 * A code for one guest. Digits 1 to 9, each at most once and not in a row: that fits keypads
 * without a zero and key boxes whose buttons are pressed once, and is easy to read out. Nuki takes
 * no code that starts with 12. `random(n)` answers a whole number below n.
 */
export function guestCode(
  digits: number,
  random: (below: number) => number,
  taken: ReadonlySet<string> = new Set<string>(),
): string {
  const length = Math.min(CODE_DIGITS.max, Math.max(CODE_DIGITS.min, digits));
  for (let round = 0; ; round++) {
    const left = [..."123456789"];
    let code = "";
    while (code.length < length) code += left.splice(random(left.length), 1)[0]!;
    if (code.startsWith("12") || counted(code)) continue;
    if (!taken.has(code) || round >= TRIES) return code;
  }
}

/** What is wrong with a code somebody typed. */
export type CodeProblem = "empty" | "short" | "long" | "signs";
const CODE_LENGTH = { min: 2, max: 12 };

/** "4711", "C 4711#", "19*80": what is printed on keypads, and never anything like a card number. */
export function codeProblem(typed: string): CodeProblem | null {
  const code = typed.trim();
  if (code === "") return "empty";
  if (code.length < CODE_LENGTH.min) return "short";
  if (code.length > CODE_LENGTH.max) return "long";
  return /^[\p{L}\p{N}#*+\- ]+$/u.test(code) ? null : "signs";
}

/** A code as a guest is told it: what it opens, and which room where there is more than one. */
export interface DoorCode {
  code: string;
  opens: Opens;
  /** The room's name; null for the door of the whole place. */
  room: string | null;
}

/** For whoever has two: which is which, in the languages guests are written to in. */
const DOOR_NAMES: Record<string, Record<Opens | "room", string>> = {
  en: { door: "front door", key_box: "key box", room: "room" },
  fr: { door: "entrée", key_box: "boîte à clés", room: "chambre" },
  es: { door: "entrada", key_box: "caja de llaves", room: "habitación" },
  pt: { door: "entrada", key_box: "cofre de chaves", room: "quarto" },
  it: { door: "ingresso", key_box: "cassetta delle chiavi", room: "camera" },
  de: { door: "Haustür", key_box: "Schlüsselbox", room: "Zimmer" },
  nl: { door: "voordeur", key_box: "sleutelkluis", room: "kamer" },
  ar: { door: "المدخل", key_box: "صندوق المفاتيح", room: "الغرفة" },
};

/** A room called "102" says nothing beside a code of four digits: it wants the word before it. */
export const isRoomNumber = (name: string): boolean => !/\p{L}{2}/u.test(name);

/** "4718", or "4718 (front door) and 2653 (room 102)" for a guest who passes two doors. */
export function doorCodesText(codes: readonly DoorCode[], locale: string): string {
  if (codes.length <= 1) return codes[0]?.code ?? "";
  const names = DOOR_NAMES[locale.slice(0, 2).toLowerCase()] ?? DOOR_NAMES["en"]!;
  const named = (c: DoorCode): string =>
    c.room === null ? names[c.opens] : isRoomNumber(c.room) ? `${names.room} ${c.room}` : c.room;
  return new Intl.ListFormat(writtenLocale(locale), { type: "conjunction" }).format(
    codes.map((c) => `${c.code} (${named(c)})`),
  );
}
