import type { ReportPeriod } from "./periods.js";

/**
 * The report catalogue (spec 11 §11.3; personas: `portfolio_manager`, `finance`, `revenue_manager`,
 * `front_desk`). A report is a table whose cells say what they are, not how they read: an amount is
 * minor units with the currency of its row, a share is basis points, a day is ISO. A page, a
 * spreadsheet and a mail each write the same table their own way, in the reader's language
 * (`report-words`, `report-text`).
 */
export type CellKind =
  | "text"
  | "day"
  | "month"
  | "count"
  | "decimal"
  | "minutes"
  /** Minor units of the row's currency. */
  | "money"
  /** Basis points of a whole. */
  | "share"
  /** Basis points against what it was before, with a sign. */
  | "change"
  | "channel"
  /** ISO 3166-1 alpha-2. */
  | "country"
  /** A key of the report's own words: "estimated", "credit_note". */
  | "word";

export type Cell = string | number | null;

const COLUMNS = {
  adr: "money",
  adult_nights: "count",
  adults: "count",
  agrees: "word",
  all_revenue: "money",
  answers: "count",
  arrival: "day",
  arrival_time: "text",
  asked_for: "text",
  average_score: "decimal",
  budget: "money",
  cancellation_rate: "share",
  cancelled: "day",
  category: "word",
  change: "change",
  channel: "channel",
  child_nights: "count",
  children: "count",
  city_tax: "money",
  city_tax_channel: "money",
  city_tax_here: "money",
  commission: "money",
  commission_basis: "word",
  commission_share: "share",
  country: "country",
  currency: "text",
  day: "day",
  days_0: "count",
  days_1_3: "count",
  days_4_7: "count",
  days_8_14: "count",
  days_15_30: "count",
  days_31_60: "count",
  days_61: "count",
  days_before: "count",
  departure: "day",
  direct_share: "share",
  document: "word",
  event: "word",
  extras: "money",
  first_stay: "day",
  for_what: "text",
  given_back: "money",
  guest: "text",
  guest_nights: "count",
  guests: "count",
  invoice: "text",
  issued: "day",
  last_stay: "day",
  last_year_nights: "count",
  last_year_revenue: "money",
  median_days: "decimal",
  median_minutes: "minutes",
  method: "word",
  money_in: "money",
  money_out: "money",
  month: "month",
  movement: "word",
  net_adr: "money",
  net_due: "money",
  net_received: "money",
  net_revenue: "money",
  night_share: "share",
  nights: "count",
  nights_available: "count",
  nights_booked: "count",
  nights_sold: "count",
  occupancy: "share",
  owner: "text",
  payments: "count",
  pickup_7: "count",
  property: "text",
  received: "money",
  received_on: "day",
  reference: "text",
  report_revenue: "money",
  reservations: "count",
  revenue: "money",
  revenue_booked: "money",
  revenue_share: "share",
  reviews: "count",
  revpar: "money",
  room_type: "text",
  statement_revenue: "money",
  state: "word",
  stays: "count",
  times: "count",
  total: "money",
  trevpar: "money",
  unit: "text",
  value: "money",
  vat: "money",
  who: "text",
  withheld_tax: "money",
} as const satisfies Record<string, CellKind>;

export type ColumnKey = keyof typeof COLUMNS;
export const columnKind = (key: ColumnKey): CellKind => COLUMNS[key];

/** How long before arrival a reservation was made: the columns of "How far ahead guests book". */
export const BOOKING_WINDOWS = [
  { column: "days_0", from: null, to: 0 },
  { column: "days_1_3", from: 1, to: 3 },
  { column: "days_4_7", from: 4, to: 7 },
  { column: "days_8_14", from: 8, to: 14 },
  { column: "days_15_30", from: 15, to: 30 },
  { column: "days_31_60", from: 31, to: 60 },
  { column: "days_61", from: 61, to: null },
] as const satisfies ReadonlyArray<{ column: ColumnKey; from: number | null; to: number | null }>;

export const REPORT_GROUPS = ["commercial", "financial", "operational", "guest"] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];
export const CADENCES = ["daily", "weekly", "monthly"] as const;
export type Cadence = (typeof CADENCES)[number];
/** How often somebody wants a report of a group in their mail: arrivals each morning, invoices once a month. */
export const USUAL_CADENCE: Readonly<Record<ReportGroup, Cadence>> = {
  commercial: "weekly",
  financial: "monthly",
  operational: "daily",
  guest: "monthly",
};

export interface ReportDefinition {
  group: ReportGroup;
  /** Money that is nobody's business at the front desk needs its own permission (spec 02 §2.4). */
  permission: "report:read" | "report:read_financial";
  columns: readonly ColumnKey[];
  /** The columns that say most, for a mail read on a phone. */
  brief: readonly ColumnKey[];
  /** The periods it is asked for; the first one is what the page opens with. */
  periods: readonly ReportPeriod[];
  /** What a mail covers when it goes out every morning, on Mondays or on the 1st. */
  mailed: Readonly<Record<Cadence, ReportPeriod>>;
}

