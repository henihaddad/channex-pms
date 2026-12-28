import type { ExistingTask } from "./types.js";

const R = 6371;
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Travel estimate, door to door: 20 km/h across town, 60 km/h for what lies beyond, and five
 * minutes for parking and stairs.
 */
export const travelMinutes = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number => {
  const km = haversineKm(a, b);
  const inTown = Math.min(km, 8);
  return Math.round((inTown / 20) * 60 + ((km - inTown) / 60) * 60) + 5;
};

export type EscalationLevel = "coordinator" | "property_manager";

/**
 * OPS-4: unassigned same-day changeovers within N hours of their window end
 * escalate to the coordinator, and past a second threshold to the property manager.
 */
export function dueEscalations<T extends ExistingTask & { timezone: string }>(
  tasks: readonly T[],
  nowIso: string,
  thresholds: { coordinatorHours: number; managerHours: number } = {
    coordinatorHours: 6,
    managerHours: 3,
  },
): Array<{ task: T; level: EscalationLevel; minutesLeft: number }> {
  const out: Array<{ task: T; level: EscalationLevel; minutesLeft: number }> = [];
  const now = new Date(nowIso).getTime();
  for (const t of tasks) {
    if (
      !t.isSameDay ||
      t.assigneeId ||
      t.state === "cancelled" ||
      t.state === "done" ||
      t.state === "inspected"
    )
      continue;
    // the guest of yesterday is in the room by now, cleaned or not
    if (now > localToInstant(t.date, "23:59", t.timezone)) continue;
    const deadline = localToInstant(t.date, t.windowTo, t.timezone);
    const minutesLeft = Math.round((deadline - now) / 60_000);
    if (minutesLeft <= thresholds.managerHours * 60)
      out.push({ task: t, level: "property_manager", minutesLeft });
    else if (minutesLeft <= thresholds.coordinatorHours * 60)
      out.push({ task: t, level: "coordinator", minutesLeft });
  }
  return out;
}

/** Local wall time on a date in a zone → epoch ms, without a Temporal dependency in hot paths. */
export function localToInstant(date: string, time: string, timeZone: string): number {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
  );
  const asIfUtc = Date.parse(
    `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`,
  );
  return guess - (asIfUtc - guess);
}
