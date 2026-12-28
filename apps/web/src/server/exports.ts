import { Money, type CsvCell } from "@pms/core";
import type { GuestContact, GuestListRow, ReservationRow } from "@pms/db";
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

const yes = (it: boolean): string => (it ? "yes" : "no");

/**
 * The guest list with how to reach them. Somebody writes to these people from another program: an
 * address that a channel lent for a stay is named as one, because mail to it is lost afterwards.
 */
export const guestRows = (
  guests: readonly GuestListRow[],
  contacts: ReadonlyMap<string, GuestContact>,
): Rows => [
  [
    "name",
    "email",
    "email lent by a channel",
    "phone",
    "country",
    "language",
    "stays",
    "nights",
    "to come",
    "first arrival",
    "latest arrival",
    "next arrival",
    "properties",
    "worth",
    "booked via",
    "agreed to news",
    "do not host again",
    "note",
  ],
  ...guests.map(({ figures: f, ...g }) => {
    const { email = null, phone = null } = contacts.get(g.id) ?? {};
    return [
      g.name,
      email,
      email && yes(!g.hasEmail),
      phone,
      g.country,
      g.language,
      f.stays,
      f.nights,
      f.toCome,
      f.first,
      f.last,
      f.next,
      g.properties.join("; "),
      f.value.map((v) => `${v.currency} ${amount(v.amountMinor, v.currency)}`).join("; "),
      f.channels.join("; "),
      yes(g.news),
      yes(g.barred),
      g.note,
    ];
  }),
];
