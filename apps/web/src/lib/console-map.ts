import type { Permission } from "@pms/authz";

/**
 * Which pages of the console somebody can open (spec 02 §2.4a), for menus, buttons and the page
 * they start on. A convenience and never the control (RBAC-2): the page's own loader asks again.
 */
export interface MyRights {
  /** On everything in the organization. */
  may: (right: Permission) => boolean;
  /** On their own things only (`⊙`): the cleans, the repairs they were given. */
  own: (right: Permission) => boolean;
}

/** The right that each page asks for before it shows anything; what lies below a page follows it. */
const NEEDS: Readonly<Record<string, Permission>> = {
  "/": "report:read",
  "/opportunities": "ari:read",
  "/brief": "report:read",
  "/phone": "report:read",
  "/inbox": "message:read",
  "/inbox/automation": "template:read",
  "/inbox/templates": "template:read",
  "/reviews": "review:read",
  "/calendar": "ari:read",
  "/calendar/smart-pricing": "yield_rule:read",
  "/calendar/settings": "yield_rule:read",
  "/reservations": "booking:read",
  "/reservations/new": "booking:create",
  "/reservations/quotes/new": "booking:create",
  "/front-desk": "booking:read",
  "/operations": "turnover:read",
  "/operations/cleaners": "turnover:assign",
  "/operations/blocks": "block:manage",
  "/maintenance": "maintenance:read",
  "/properties": "property:read",
  "/properties/new": "property:create",
  "/properties/import": "channel_account:manage",
  "/properties/import/csv": "property:bulk_import",
  "/properties/combined": "room_type:read",
  "/properties/*/pricing": "yield_rule:read",
  "/properties/*/booking-engine": "channel:read",
  "/channels": "channel:read",
  "/channels/prices": "yield_rule:read",
  "/booking-engine": "channel:read",
  "/sync-health": "ari:read",
  "/financials": "statement:read",
  "/financials/payment-rules": "folio:read",
  "/owners": "owner:read",
  "/owners/payouts": "payout:read",
  "/owners/expenses": "expense:read",
  "/owners/statements": "statement:read",
  "/reports": "report:read",
  "/alerts": "report:read",
  "/settings/organization": "org:read",
  "/settings/members": "member:read",
  "/settings/billing": "billing:read",
  "/settings/integrations": "org:read",
  "/settings/api": "api_key:read",
  "/settings/plugins": "plugin:read",
  "/settings/audit": "audit:read",
  "/settings/support": "org:read",
};
/** Pages with something for somebody who has no right to the whole of them. */
const A_PART: Readonly<Record<string, (r: MyRights) => boolean>> = {
  // the repairs they were given, or the form to report one
  "/maintenance": (r) =>
    r.own("maintenance:read") || (r.may("maintenance:create") && r.may("unit:read")),
};

/** Whether a page opens for them; any address of the console, with or without its question. */
export function opens(rights: MyRights, href: string): boolean {
  let path = href.split(/[?#]/)[0]!.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}(?=\/)/, "/*");
  while (path !== "" && !(path in NEEDS)) path = path.slice(0, path.lastIndexOf("/"));
  const right = NEEDS[path];
  return !right || rights.may(right) || (A_PART[path]?.(rights) ?? false);
}

/** The settings pages in their order; the section opens on the first that opens for them. */
export const SETTINGS = [
  "/settings/organization",
  "/settings/members",
  "/settings/billing",
  "/settings/integrations",
  "/settings/api",
  "/settings/plugins",
  "/settings/audit",
  "/settings/support",
] as const;

/** Where somebody starts: Today, or the page that their role is about. */
export function startPage(rights: MyRights): string {
  if (rights.may("report:read")) return "/";
  if (rights.own("turnover:read_own")) return "/cleaner";
  return opens(rights, "/maintenance") ? "/maintenance" : "/";
}

interface Section {
  item: { href: string; label: string };
  tabs: Array<{ href: string; label: string }>;
  firstTab?: string;
}

/**
 * The sections somebody can open, with the pages in them that they can open. A section whose own
 * page is closed to them starts on its first open one, and is called what that page is called
 * when nothing else is left in it.
 */
export function menuFor<S extends Section>(rights: MyRights, sections: readonly S[]): S[] {
  return sections.flatMap((s) => {
    const tabs = s.tabs.filter((t) => opens(rights, t.href));
    if (opens(rights, s.item.href)) return [{ ...s, tabs }];
    const [first, ...rest] = tabs;
    if (!first) return [];
    const item = { href: first.href, label: rest.length > 0 ? s.item.label : first.label };
    return [{ ...s, item, firstTab: first.label, tabs: rest }];
  });
}
