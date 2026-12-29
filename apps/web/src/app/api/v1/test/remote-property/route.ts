import { LocalDate } from "@pms/core";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/**
 * PMS_TEST_HOOKS=1 only: a flat in Lisbon on the fake channel manager that is not ours yet, with
 * the calendar another program has kept for it: one price, and some nights closed.
 */
export const POST = publicRoute("test_hook", async (req) => {
  const { fake } = await container();
  if (!testHooksEnabled() || !fake) throw notFound();
  const { title, rate, closed } = (await req.json()) as {
    title: string;
    rate: number;
    closed: string[];
  };
  const id = await fake.seedRemoteProperty({
    ...{ title, currency: "EUR", timezone: "Europe/Lisbon", settings: { state_length: 500 } },
    address: { city: "Lisboa", country: "PT" },
    roomTypes: [{ title, countOfRooms: 1, ratePlans: ["Standard"] }],
  });
  const meta = { dedupeKey: `seed:${id}`, requestId: "seed" };
  const { roomTypes, ratePlans } = await fake.importProperty({ id }, meta);
  const today = LocalDate.today("Europe/Lisbon");
  for (let n = 0; n < 500; n += 1) {
    const date = today.plusDays(n).toString();
    fake.driftAvailability(roomTypes[0]!.id, date, closed.includes(date) ? 0 : 1);
    fake.driftRestriction(ratePlans[0]!.id, date, { rate, minStay: 1 });
  }
  return Response.json({ propertyId: id }, { status: 201 });
});
