import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * Nothing sold twice (spec 06 §6.7a and §6.7b, spec 08 §8.11a): calendars of sites without a
 * connection close nights here and never open one by mistake; a house sold whole and by the
 * floor is one house; and when two guests want the same bed, there is a way out.
 */
async function signUp(page: Page, name: string, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`${name}-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Once Co");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface Listing {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
}

/** An organization with these listings in Porto, and the few things every test here does. */
async function portfolio(page: Page, request: APIRequestContext, name: string, titles: string[]) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const orgId = await signUp(page, name, stamp);
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: titles.length, days: 90, titles, cities: titles.map(() => "Porto") },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async (calendarsNow = false) => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId, calendarsNow } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()) as { doubleBookings: { open: number; told: number } };
  };
  await drain();
  const homes = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
    title: string;
    roomTypes: { id: string; ratePlans: { id: string }[] }[];
  }[];
  const listing = (title: string): Listing => {
    const p = homes.find((h) => h.title === title)!;
    const room = p.roomTypes[0]!;
    return { propertyId: p.id, roomTypeId: room.id, ratePlanId: room.ratePlans[0]!.id };
  };
  const url = `https://www.vrbo.com/icalendar/${stamp}.ics`;
  return {
    orgId,
    drain,
    listing,
    url,
    /** What the other site's calendar says from now on. */
    says: async (answer: { stays?: [string, number, number][]; problem?: string }) => {
      const compact = (n: number) => day(n).replaceAll("-", "");
      const r = await request.post("/api/v1/test/calendar", {
        data: answer.problem
          ? { url, problem: answer.problem }
          : {
              url,
              text: [
                "BEGIN:VCALENDAR",
                "VERSION:2.0",
                ...(answer.stays ?? []).flatMap(([summary, from, to], i) => [
                  "BEGIN:VEVENT",
                  `UID:${stamp}-${String(i)}@vrbo.com`,
                  `DTSTART;VALUE=DATE:${compact(from)}`,
                  `DTEND;VALUE=DATE:${compact(to)}`,
                  `SUMMARY:${summary}`,
                  "END:VEVENT",
                ]),
                "END:VCALENDAR",
              ].join("\r\n"),
            },
      });
      expect(r.status()).toBe(201);
    },
    /** What is left to sell, one number per night. */
    left: async (title: string, from: number, to: number): Promise<number[]> => {
      const l = listing(title);
      const r = await page.request.get(
        `/api/v1/ari/calendar?firstNight=${day(from)}&lastNight=${day(to)}&propertyId=${l.propertyId}`,
      );
      const { properties } = (await r.json()) as {
        properties: { roomTypes: { available: Record<string, number> }[] }[];
      };
      const nights = properties[0]!.roomTypes[0]!.available;
      return Object.keys(nights)
        .sort((a, b) => a.localeCompare(b))
        .map((d) => nights[d]!);
    },
    book: async (title: string, guestName: string, from: number, to: number): Promise<string> => {
      const r = await page.request.post("/api/v1/reservations", {
        data: {
          ...listing(title),
          arrivalDate: day(from),
          departureDate: day(to),
          adults: 2,
          guestName,
          email: `${guestName.split(" ")[0]!.toLowerCase()}-${stamp}@example.com`,
        },
      });
      expect(r.status(), await r.text()).toBe(201);
      return ((await r.json()) as { reservationId: string }).reservationId;
    },
  };
}

