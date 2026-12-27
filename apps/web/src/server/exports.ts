import { Money, type CsvCell } from "@pms/core";
import type { GuestListRow, ReservationRow } from "@pms/db";
import type { TransactionRow } from "@pms/jobs";

/**
 * The lists of the console as rows for a spreadsheet (RES-2). Amounts are plain numbers with the
 * decimals their currency has, next to its code; nothing is formatted for one country.
 */
type Rows = Array<readonly CsvCell[]>;

const amount = (minor: number, currency: string): string =>
  Money.of(minor, currency).toDecimalString();

export const transactionRows = (rows: readonly TransactionRow[]): Rows => [
  ["date", "type", "method", "who", "property", "reference", "amount", "currency", "state"],
  ...rows.map((r) => [
    r.date,
    r.kind,
    r.method,
    r.party,
    r.propertyTitle,
    r.reference,
    amount(r.amountMinor, r.currency),
    r.currency,
    r.state,
  ]),
];

export const reservationRows = (rows: readonly ReservationRow[]): Rows => [
  [
    "id",
    "property",
    "guest",
    "channel",
    "reference",
    "status",
    "arrival",
    "departure",
    "nights",
    "currency",
    "total",
    "balance",
    "units",
    "mapping",
  ],
  ...rows.map((r) => [
    r.id,
    r.propertyTitle,
    r.guestName,
    r.otaName,
    r.otaReservationCode,
    r.status,
    r.arrivalDate,
    r.departureDate,
    r.nights,
    r.currency,
    amount(Number(r.totalAmountMinor), r.currency),
    amount(r.balanceMinor, r.currency),
    r.unitNames,
    r.mappingState,
  ]),
];

export const guestRow = (
  g: GuestListRow,
  pii: { email: string | null; phone: string | null } | null,
): readonly CsvCell[] => [
  g.name,
  pii?.email,
  pii?.phone,
  g.country,
  g.language,
  g.stays,
  g.properties.join("; "),
  g.value.map((v) => `${v.currency} ${amount(v.amountMinor, v.currency)}`).join("; "),
  g.channels.join("; "),
  g.consent ? "yes" : "no",
];
