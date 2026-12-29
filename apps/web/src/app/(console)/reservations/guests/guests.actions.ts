"use server";

import { DrizzleReservationRepository, type GuestListRow } from "@pms/db";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { portfolioToday } from "@/server/portfolio-day";
import { matchesGuest } from "./search";

export type GuestPill = "all" | "returning" | "emailable" | "flagged";

export interface GuestsView {
  today: string;
  rows: GuestListRow[];
  /** Rows matching the pill and search, before the page limit. */
  matching: number;
  kpi: { guests: number; returning: number; directAfterOta: number; consent: number };
  /** Guests who stayed through a channel, can be emailed and said yes: the win-back audience. */
  winBack: number;
}

const DIRECT = new Set(["direct", "staff", "phone", "walk_in"]);

/**
 * The guest list (design canvas, November 2026), searched by a name or a country, which is found
 * by the word `locale` has for it and by its two letters. Persona: `property_manager`,
 * `reservations_agent`.
 */
export const loadGuests = withPermission<
  [{ pill: GuestPill; q?: string; limit: number; locale: string }],
  GuestsView
>("booking:read", { scope: "organization", audit: false }, async (ctx, asked) => {
  const { pill, q, limit, locale } = asked;
  const c = await container();
  const today = await portfolioToday(ctx);
  const all = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).guestList(today);
  const keep = (g: GuestListRow) =>
    (pill === "all" ||
      (pill === "returning" && g.stays >= 2) ||
      (pill === "emailable" && g.consent && g.hasEmail) ||
      (pill === "flagged" && g.pinnedNote !== null)) &&
    (!q || matchesGuest(g, q, locale));
  const matching = all.filter(keep);
  return {
    today,
    rows: matching.slice(0, limit),
    matching: matching.length,
    kpi: {
      guests: all.length,
      returning: all.filter((g) => g.stays >= 2).length,
      directAfterOta: all.filter((g) => g.directAfterOta).length,
      consent: all.filter((g) => g.consent).length,
    },
    winBack: all.filter(
      (g) => g.consent && g.hasEmail && g.channels.some((x) => !DIRECT.has(x.toLowerCase())),
    ).length,
  };
});