test("a site that only shares a calendar closes nights here, and never opens one by mistake", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const co = await portfolio(page, request, "links", ["Harbour Loft", "Garden Flat"]);
  await co.says({
    stays: [
      ["Reserved - Karim", 20, 23],
      ["Blocked", 30, 32],
    ],
  });

  // the Channels page leads to it; a page for guests is not a calendar, and it says so
  await page.goto("/channels");
  await page.getByTestId("any-site").click();
  await pickOption(page, { testId: "link-listing" }, { label: "Harbour Loft" });
  await page.getByTestId("calendar-address").fill("https://www.vrbo.com/1234567ha");
  await page.getByTestId("look").click();
  await expect(page.getByTestId("link-address")).toContainText("not its calendar");
  // the real one: what it would do is shown before anything is saved
  await page.getByTestId("calendar-address").fill(co.url);
  await page.getByTestId("look").click();
  const sums = page.getByTestId("link-sums");
  await expect(sums.locator('[data-sum="stays"]')).toContainText("1 stay");
  await expect(sums.locator('[data-sum="closed"]')).toContainText("1 range");
  expect(await co.left("Harbour Loft", 20, 23)).toEqual([1, 1, 1, 1]);
  await page.getByTestId("link-calendar").click();
  await expect(page).toHaveURL(/\/channels\/calendars\/[0-9a-f-]+\?new=1/);
  await expect(page.getByTestId("to-site")).toHaveAttribute("data-fetched", "never");
  expect(await co.left("Harbour Loft", 19, 23)).toEqual([1, 0, 0, 0, 1]);
  expect(await co.left("Harbour Loft", 30, 32)).toEqual([0, 0, 1]);
  expect(await co.left("Garden Flat", 20, 22)).toEqual([1, 1, 1]);

  // our calendar for that site: its own guest is left out, a booking made here is in it
  await co.book("Harbour Loft", "Nina Holm", 40, 42);
  await co.drain();
  const ours = await page.getByTestId("our-address").inputValue();
  const feed = await (await request.get(new URL(ours).pathname)).text();
  expect(feed).toContain(`DTSTART;VALUE=DATE:${day(40).replaceAll("-", "")}`);
  expect(feed).not.toContain(`DTSTART;VALUE=DATE:${day(20).replaceAll("-", "")}`);
  await page.reload();
  await expect(page.getByTestId("to-site")).toHaveAttribute("data-fetched", "fine");

  // nobody opens such a night by hand: it would close again with the next reading
  await page.goto("/operations/blocks");
  await expect(page.getByTestId("blocks-elsewhere")).toBeVisible();
  await expect(page.getByTestId("remove-block")).toHaveCount(0);

  // the site is down, then it answers with an empty calendar: the nights stay closed
  await co.says({ problem: "unreachable" });
  await page.goto("/channels/calendars");
  const link = page.getByTestId("calendar-link");
  await link.getByTestId("check-calendar").click();
  await expect(link).toHaveAttribute("data-standing", "failing");
  expect(await co.left("Harbour Loft", 20, 22)).toEqual([0, 0, 0]);
  await co.says({ stays: [] });
  await link.getByTestId("check-calendar").click();
  await expect(link).toHaveAttribute("data-standing", "empty");
  expect(await co.left("Harbour Loft", 20, 22)).toEqual([0, 0, 0]);
  await link.getByRole("link", { name: "Harbour Loft" }).click();
  await page.getByTestId("believe-empty").click();
  await expect(page.getByTestId("link-empty")).toHaveCount(0);
  expect(await co.left("Harbour Loft", 20, 22)).toEqual([1, 1, 1]);

  // the guest is back in it; without the link the nights are for sale again, and it stays that way
  await co.says({ stays: [["Reserved - Karim", 20, 23]] });
  await page.getByTestId("check-calendar").click();
  await expect(page.getByTestId("link-nights")).toContainText("Karim");
  expect(await co.left("Harbour Loft", 20, 22)).toEqual([0, 0, 0]);
  await page.getByTestId("remove-calendar").click();
  await page.getByTestId("remove-calendar-confirm").click();
  await expect(page).toHaveURL(/\/channels\/calendars$/);
  await expect(page.getByTestId("calendar-link")).toHaveCount(0);
  await co.drain(true);
  await page.reload();
  await expect(page.getByTestId("calendar-link")).toHaveCount(0);
  expect(await co.left("Harbour Loft", 20, 22)).toEqual([1, 1, 1]);
  expect((await request.get(new URL(ours).pathname)).status()).toBe(404);
});

