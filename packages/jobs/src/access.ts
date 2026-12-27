import {
  accessRevealOpen,
  guestCode,
  planCodes,
  type Clock,
  type Crypto,
  type DoorCode,
  type Opens,
  type Reads,
} from "@pms/core";
import {
  doorCodes,
  DrizzleAccessRepository,
  lockPlaces,
  rawRows,
  sql,
  wayInNote,
  type NewCode,
  type Tx,
} from "@pms/db";

export interface AccessDeps {
  clock: Clock;
  crypto: Crypto;
}

/** The planner's own mark on the codes it makes. */
const BY_US = "system";

/** For so long a door may still know the code of a guest who has left. */
const REMEMBERED_MS = 90 * 86_400_000;

/** A whole number below `n`, every one as likely as the others. */
export function randomBelow(n: number): number {
  const most = 0x1_0000_0000 - (0x1_0000_0000 % n);
  for (;;) {
    const x = globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (x < most) return x % n;
  }
}

/** What following the stays did to their codes. */
export interface CodesPlanned {
  issued: number;
  moved: number;
  revoked: number;
}

/**
 * Every stay has exactly the codes of the doors it passes (INV-14, spec 08 §8.4a): all stays of a
 * place, or these bookings, wherever they are by now. Asked after a booking or a change, another
 * room or another place, other hours, a no-show, another way in, and every night. In the
 * transaction of whoever asks; asked twice, the second time does nothing. The order of two askers
 * is that of the property's row: somebody who touches several places has taken all of them before.
 */
export async function planAccess(
  deps: AccessDeps,
  tx: Tx,
  orgId: string,
  at: { propertyId: string; bookingIds?: readonly string[] },
): Promise<CodesPlanned> {
  await lockPlaces(tx, [at.propertyId]);
  const repo = new DrizzleAccessRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const nowIso = new Date(nowMs).toISOString();
  const stays = await repo.stays(
    at.bookingIds ? { bookingIds: at.bookingIds } : { propertyId: at.propertyId },
    nowIso,
  );
  const issue: NewCode[] = [];
  const move: Parameters<DrizzleAccessRepository["move"]>[0][number][] = [];
  const revoke: Array<{ id: string; why: string }> = [];
  for (const propertyId of new Set(stays.map((s) => s.propertyId))) {
    if (propertyId !== at.propertyId) await lockPlaces(tx, [propertyId]);
    const ways = await repo.openWays(propertyId);
    let taken: Set<string> | null = null;
    for (const stay of stays.filter((s) => s.propertyId === propertyId))
      for (const step of planCodes(stay, ways, stay.codes, nowMs, stay.was)) {
        if (step.do === "revoke") revoke.push(step);
        else if (step.do !== "issue") move.push(step);
        else {
          let code = step.code;
          if (code === null) {
            taken ??= await repo.codesSince(
              propertyId,
              new Date(nowMs - REMEMBERED_MS).toISOString(),
            );
            code = guestCode(step.digits, randomBelow, taken);
            taken.add(code);
          }
          issue.push({
            propertyId,
            bookingId: stay.bookingId,
            unitId: step.unitId,
            opens: step.opens,
            madeBy: step.code === null ? "guest" : "fixed",
            code,
            window: step.window,
            // everybody's code is on the door already; one of their own has to be put there
            set: step.code !== null,
            hours: false,
            issuedBy: BY_US,
          });
        }
      }
  }
  await repo.revoke(revoke, nowIso);
  await repo.move(move);
  await repo.issue(issue, nowIso);
  return { issued: issue.length, moved: move.length, revoked: revoke.length };
}

/** A code somebody typed for one guest. */
export interface OwnCode {
  code: string;
  opens: Opens;
  /** The door knows it already. */
  set: boolean;
}

/**
 * One guest gets another code for one of their doors: the one somebody typed for them, or, without
 * one, what everybody there gets: a new code, or the place's own again. The old one stops counting;
 * where a door knows it, somebody has to take it off. False when it is no door of theirs, or their
 * stay is over.
 */
