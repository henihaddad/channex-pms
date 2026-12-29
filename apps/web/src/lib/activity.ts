/** What the activity log can be narrowed to: the first half of an action's name, by area. */
export const AREAS = {
  reservations: ["booking", "booking_engine", "access_credential", "note", "guest"],
  prices: ["ari", "yield_rule", "rate_plan"],
  messages: ["message", "template", "automation", "review"],
  work: ["turnover", "checklist", "maintenance", "block", "unit"],
  money: ["folio", "charge", "payment", "invoice", "tax"],
  owners: ["owner", "agreement", "statement", "expense", "payout"],
  channels: ["channel", "channel_account"],
  places: ["property", "room_type", "group"],
  account: [
    "member",
    "role",
    "org",
    "api_key",
    "plugin",
    "webhook",
    "billing",
    "tenant",
    "impersonation",
    "export",
    "report",
    "audit",
  ],
} as const satisfies Record<string, readonly string[]>;
export type Area = keyof typeof AREAS;
export const isArea = (v: string | undefined): v is Area => v !== undefined && v in AREAS;

/** Rights that let somebody look, and nothing more. */
const LOOK = /:read(_own|_financial|_pii)?$/;
/** Seeing these is something to know about, whoever only looked. */
const TOLD = new Set(["access_credential:read", "booking:read_payment_instrument"]);
/** What is done with no more than the right to look: small things of one's own, a list taken along. */
const DONE_WITH_A_LOOK = [
  "alert",
  "budget",
  "guest_copy",
  "report_schedule",
  "saved_view",
  "mail_template",
  "transaction_list",
];
export const looks = { pattern: LOOK.source, told: [...TOLD], done: DONE_WITH_A_LOOK };

export function onlyLooked(action: string, kind: string): boolean {
  return LOOK.test(action) && !TOLD.has(action) && !DONE_WITH_A_LOOK.includes(kind);
}

/** The words for an entry, the closest first: `audit.what.<action>__<kind>`, then the action alone. */
export function activityKeys(action: string, kind: string): string[] {
  const plain = action.replace(/[:.]/g, "_");
  const family = action.split(":")[0]!;
  return [`${plain}__${kind}`, plain, `${family}_any`];
}