const BACK = [
  "last_7",
  "last_30",
  "last_90",
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
  "last_12_months",
] as const;
const AHEAD = ["next_7", "next_30", "next_90", "next_month"] as const;
/** The one it opens with, then the others in their usual order. */
const opensWith = (first: ReportPeriod, others: readonly ReportPeriod[]): ReportPeriod[] => [
  first,
  ...others.filter((p) => p !== first),
];

const WHAT_WAS = { daily: "yesterday", weekly: "last_week", monthly: "last_month" } as const;
const WHAT_COMES = { daily: "today", weekly: "next_7", monthly: "this_month" } as const;
const QUARTER_AHEAD = { daily: "next_90", weekly: "next_90", monthly: "next_90" } as const;
const YEAR = {
  daily: "last_12_months",
  weekly: "last_12_months",
  monthly: "last_12_months",
} as const;
const STAY_LISTS = opensWith("today", [
  "tomorrow",
  "next_7",
  "next_30",
  "yesterday",
  "last_7",
  "this_month",
  "last_month",
]);

const define = <K extends string>(
  reports: Record<K, ReportDefinition>,
): Readonly<Record<K, ReportDefinition>> => reports;

export const REPORTS = define({
  by_month: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "month",
      "nights_available",
      "nights_sold",
      "occupancy",
      "adr",
      "revpar",
      "revenue",
      "last_year_revenue",
      "change",
      "budget",
    ],
    brief: ["month", "occupancy", "adr", "revenue", "change", "budget"],
    periods: ["last_12_months", "this_year", "last_year", "next_90", "this_quarter"],
    mailed: YEAR,
  },
  production_by_day: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "day",
      "nights_available",
      "nights_sold",
      "occupancy",
      "adr",
      "revpar",
      "revenue",
      "all_revenue",
    ],
    brief: ["day", "nights_sold", "occupancy", "adr", "revenue"],
    periods: opensWith("this_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  kpi_summary: {
    group: "commercial",
    permission: "report:read",
    // fourteen do not fit beside each other: what a portfolio is steered by comes first
    columns: [
      "property",
      "occupancy",
      "adr",
      "revpar",
      "revenue",
      "last_year_revenue",
      "change",
      "budget",
      "nights_sold",
      "nights_available",
      "net_adr",
      "trevpar",
      "direct_share",
      "cancellation_rate",
    ],
    brief: ["property", "occupancy", "adr", "revpar", "revenue", "change", "budget"],
    periods: opensWith("this_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  room_types: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "property",
      "room_type",
      "nights_sold",
      "night_share",
      "adr",
      "revenue",
      "revenue_share",
    ],
    brief: ["property", "room_type", "nights_sold", "adr", "revenue"],
    periods: opensWith("this_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  channel_performance: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "channel",
      "reservations",
      "nights_sold",
      "night_share",
      "revenue",
      "revenue_share",
      "commission",
      "commission_share",
      "commission_basis",
      "net_revenue",
      "net_adr",
    ],
    brief: ["channel", "nights_sold", "revenue", "commission", "net_revenue"],
    periods: opensWith("last_30", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  pace_pickup: {
    group: "commercial",
    permission: "report:read",
    columns: ["month", "nights_booked", "revenue_booked", "pickup_7", "last_year_nights", "change"],
    brief: ["month", "nights_booked", "revenue_booked", "pickup_7", "change"],
    periods: ["next_90", "next_30", "this_month", "next_month", "this_quarter", "this_year"],
    mailed: QUARTER_AHEAD,
  },
  booking_window: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "channel",
      "reservations",
      "days_0",
      "days_1_3",
      "days_4_7",
      "days_8_14",
      "days_15_30",
      "days_31_60",
      "days_61",
      "median_days",
    ],
    brief: ["channel", "reservations", "median_days"],
    periods: opensWith("last_90", BACK),
    mailed: WHAT_WAS,
  },
  cancellations: {
    group: "commercial",
    permission: "report:read",
    columns: [
      "cancelled",
      "property",
      "channel",
      "reference",
      "arrival",
      "nights",
      "days_before",
      "value",
    ],
    brief: ["cancelled", "property", "channel", "arrival", "value"],
    periods: opensWith("last_30", BACK),
    mailed: WHAT_WAS,
  },
  daily_revenue: {
    group: "financial",
    permission: "report:read_financial",
    columns: ["day", "property", "revenue", "extras", "commission", "withheld_tax", "net_revenue"],
    brief: ["day", "property", "revenue", "extras", "net_revenue"],
    periods: opensWith("this_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  commission_reconciliation: {
    group: "financial",
    permission: "report:read_financial",
    columns: [
      "arrival",
      "property",
      "channel",
      "reference",
      "total",
      "commission",
      "commission_share",
      "commission_basis",
    ],
    brief: ["arrival", "property", "channel", "total", "commission"],
    periods: opensWith("last_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  payments_by_method: {
    group: "financial",
    permission: "report:read_financial",
    columns: ["method", "payments", "received", "given_back", "net_received"],
    brief: ["method", "received", "given_back", "net_received"],
    periods: opensWith("this_month", ["today", "yesterday", ...BACK]),
    mailed: WHAT_WAS,
  },
  transactions: {
    group: "financial",
    permission: "report:read_financial",
    columns: [
      "day",
      "movement",
      "who",
      "property",
      "reference",
      "category",
      "for_what",
      "method",
      "money_in",
      "money_out",
    ],
    brief: ["day", "movement", "who", "money_in", "money_out"],
    periods: opensWith("last_month", ["today", "yesterday", ...BACK]),
    mailed: WHAT_WAS,
  },
  city_tax: {
    group: "financial",
    permission: "report:read_financial",
    columns: [
      "property",
      "channel",
      "stays",
      "adults",
      "children",
      "adult_nights",
      "child_nights",
      "city_tax_here",
      "city_tax_channel",
    ],
    brief: ["property", "channel", "adult_nights", "city_tax_here", "city_tax_channel"],
    periods: opensWith("last_month", BACK),
    mailed: WHAT_WAS,
  },
  invoice_register: {
    group: "financial",
    permission: "report:read_financial",
    columns: [
      "invoice",
      "document",
      "issued",
      "property",
      "guest",
      "reference",
      "vat",
      "city_tax",
      "total",
    ],
    brief: ["invoice", "issued", "guest", "total"],
    periods: opensWith("last_month", BACK),
    mailed: WHAT_WAS,
  },
  owner_statement_register: {
    group: "financial",
    permission: "report:read_financial",
    columns: [
      "month",
      "owner",
      "property",
      "state",
      "statement_revenue",
      "report_revenue",
      "agrees",
      "net_due",
    ],
    brief: ["month", "owner", "property", "agrees", "net_due"],
    periods: opensWith("last_month", BACK),
    mailed: WHAT_WAS,
  },
  arrivals: {
    group: "operational",
    permission: "report:read",
    columns: [
      "arrival",
      "guest",
      "property",
      "unit",
      "guests",
      "nights",
      "departure",
      "arrival_time",
      "asked_for",
      "channel",
      "reference",
      "state",
    ],
    brief: ["arrival", "guest", "property", "unit", "guests", "nights", "arrival_time"],
    periods: STAY_LISTS,
    mailed: WHAT_COMES,
  },
  departures: {
    group: "operational",
    permission: "report:read",
    columns: [
      "departure",
      "guest",
      "property",
      "unit",
      "guests",
      "nights",
      "arrival",
      "channel",
      "reference",
      "state",
    ],
    brief: ["departure", "guest", "property", "unit", "guests"],
    periods: STAY_LISTS,
    mailed: WHAT_COMES,
  },
  in_house: {
    group: "operational",
    permission: "report:read",
    columns: [
      "guest",
      "property",
      "unit",
      "guests",
      "arrival",
      "departure",
      "nights",
      "channel",
      "reference",
      "state",
    ],
    brief: ["guest", "property", "unit", "guests", "departure"],
    periods: STAY_LISTS,
    mailed: WHAT_COMES,
  },
  sync_health_history: {
    group: "operational",
    permission: "report:read",
    columns: ["day", "property", "event", "times"],
    brief: ["day", "property", "event", "times"],
    periods: opensWith("last_30", BACK),
    mailed: WHAT_WAS,
  },
  unmapped_history: {
    group: "operational",
    permission: "report:read",
    columns: ["received_on", "property", "channel", "reference", "arrival", "state"],
    brief: ["received_on", "property", "channel", "arrival", "state"],
    periods: opensWith("last_30", BACK),
    mailed: WHAT_WAS,
  },
  guest_repeat: {
    group: "guest",
    permission: "report:read",
    columns: ["guest", "stays", "nights", "first_stay", "last_stay"],
    brief: ["guest", "stays", "nights", "last_stay"],
    periods: opensWith("last_12_months", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  guest_countries: {
    group: "guest",
    permission: "report:read",
    columns: ["country", "reservations", "guests", "guest_nights", "night_share"],
    brief: ["country", "guests", "guest_nights", "night_share"],
    periods: opensWith("last_month", [...BACK, ...AHEAD]),
    mailed: WHAT_WAS,
  },
  review_scores: {
    group: "guest",
    permission: "report:read",
    columns: ["month", "property", "channel", "reviews", "average_score"],
    brief: ["month", "property", "channel", "reviews", "average_score"],
    periods: opensWith("last_90", BACK),
    mailed: WHAT_WAS,
  },
  message_response: {
    group: "guest",
    permission: "report:read",
    columns: ["property", "channel", "answers", "median_minutes"],
    brief: ["property", "channel", "answers", "median_minutes"],
    periods: opensWith("last_30", BACK),
    mailed: WHAT_WAS,
  },
});

export type ReportKey = keyof typeof REPORTS;
export const REPORT_KEYS = Object.keys(REPORTS) as ReportKey[];
export const isReportKey = (value: unknown): value is ReportKey =>
  typeof value === "string" && Object.hasOwn(REPORTS, value);

/** The words a cell of the kind "word" may hold. */
export const REPORT_WORDS = [
  // how the commission is known
  "reported",
  "estimated",
  "partly_estimated",
  "not_known",
  // how money came
  "card",
  "cash",
  "bank_transfer",
  "ota_collected",
  "virtual_card",
  "by_processor",
  // what moved, and what an expense was for
  "payment",
  "refund",
  "expense",
  "owner_payout",
  "cleaning",
  "consumables",
  "maintenance",
  "linen",
  "other",
  // documents
  "invoice",
  "credit_note",
  // statements
  "draft",
  "approved",
  "sent",
  "paid",
  "yes",
  "no",
  "not_checked",
  "next_statement",
  // stays
  "expected",
  "checked_in",
  "checked_out",
  "no_show",
  "waiting",
  "solved",
  "cancelled",
  // what channels report (docs: Webhook Collection)
  "disconnect_channel",
  "disconnect_listing",
  "channel_removal_warning",
  "property_removal_warning",
  "credentials_invalid",
  "oauth_expired",
  "rate_error",
  "messages_app_missing",
  "readiness_regression",
  "drift",
  "sync_error",
  "sync_warning",
  "channel_removed",
  "other_event",
] as const;
export type ReportWord = (typeof REPORT_WORDS)[number];
export const isReportWord = (value: unknown): value is ReportWord =>
  (REPORT_WORDS as readonly unknown[]).includes(value);

/** What a row is about, so that a page can lead there. */
export interface RowSubject {
  kind: "reservation" | "property" | "statement";
  id: string;
}

export interface ReportRow {
  cells: Cell[];
  /** The currency of its amounts; null when it has none. */
  currency: string | null;
  about?: RowSubject;
}

export interface ReportTable {
  key: ReportKey;
  /** The definition's, and the currency in front when the rows hold more than one. */
  columns: ColumnKey[];
  rows: ReportRow[];
  /** One line per currency, because two currencies are never added. Empty where a sum says nothing. */
  totals: ReportRow[];
  /** Numbers about the whole list that no column adds up to. */
  facts: ReportFact[];
}

export const REPORT_FACTS = {
  guests: "count",
  returning_guests: "count",
  returning_share: "share",
  median_minutes: "minutes",
  average_score: "decimal",
} as const satisfies Record<string, CellKind>;
export type ReportFactKey = keyof typeof REPORT_FACTS;
export interface ReportFact {
  key: ReportFactKey;
  value: number | null;
}

/** Built row by row from named values, so that no runner has to keep a column order in its head. */
export type NamedRow = Partial<Record<ColumnKey, Cell>>;

/**
 * The table of a report. Rows in more than one currency get the currency as their first column, on
 * the page as in the file: without it two lines of one month could not be told apart.
 */
export function reportTable(
  key: ReportKey,
  parts: {
    rows: ReadonlyArray<{ values: NamedRow; currency?: string | null; about?: RowSubject }>;
    totals?: ReadonlyArray<{ values: NamedRow; currency?: string | null }>;
    facts?: ReportFact[];
  },
): ReportTable {
  const all = [...parts.rows, ...(parts.totals ?? [])];
  const currencies = new Set(all.map((r) => r.currency ?? null).filter((c) => c !== null));
  const own = REPORTS[key].columns;
  const columns: ColumnKey[] = currencies.size > 1 ? ["currency", ...own] : [...own];
  const line = (r: {
    values: NamedRow;
    currency?: string | null;
    about?: RowSubject;
  }): ReportRow => ({
    cells: columns.map((c) => (c === "currency" ? (r.currency ?? null) : (r.values[c] ?? null))),
    currency: r.currency ?? null,
    ...(r.about ? { about: r.about } : {}),
  });
  return {
    key,
    columns,
    rows: parts.rows.map(line),
    totals: (parts.totals ?? []).map(line),
    facts: parts.facts ?? [],
  };
}

export const hasMoney = (columns: readonly ColumnKey[]): boolean =>
  columns.some((c) => columnKind(c) === "money");