export async function replaceCode(
  deps: AccessDeps,
  tx: Tx,
  orgId: string,
  at: { propertyId: string; bookingId: string; unitId: string | null },
  own: (OwnCode & { by: string }) | null,
): Promise<boolean> {
  await lockPlaces(tx, [at.propertyId]);
  const repo = new DrizzleAccessRepository(tx, orgId, deps.crypto);
  const nowIso = new Date(deps.clock.now().epochMilliseconds).toISOString();
  const [stay] = await repo.stays({ bookingIds: [at.bookingId] }, nowIso);
  if (!stay || stay.propertyId !== at.propertyId || stay.over) return false;
  const window =
    at.unitId === null ? stay.window : stay.rooms.find((r) => r.unitId === at.unitId)?.window;
  if (!window || Date.parse(window.validTo) <= Date.parse(nowIso)) return false;
  await repo.revoke(
    stay.codes
      .filter((c) => !c.elsewhere && c.unitId === at.unitId)
      .map((c) => ({ id: c.id, why: "by_hand" })),
    nowIso,
  );
  if (own) {
    const way = (await repo.openWays(at.propertyId)).find((w) => w.unitId === at.unitId);
    await repo.issue(
      [
        {
          ...at,
          opens: own.opens,
          madeBy: "hand",
          code: own.code.trim(),
          window,
          set: own.set,
          // a lock's app gives a code its days; anything else just opens
          hours: way?.way === "per_guest" && way.setter === "office" && way.opens === own.opens,
          issuedBy: own.by,
        },
      ],
      nowIso,
    );
  }
  await planAccess(deps, tx, orgId, { propertyId: at.propertyId, bookingIds: [at.bookingId] });
  return true;
}

/** What a guest may know of the way in by now, on their page and in the conversation (GUIDE-2). */
export type GuestAccess =
  /** Nobody has said how guests get in. */
  | { state: "none" }
  /**
   * Nothing opens for them any more: the stay is over, or `off`, cancelled or marked as a no-show,
   * and then nothing else of the place is told either.
   */
  | { state: "over"; off: boolean }
  /** `hidden`: it is early. `waiting`: it is time, and the door does not know their code yet. */
  | { state: "hidden" | "waiting"; met: boolean; opensAt: string }
  | {
      state: "revealed";
      /** Somebody lets them in: there is no code, only what the host says. */
      met: boolean;
      codes: readonly DoorCode[];
      note: string | null;
      /** The note is not in the guest's language. */
      foreign: boolean;
      validFrom: string;
      validTo: string;
    };

/** A stay that will not happen: the guide and the house manual are closed with the door. */
export const isOff = (access: GuestAccess): boolean => access.state === "over" && access.off;

/**
 * The way in as this guest may see it now. `guideOpen`: the same hours hold for what the guide
 * keeps back, the Wi-Fi password above all, also where nobody has said how guests get in.
 */
export async function guestAccess(
  deps: AccessDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  reads: Reads,
): Promise<{ access: GuestAccess; guideOpen: boolean }> {
  const repo = new DrizzleAccessRepository(tx, orgId, deps.crypto);
  const nowMs = deps.clock.now().epochMilliseconds;
  const nowIso = new Date(nowMs).toISOString();
  const [stay] = await repo.stays({ bookingIds: [bookingId], unmatched: true }, nowIso);
  if (!stay || stay.over || nowMs > Date.parse(stay.window.validTo))
    return {
      access: { state: "over", off: stay === undefined || stay.over !== null },
      guideOpen: false,
    };
  const [settings] = await rawRows<{ hours: number }>(
    tx,
    sql`select access_reveal_hours as hours from booking_engine_settings where property_id = ${stay.propertyId}`,
  );
  const ahead = Number(settings?.hours ?? 24);
  const { validFrom, validTo } = stay.window;
  const guideOpen = accessRevealOpen(nowIso, validFrom, validTo, ahead);
  const state = await repo.stateOf(bookingId);
  if (state === "none") return { access: { state }, guideOpen };
  const met = state === "met";
  const opensAt = new Date(Date.parse(validFrom) - ahead * 3_600_000).toISOString();
  if (!guideOpen) return { access: { state: "hidden", met, opensAt }, guideOpen };
  if (state === "not_set" || state === "no_room")
    return { access: { state: "waiting", met, opensAt }, guideOpen };
  const units = stay.rooms.flatMap((r) => r.unitId ?? []);
  const note = await wayInNote(tx, stay.propertyId, units, reads);
  const door = met ? {} : await doorCodes(tx, deps.crypto, bookingId);
  return {
    access: {
      state: "revealed",
      met,
      codes: door.codes ?? [],
      note: note?.text ?? null,
      foreign: note?.foreign ?? false,
      validFrom: door.valid_from ?? validFrom,
      validTo: door.valid_to ?? validTo,
    },
    guideOpen,
  };
}