test("booked twice: another home is kept free, the letter waits for a person, and the stay moves without a fee", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const co = await portfolio(page, request, "twice", ["Harbour Loft", "Garden Flat"]);
  const nina = await co.book("Harbour Loft", "Nina Holm", 20, 23);
  await co.drain();
  // a guest on Vrbo wants two of Nina's nights
  await co.says({ stays: [["Reserved - Karim", 21, 24]] });
  const home = co.listing("Harbour Loft");
  const linked = await page.request.post("/api/v1/channels/calendars", {
    data: { propertyId: home.propertyId, address: co.url },
  });
  expect(linked.status(), await linked.text()).toBe(201);
  expect(await linked.json()).toMatchObject({ staysAhead: 1, doubleBooked: 1 });

  // it is the first thing on the front page
  await page.goto("/");
  const first = page.getByTestId("action-queue").getByRole("listitem").first();
  await expect(first).toContainText("Harbour Loft");
  await first.getByRole("link").last().click();
  await expect(page).toHaveURL(/\/reservations\/double-bookings/);
  const parties = page.getByTestId("double-party");
  await expect(parties).toHaveCount(2);
  await expect(page.locator('[data-testid="double-party"][data-last="true"]')).toContainText(
    "Karim",
  );
  // only Vrbo can reach that guest, so there is a letter to copy; it promises nothing yet
  await expect(page.getByTestId("letter")).toContainText("other dates");

  // the host would rather move Nina: another home is kept free before anybody writes to her
  await page.getByTestId("move-instead").click();
  const free = page.getByTestId("free-home");
  await expect(free).toHaveCount(1);
  await expect(free).toContainText("Garden Flat");
  await free.getByTestId("keep-free").click();
  await expect(page.getByTestId("kept-home")).toContainText("Garden Flat is kept free");
  expect(await co.left("Garden Flat", 19, 23)).toEqual([1, 0, 0, 0, 1]);
  await page.getByTestId("write-to-guest").click();
  await expect(page.getByTestId("letter-note")).toContainText("Garden Flat");
  await expect(page.getByTestId("guest-body")).toHaveValue(/Garden Flat/);
  await expect(page.getByTestId("guest-body")).toHaveValue(/Nina/);
  const thread = new URL(page.url()).searchParams.get("thread")!;
  const said = (await (await page.request.get(`/api/v1/conversations/${thread}`)).json()) as {
    messages: unknown[];
  };
  expect(said.messages).toEqual([]);

  // she agrees: the same nights and the same money in the other home, then the stay here ends
  await page.goto("/reservations/double-bookings");
  await page.getByTestId("book-there").click();
  await expect(page.getByTestId("kept-for")).toBeVisible();
  await expect(page.getByTestId("staff-booking-form")).toContainText("Garden Flat");
  await expect(page.locator("#field-total")).toHaveValue(/^240/);
  await page.getByTestId("create-booking").click();
  await expect(page).toHaveURL(/\/reservations\/double-bookings/);
  await expect(page.getByTestId("way-moved")).toContainText("Garden Flat");
  await page.getByTestId("end-here").click();
  await page.getByTestId("end-here-confirm").click();
  await expect(page.getByTestId("no-double-bookings")).toBeVisible();
  await co.drain();
  const old = (await (await page.request.get(`/api/v1/reservations/${nina}`)).json()) as {
    status: string;
  };
  expect(old.status).toBe("cancelled");
  // Nina sleeps in the other home, Karim here, and the night only she had is for sale again
  expect(await co.left("Garden Flat", 19, 23)).toEqual([1, 0, 0, 0, 1]);
  expect(await co.left("Harbour Loft", 20, 24)).toEqual([1, 0, 0, 0, 1]);
  await page.goto(`/reservations/${nina}`);
  await expect(page.getByRole("main")).not.toContainText("Cancellation fee");
});

test("a house sold whole and by the floor is one house", async ({ page, request }) => {
  test.setTimeout(240_000);
  const co = await portfolio(page, request, "whole", ["Cliff Villa", "Upper Floor", "Garden Flat"]);
  await co.book("Cliff Villa", "Ana Silva", 20, 23);
  await co.drain();

  // the page says what would close before it is saved
  await page.goto("/properties/combined");
  await page.getByTestId("add-combined").first().click();
  await pickOption(page, { testId: "whole" }, { label: "Cliff Villa" });
  await page
    .locator(`[data-testid="part"][data-listing="${co.listing("Upper Floor").roomTypeId}"]`)
    .click();
  await expect(page.getByTestId("preview-closes")).toContainText("Upper Floor: 3 nights close");
  expect(await co.left("Upper Floor", 20, 22)).toEqual([1, 1, 1]);
  await page.getByTestId("save-combined").click();
  await expect(page.getByTestId("combined-listing")).toContainText("Upper Floor");
  expect(await co.left("Upper Floor", 19, 23)).toEqual([1, 0, 0, 0, 1]);

  // a stay on the floor takes the house, and nothing else
  await co.book("Upper Floor", "Ben Lima", 30, 32);
  await co.drain();
  expect(await co.left("Cliff Villa", 29, 32)).toEqual([1, 0, 0, 1]);
  expect(await co.left("Garden Flat", 29, 32)).toEqual([1, 1, 1, 1]);
  const clash = await page.request.post("/api/v1/reservations", {
    data: {
      ...co.listing("Cliff Villa"),
      arrivalDate: day(31),
      departureDate: day(34),
      adults: 2,
      guestName: "Cleo Marsh",
      email: "cleo@example.com",
    },
  });
  expect(clash.status()).toBe(422);

  // the calendar says why the nights are gone
  await page.goto(`/calendar?from=${day(19)}`);
  await expect(page.getByText("Upper Floor is taken").first()).toBeVisible();

  // taken apart, only what the other listing took opens again
  await page.goto("/properties/combined");
  await page.getByTestId("combined-listing").getByRole("link").first().click();
  await page.getByTestId("take-apart").click();
  await page.getByTestId("take-apart-confirm").click();
  await expect(page).toHaveURL(/\/properties\/combined$/);
  await expect(page.getByTestId("combined-listing")).toHaveCount(0);
  expect(await co.left("Cliff Villa", 20, 23)).toEqual([0, 0, 0, 1]);
  expect(await co.left("Cliff Villa", 29, 32)).toEqual([1, 1, 1, 1]);
  expect(await co.left("Upper Floor", 20, 22)).toEqual([1, 1, 1]);
  expect(await co.left("Upper Floor", 30, 31)).toEqual([0, 0]);
});
