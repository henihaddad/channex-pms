import { csvLine, Money } from "@pms/core";
import { DrizzleReservationRepository, type ReservationFilters } from "@pms/db";
import { portfolioToday } from "@/server/today";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";

/** RES-2: every list exportable under export:execute. CSV, no PII beyond the abbreviated guest name the list shows. */
export const GET = withPermission.route<ReservationFilters>(
  "export:execute",
  {
    scope: "organization",
    input: (req) =>
      Object.fromEntries(
        [...req.nextUrl.searchParams.entries()].filter(([k]) =>
          [
            "view",
            "dateType",
            "from",
            "to",
            "propertyId",
            "channel",
            "status",
            "mappingState",
            "q",
          ].includes(k),
        ),
      ) as ReservationFilters,
    subject: () => ({ kind: "export", id: "reservations" }),
  },
  async (ctx, filters) => {
    const c = await container();
    const today = (await portfolioToday(ctx)).toString();
    const { rows } = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, c.crypto).list(
      { ...filters, limit: 5000 },
      today,
    );
    const head = [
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
    ];
    const amount = (minor: number, currency: string) => Money.of(minor, currency).toDecimalString();
    const body = [
      head.join(","),
      ...rows.map((r) =>
        csvLine([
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
          amount(r.totalAmountMinor, r.currency),
          amount(r.balanceMinor, r.currency),
          r.unitNames,
          r.mappingState,
        ]),
      ),
    ].join("\n");
    return new Response(body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="reservations-${today}.csv"`,
      },
    });
  },
);
