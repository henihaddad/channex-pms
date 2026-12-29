import { Money, type CsvCell } from "@pms/core";
import type { GuestContact, GuestListRow } from "@pms/db";
import { guestAddress, type GuestAddress } from "@/lib/guest-address";
import { csvFile } from "@/server/csv";
import { guestsOf, searchReach } from "@/server/guests";
import { portfolioToday } from "@/server/portfolio-day";
import { withPermission } from "@/server/with-permission";

const yes = (it: boolean): string => (it ? "yes" : "no");

/**
 * The columns, in order. Somebody writes to these people from another program: an address that a
 * channel lent for a stay is named as one, because mail to it is lost afterwards.
 */
const COLUMNS: ReadonlyArray<
  readonly [head: string, cell: (g: GuestListRow, to: GuestContact | undefined) => CsvCell]
> = [
  ["name", (g) => g.name],
  ["email", (_, to) => to?.email],
  ["email lent by a channel", (g, to) => to?.email && yes(!g.hasEmail)],
  ["phone", (_, to) => to?.phone],
  ["country", (g) => g.country],
  ["language", (g) => g.language],
  ["stays", (g) => g.figures.stays],
  ["nights", (g) => g.figures.nights],
  ["to come", (g) => g.figures.toCome],
  ["first arrival", (g) => g.figures.first],
  ["latest arrival", (g) => g.figures.last],
  ["next arrival", (g) => g.figures.next],
  ["properties", (g) => g.properties.join("; ")],
  ["worth", (g) => g.figures.value.map(inWords).join("; ")],
  ["booked via", (g) => g.figures.channels.join("; ")],
  ["agreed to news", (g) => yes(g.news)],
  ["do not host again", (g) => yes(g.barred)],
  ["note", (g) => g.note],
];
/** What only somebody who may read how to reach a guest gets. */
const REACH: ReadonlySet<string> = new Set(["email", "email lent by a channel", "phone"]);

const inWords = (v: { currency: string; amountMinor: number }): string =>
  `${v.currency} ${Money.of(v.amountMinor, v.currency).toDecimalString()}`;

/**
 * The guest list as it is filtered on the page, as CSV: a list that leaves the console, so
 * `export:execute`. How to reach the guests is in it for whoever may read that (`booking:read_pii`,
 * never an operator inside a tenant). What was searched for may be a name: the log keeps only that
 * somebody took the list.
 */
export const GET = withPermission.route<GuestAddress>(
  "export:execute",
  {
    scope: "organization",
    input: (req) => guestAddress(Object.fromEntries(new URL(req.url).searchParams)),
    subject: () => ({ kind: "guest_list", id: "guests" }),
    redact: ["q"],
  },
  async (ctx, { pill, order, q }) => {
    const guests = await guestsOf(ctx);
    const today = await portfolioToday(ctx);
    const reach = searchReach(ctx, q);
    const all = await guests.all({ today, pill, order, q, ...reach });
    const to = reach.contacts ? await guests.contacts(all.map((g) => g.id)) : null;
    const columns = COLUMNS.filter(([head]) => to || !REACH.has(head));
    return csvFile(`guests-${today}`, [
      columns.map(([head]) => head),
      ...all.map((g) => columns.map(([, cell]) => cell(g, to?.get(g.id)))),
    ]);
  },
);
