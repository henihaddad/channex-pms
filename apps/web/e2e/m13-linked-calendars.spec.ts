import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { hydrated, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption } from "./ui";

/**
 * Calendars of sites that have no connection (spec 06 §6.7a). A guest over there closes nights here
 * and never opens one by mistake; the site gets a calendar of its own from us; and whoever is booked
 * twice through it is seen, typed in, or said to be one guest.
 */
interface Place {
  id: string;
  title: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}
interface Linked {
  saved: boolean;
  inShort?: string[];
  nights?: { firstNight: string; lastNight: string; there: string; here: string }[];
  link?: { id: string; ourAddress: string; doubleBooked: number };
}

const stampOf = (name: string) => `${name}-${Date.now().toString(36)}`;
const compact = (iso: string) => iso.replaceAll("-", "");

/** The sample's Alfama Loft, with nobody in it yet, and a site that sells it as well. */
async function loftOnVrbo(page: Page, request: APIRequestContext, orgId: string, stamp: string) {
  const r = await page.request.get("/api/v1/properties/inventory");
  const loft = ((await r.json()) as Place[]).find((p) => p.title === "Alfama Loft")!;
  const roomType = loft.roomTypes[0]!;
  const url = `https://www.vrbo.com/icalendar/${stamp}.ics`;
  const answers = async (answer: { text?: string; problem?: string }) => {
    const set = await request.post("/api/v1/test/calendar", { data: { url, ...answer } });
    expect(set.status()).toBe(201);
  };
  return {
    propertyId: loft.id,
    url,
    isDown: () => answers({ problem: "unreachable" }),
    /** What its calendar says from now on. */
    says: (...stays: [what: string, from: string, to: string][]) =>
      answers({
        text: [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          ...stays.flatMap(([what, from, to], i) => [
            "BEGIN:VEVENT",
            `UID:${stamp}-${String(i)}@vrbo.com`,
            `DTSTART;VALUE=DATE:${compact(from)}`,
            `DTEND;VALUE=DATE:${compact(to)}`,
            `SUMMARY:${what}`,
            "END:VEVENT",
          ]),
          "END:VCALENDAR",
        ].join("\r\n"),
      }),
    /** Ten minutes later. */
    isReadAgain: async () => {
      const drained = await request.post("/api/v1/test/drain", {
        data: { orgId, calendarsNow: true },
        timeout: 180_000,
      });
      expect(drained.ok()).toBe(true);
    },
    /** What is left to sell, night by night. */
    left: async (firstNight: string, lastNight: string): Promise<number[]> => {
      const q = new URLSearchParams({ propertyId: loft.id, firstNight, lastNight });
      const c = await page.request.get(`/api/v1/ari/calendar?${q.toString()}`);
      const { properties } = (await c.json()) as {
        properties: { roomTypes: { available: Record<string, number> }[] }[];
      };
      return Object.values(properties[0]!.roomTypes[0]!.available);
    },
    books: async (guestName: string, arrivalDate: string, departureDate: string) => {
      const booked = await page.request.post("/api/v1/reservations", {
        data: {
          propertyId: loft.id,
          roomTypeId: roomType.id,
          ratePlanId: roomType.ratePlans[0]!.id,
          arrivalDate,
          departureDate,
          adults: 2,
          guestName,
        },
      });
      expect(booked.status(), await booked.text()).toBe(201);
      await request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 });
      return ((await booked.json()) as { reservationId: string }).reservationId;
    },
    link: async (confirm: boolean): Promise<Linked> => {
      const l = await page.request.post("/api/v1/channels/calendars", {
        data: { propertyId: loft.id, address: url, confirm },
      });
      expect(l.status(), await l.text()).toBe(200);
      return (await l.json()) as Linked;
    },
    doubles: async () => {
      const d = await page.request.get("/api/v1/double-bookings");
      return ((await d.json()) as { doubleBookings: { nights: string[] }[] }).doubleBookings.map(
        (x) => x.nights,
      );
    },
  };
}

