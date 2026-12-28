import type { Permission } from "@pms/authz";
import type { Access } from "@/server/access";
import type { NavSectionDef } from "./console-shell";

type Opens = Permission | ((a: Access) => boolean);

/**
 * What opens each page of the menu (RBAC-11, spec 02 §2.4a), in the order of the menu. It is there to
 * draw a menu that fits the person: the page behind each address asks again and has the last word.
 */
const PLACES = {
  "/": "report:read",
  "/opportunities": "report:read",
  "/inbox": "message:read",
  "/inbox/automation": "template:read",
  "/inbox/templates": "template:read",
  "/reviews": "review:read",
  "/inbox/kpi": "message:read",
  "/calendar": "ari:read",
  "/calendar/rules": "yield_rule:read",
  "/calendar/settings": "yield_rule:read",
  "/reservations": "booking:read",
  "/reservations/check-in": "booking:read",
  "/reservations/guests": "booking:read",
  "/reservations/requests": "booking:read",
  "/reservations/unmapped": "booking:read",
  "/operations": "turnover:read",
  // whoever runs the board, the person who repairs, and whoever hears it from a guest on the phone
  "/maintenance": (a) =>
    a.can("maintenance:read") ||
    a.own("maintenance:update") ||
    (a.can("maintenance:create") && a.can("booking:read")),
  "/operations/crews": "turnover:read",
  "/operations/blocks": "block:manage",
  "/properties": "property:read",
  "/properties/rooms": "room_type:read",
  "/properties/combined": "room_type:read",
  "/properties/rate-plans": "rate_plan:read",
  "/properties/amenities": "property:read",
  "/channels": "channel:read",
  "/channels/rooms": "channel:read",
  "/booking-engine": "channel:read",
  "/sync-health": (a) => a.can("ari:read") && a.can("channel:read"),
  "/financials": "statement:read",
  "/financials/transactions": "statement:read",
  "/financials/payment-plans": "folio:read",
  "/owners/payouts": "payout:read",
  "/owners/expenses": "expense:read",
  "/owners": "owner:read",
  "/owners/statements": "statement:read",
  "/reports": "report:read",
  "/reports/budgets": "report:read_financial",
  "/alerts": "report:read",
  "/settings/organization": "org:read",
  "/settings/members": "member:read",
  "/settings/billing": "billing:read",
  "/settings/integrations": "org:read",
  "/settings/api": "api_key:read",
  "/settings/plugins": "plugin:read",
  "/settings/audit": "audit:read",
  "/settings/support": "org:read",
} as const satisfies Record<string, Opens>;

export type Place = keyof typeof PLACES;
const isPlace = (href: string): href is Place => Object.hasOwn(PLACES, href);
const SETTINGS = (Object.keys(PLACES) as Place[]).filter((p) => p.startsWith("/settings/"));

/** Whether a page of the menu opens for them. "/settings" is the first of its pages that does. */
export function opens(access: Access, href: string): boolean {
  if (href === "/settings") return SETTINGS.some((p) => opens(access, p));
  if (!isPlace(href)) return true;
  const key: Opens = PLACES[href];
  return typeof key === "string" ? access.can(key) : key(access);
}

/** The first settings page somebody can open. */
export const firstSettingsPage = (access: Access): Place | null =>
  SETTINGS.find((p) => opens(access, p)) ?? null;

/**
 * Where somebody starts and is sent back to: Today for the office; the cleaner's day, the owner's
 * portal or their own repairs for people who have only that. Null when nothing here is for them (any
 * more), which is a page of its own and never a round trip.
 */
export function homeOf(access: Access): string | null {
  const office = (Object.keys(PLACES) as Place[]).find(
    (p) => p !== "/maintenance" && opens(access, p),
  );
  if (office) return office;
  if (access.own("statement:read_own")) return "/owner";
  if (access.own("turnover:complete")) return "/cleaner";
  return opens(access, "/maintenance") ? "/maintenance" : null;
}

/**
 * The menu for one person: sections with nothing to open are gone, and one whose own page is closed
 * leads to its first page that opens. A section of one such page goes by that page's name.
 */
export function openSections(access: Access, sections: readonly NavSectionDef[]): NavSectionDef[] {
  return sections.flatMap((s) => {
    const tabs = s.tabs.filter((tab) => opens(access, tab.href));
    if (opens(access, s.item.href)) return [{ ...s, tabs }];
    const [first, ...others] = tabs;
    if (!first) return [];
    const label = others.length === 0 ? first.label : s.item.label;
    return [
      { ...s, item: { ...s.item, href: first.href, label }, firstTab: first.label, tabs: others },
    ];
  });
}
