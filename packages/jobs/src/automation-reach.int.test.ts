import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { DrizzleGuideRepository, listingWords, sql } from "@pms/db";
import { openTestHouse, type TestHouse } from "./house.fixtures.js";
import { runAutomation } from "./messaging.js";

/** Which stays a rule is about, and what a message does without (spec 09 §9.3, §9.5). */
let h: TestHouse;
beforeAll(async () => {
  h = await openTestHouse("automation-reach");
});
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  await h.query(sql`update automation_rule set enabled = false`);
  await h.newListing();
});
afterAll(() => h.close());

const send = () => runAutomation(h.messagingDeps(), h.ORG);
const told = async (bookingId: string) => (await h.messages(bookingId)).map((m) => m.body);

it("thanks everybody who books, however far away their stay is, and tells them of a cancellation", async () => {
  await h.rule({ trigger: "booking_confirmed", body: "Thank you, {{guest.first_name}}!" });
  await h.rule({ trigger: "booking_cancelled", body: "Your booking is cancelled." });
  const stay = await h.direct("2026-11-20", "2026-11-24");
  await send();
  expect(await told(stay)).toEqual(["Thank you, Marta!"]);
  await send();
  expect(await told(stay)).toHaveLength(1);
  h.clock.advance({ hours: 24 * 5 });
  await h.change(stay, {
    status: "cancelled",
    arrivalDate: "2026-11-20",
    departureDate: "2026-11-24",
  });
  await send();
  expect(await told(stay)).toEqual(["Thank you, Marta!", "Your booking is cancelled."]);
});

it("writes a month before the arrival and a week after the departure, when the rules say so", async () => {
  await h.rule({
    trigger: "before_arrival",
    offsetDays: -30,
    atLocalTime: "10:00",
    body: "One month to go",
  });
  await h.rule({
    trigger: "after_departure",
    offsetDays: 7,
    atLocalTime: "10:00",
    body: "How was it?",
  });
  const stay = await h.direct("2026-11-20", "2026-11-24");
  h.clock.set("2026-10-21T08:30:00Z");
  await send();
  expect(await told(stay)).toEqual([]);
  h.clock.set("2026-10-21T09:30:00Z");
  await send();
  expect(await told(stay)).toEqual(["One month to go"]);
  h.clock.set("2026-12-01T11:00:00Z");
  await send();
  expect(await told(stay)).toEqual(["One month to go", "How was it?"]);
});

it("asks on the first morning, and leaves out what nobody wrote down", async () => {
  // the rules of the test house are for the listing of the moment
  const ask = () =>
    h.rule({
      trigger: "after_arrival",
      offsetDays: 1,
      atLocalTime: "10:00",
      body: "Did you sleep well?\n\n[[The Wi-Fi is {{guide.wifi_name}}.]]\n\nEnjoy!",
    });
  await ask();
  const long = await h.direct("2026-10-10", "2026-10-13");
  const [asked] = await h
    .run((tx) => listingWords(tx))
    .then((l) => l.filter((x) => x.propertyId === h.at.propertyId));
  expect(asked).toMatchObject({ guides: [], doorCodes: true, property: { name: asked!.title } });
  await h.newListing();
  await ask();
  const short = await h.direct("2026-10-10", "2026-10-11");
  await h.newListing();
  await ask();
  await h.run((tx) =>
    new DrizzleGuideRepository(tx, h.ORG).save(
      h.at.propertyId,
      "en",
      { sections: [{ kind: "wifi", body: "", fields: { name: "loft" } }], published: true },
      null,
    ),
  );
  const guided = await h.direct("2026-10-10", "2026-10-12");
  h.clock.set("2026-10-11T09:05:00Z");
  await send();
  expect(await told(long)).toEqual(["Did you sleep well?\n\nEnjoy!"]);
  expect(await told(guided)).toEqual(["Did you sleep well?\n\nThe Wi-Fi is loft.\n\nEnjoy!"]);
  // they are packing
  expect(await told(short)).toEqual([]);
});