test("a site that only shares a calendar closes nights here, and never opens one by mistake", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = stampOf("linked");
  const orgId = await signUp(page, "Lena", stamp);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const loft = await loftOnVrbo(page, request, orgId, stamp);
  const [d20, d22, d23] = [lisbonDay(20), lisbonDay(22), lisbonDay(23)];
  await loft.says(["Reserved - Karim", d20, d23], ["Blocked", lisbonDay(30), lisbonDay(32)]);

  // the Channels page leads to it; the page for guests is not a calendar, and it says so
  await page.goto("/channels");
  await page.getByTestId("any-site").click();
  const address = page.getByTestId("calendar-address");
  await hydrated(page.getByTestId("look"));
  await pickOption(page, { testId: "link-listing" }, { label: "Alfama Loft" });
  await address.fill("https://www.vrbo.com/1234567ha");
  await page.getByTestId("look").click();
  await expect(page.getByTestId("link-address")).toContainText("not its calendar");

  // the real one: what it would do stands there before anything is saved
  await address.fill(loft.url);
  await page.getByTestId("look").click();
  const sums = page.getByTestId("link-sums");
  await expect(sums.locator('[data-sum="stays"]')).toHaveAttribute("data-n", "1");
  await expect(sums.locator('[data-sum="closed"]')).toHaveAttribute("data-n", "1");
  expect(await loft.left(d20, d23)).toEqual([1, 1, 1, 1]);
  await page.getByTestId("link-calendar").click();
  await expect(page).toHaveURL(/\/channels\/calendars\/[0-9a-f-]{36}\?new=1/);
  const theirs = page.getByTestId("to-site");
  await expect(theirs).toHaveAttribute("data-fetched", "never");
  expect(await loft.left(lisbonDay(19), d23)).toEqual([1, 0, 0, 0, 1]);
  expect(await loft.left(lisbonDay(30), lisbonDay(32))).toEqual([0, 0, 1]);

  // our calendar for that site has the guest who booked here, and not the site's own
  await loft.books("Nina Holm", lisbonDay(40), lisbonDay(42));
  const ours = new URL(await page.getByTestId("our-address").inputValue()).pathname;
  const feed = await (await request.get(ours)).text();
  expect(feed).toContain(`DTSTART;VALUE=DATE:${compact(lisbonDay(40))}`);
  expect(feed).not.toContain(`DTSTART;VALUE=DATE:${compact(d20)}`);
  expect(feed).not.toContain("Nina");
  await page.reload();
  await expect(theirs).toHaveAttribute("data-fetched", "fine");

  // nobody opens such nights by hand: they would close again with the next reading
  await page.goto("/operations/blocks");
  const blocks = page.getByTestId("blocks");
  await expect(blocks).toContainText("Closed on Vrbo");
  await expect(blocks.getByTestId("block-free")).toHaveCount(0);

  // the site is down, then it answers with an empty calendar: the nights stay closed
  await loft.isDown();
  await page.goto("/channels/calendars");
  const row = page.getByTestId("calendar-link");
  const standing = page.getByTestId("link-standing");
  await row.getByTestId("check-calendar").click();
  await expect(standing).toHaveAttribute("data-standing", "failing");
  await loft.says();
  await row.getByTestId("check-calendar").click();
  await expect(standing).toHaveAttribute("data-standing", "empty");
  expect(await loft.left(d20, d22)).toEqual([0, 0, 0]);
  await row.getByRole("link", { name: "Alfama Loft" }).click();
  await page.getByTestId("believe-empty").click();
  await expect(page.getByTestId("link-empty")).toHaveCount(0);
  await expect(standing).toHaveAttribute("data-standing", "fine");
  expect(await loft.left(d20, d22)).toEqual([1, 1, 1]);

  // the guest is in it again; without the link their nights are for sale, and it stays that way
  await loft.says(["Reserved - Karim", d20, d23]);
  await page.getByTestId("check-calendar").click();
  await expect(page.getByTestId("link-nights")).toContainText("Karim");
  expect(await loft.left(d20, d22)).toEqual([0, 0, 0]);
  await hydrated(page.getByTestId("remove-calendar"));
  await page.getByTestId("remove-calendar").click();
  await page.getByTestId("remove-calendar-confirm").click();
  await expect(page).toHaveURL(/\/channels\/calendars$/);
  await expect(row).toHaveCount(0);
  await loft.isReadAgain();
  expect(await loft.left(d20, d22)).toEqual([1, 1, 1]);
  expect((await request.get(ours)).status()).toBe(404);
});

