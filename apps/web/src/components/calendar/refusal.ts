import type { RoomRefusal } from "@/server/rooms";
import { stay as stayRange } from "@/lib/format";

type Say = (key: string, vars?: Record<string, string | number>) => string;

/** Why a stay cannot go into a room, in one sentence with the names the host knows. */
export function refusalText(r: RoomRefusal, t: Say, locale: string): string {
  const p = r.problem;
  return t(`refused.${p.kind}`, {
    guest: r.guest || t("guest"),
    room: r.room || t("room"),
    other: r.other || t("guest"),
    range: "from" in p ? stayRange(p.from, p.to, locale) : "",
  });
}
