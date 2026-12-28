import type { Permission } from "@pms/authz";
import type { NavSectionDef } from "./console-shell";

/**
 * Every page of the menu with the right it opens with: the one its loader asks for. The menu, the
 * phone bar and the search leave out what a person cannot open (RBAC-2: a courtesy, the page asks
 * again); `e2e/m10-roles.spec.ts` opens them all, role by role, and holds this list to the truth.
 */
export const PAGE_NEEDS = {
  "/": "report:read",
  "/inbox": "message:read",
  "/inbox/automation": "template:read",
  "/inbox/templates": "template:read",
  "/reviews": "review:read",
  "/inbox/kpi": "message:read",
  "/calendar": "ari:read",
  "/calendar/pricing": "yield_rule:read",
  "/calendar/rules": "yield_rule:read",
  "/calendar/fees": "yield_rule:read",
  "/calendar/settings": "yield_rule:read",
  "/reservations": "booking:read",
  "/reservations/check-in": "booking:read",
  "/reservations/guests": "booking:read",
  "/reservations/requests": "booking:read",
  "/reservations/unmapped": "booking:read",
  "/operations": "turnover:read",
  "/maintenance": "maintenance:read",
  "/operations/crews": "turnover:read",
  "/operations/blocks": "block:manage",
  "/properties": "property:read",
  "/properties/rooms": "property:read",
  "/properties/rate-plans": "property:read",
  "/properties/amenities": "property:read",
  "/channels": "channel:read",
  "/channels/rooms": "channel:read",
  "/booking-engine": "channel:read",
  "/sync-health": "ari:read",
  "/financials": "statement:read",
  "/financials/transactions": "statement:read",
  "/financials/payment-rules": "folio:read",
  "/owners/payouts": "payout:read",
  "/owners/expenses": "expense:read",
  "/owners": "owner:read",
  "/owners/statements": "statement:read",
  "/reports": "report:read",
  "/alerts": "report:read",
  "/settings/organization": "org:read",
  "/settings/members": "member:read",
  "/settings/guest-emails": "org:read",
  "/settings/billing": "billing:read",
  "/settings/integrations": "org:read",
  "/settings/assistant": "org:read",
  "/settings/api": "api_key:read",
  "/settings/plugins": "plugin:read",
  "/settings/audit": "audit:read",
  "/settings/support": "org:read",
} as const satisfies Record<string, Permission>;
export type Page = keyof typeof PAGE_NEEDS;

/** The pages under Settings, in the order of their menu. */
export const SETTINGS_PAGES = [
  "/settings/organization",
  "/settings/members",
  "/settings/guest-emails",
  "/settings/billing",
  "/settings/integrations",
  "/settings/assistant",
  "/settings/api",
  "/settings/plugins",
  "/settings/audit",
  "/settings/support",
] as const satisfies readonly Page[];

type May = (permission: Permission) => boolean;

export const opens = (href: string, may: May): boolean =>
  !(href in PAGE_NEEDS) || may(PAGE_NEEDS[href as Page]);

/** Where Settings opens for somebody; null when they have no page there. */
export const firstSettings = (may: May): (typeof SETTINGS_PAGES)[number] | null =>
  SETTINGS_PAGES.find((href) => opens(href, may)) ?? null;

/**
 * The sections a person can use, each with the tabs they can open. Where a section's own page is
 * closed to them but one inside it is not, the section goes by that page's name and leads there: a
 * coordinator finds "Expenses", not a "Financials" that turns them away.
 */
export function openSections(sections: readonly NavSectionDef[], may: May): NavSectionDef[] {
  return sections.flatMap((s) => {
    const tabs = s.tabs.filter((t) => opens(t.href, may));
    if (opens(s.item.href, may)) return [{ ...s, tabs }];
    const [first, ...rest] = tabs;
    return first
      ? [{ item: { href: first.href, label: first.label, badge: first.count }, tabs: rest }]
      : [];
  });
}