test("a guest of that site is typed in once, and one who wants a taken bed is seen", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = stampOf("elsewhere");
  const orgId = await signUp(page, "Omar", stamp);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const loft = await loftOnVrbo(page, request, orgId, stamp);
  const [d5, d8] = [lisbonDay(5), lisbonDay(8)];
  await loft.says(["Reserved - Karim", d5, d8]);

  // through the API: asked what it would do it answers and saves nothing, told to it links
  const seen = await loft.link(false);
  expect(seen).toMatchObject({
    saved: false,
    nights: [{ firstNight: d5, lastNight: lisbonDay(7), there: "Reserved - Karim" }],
  });
  expect(seen.inShort).toEqual(["1 stay: its nights close here"]);
  expect(await loft.left(d5, d8)).toEqual([1, 1, 1, 1]);
  const { link } = await loft.link(true);
  expect(link).toMatchObject({ doubleBooked: 0 });
  expect(await loft.left(d5, d8)).toEqual([0, 0, 0, 1]);

  // on the calendar the site says no more than the nights: from there the guest gets a name
  await page.goto(`/calendar?view=strip&from=${lisbonDay(3)}`);
  await expect(main(page).getByTestId("grid-stats")).toContainText("loaded in", {
    timeout: 60_000,
  });
  await page.getByTestId("linked-bar").click();
  const card = page.getByTestId("linked-card");
  await expect(card).toContainText("Vrbo");
  await card.getByTestId("type-in").click();
  await expect(page).toHaveURL(/\/reservations\/new\?/);
  await expect(page.getByTestId("availability")).toHaveAttribute("data-state", "types_in");
  await page.getByLabel("Full name").fill("Karim Aziz");
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toContainText("Karim");
  await loft.isReadAgain();
  expect(await loft.doubles()).toEqual([]);
  expect(await loft.left(d5, d8)).toEqual([0, 0, 0, 1]);
  await page.goto(`/channels/calendars/${link!.id}`);
  const ranges = page.getByTestId("calendar-range");
  await expect(ranges).toContainText("The same stay as Karim");

  // somebody over there wants a night of a guest who booked here
  const nina = await loft.books("Nina Holm", lisbonDay(12), lisbonDay(14));
  await loft.says(["Reserved - Karim", d5, d8], ["Reserved - Sofia", lisbonDay(13), lisbonDay(16)]);
  await loft.isReadAgain();
  expect(await loft.doubles()).toEqual([[lisbonDay(13)]]);
  await page.goto("/");
  const alarm = page.locator('[data-testid="need"]').first();
  await expect(alarm).toHaveAttribute("data-need", "clash");
  await expect(alarm).toContainText("Nina");
  await expect(alarm).toContainText("Vrbo");

  // the way out shows both, and that only Vrbo can let its own guest go
  await page.goto(`/reservations/${nina}/move`);
  await expect(page.getByTestId("clash-elsewhere")).toContainText("Vrbo");
  // or they are one guest after all: then nobody is booked twice, until that is taken back
  await page.goto(`/channels/calendars/${link!.id}`);
  await page.getByTestId("same-guest").click();
  await expect(ranges.filter({ hasText: "The same stay as Nina" })).toHaveCount(1);
  expect(await loft.doubles()).toEqual([]);
  await page.getByTestId("not-same-guest").click();
  await expect(page.getByTestId("same-guest")).toBeVisible();
  expect(await loft.doubles()).toEqual([[lisbonDay(13)]]);
});
