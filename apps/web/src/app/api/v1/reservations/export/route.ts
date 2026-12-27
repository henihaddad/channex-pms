import { DrizzleReservationRepository, type ReservationFilters } from "@pms/db";
import { csvFile } from "@/server/csv";
import { reservationRows } from "@/server/exports";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";

const FILTERS = [
  "view",
  "dateType",
  "from",
  "to",
  "propertyId",
  "channel",
  "status",
  "mappingState",
  "q",
];

/** RES-2: every list exportable under export:execute. CSV, no PII beyond the abbreviated guest name the list shows. */
export const GET = withPermission.route<ReservationFilters>(
  "export:execute",
  {
    scope: "organization",
    input: (req) =>
      Object.fromEntries(
        [...req.nextUrl.searchParams.entries()].filter(([k]) => FILTERS.includes(k)),
      ) as ReservationFilters,
    subject: () => ({ kind: "export", id: "reservations" }),
  },
  async (ctx, filters) => {
    const c = await container();
    const today = c.clock.today("UTC").toString();
    const { rows } = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).list(
      { ...filters, limit: 5000 },
      today,
    );
    return csvFile(`reservations-${today}`, reservationRows(rows));
  },
);
