import { expect, test, type Page } from "@playwright/test";

/**
 * Opportunities (spec 11 §11.8): two free nights between two stays are shorter than the
 * minimum stay. The home page says so and what they are worth, one button opens them on the
 * calendar, it can be taken back, and bookings on them afterwards are counted.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rita");
  await page.getByLabel("Email").fill(`opp-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Gap Co");
  await page.getByLabel("Web address").fill(`gap-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("nights nobody can book are found, valued, opened, taken back, and their bookings counted", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 2, days: 200, titles: ["Harbour Loft", "Garden Studio"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const inventory = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
    title: string;
    roomTypes: { id: string; ratePlans: { id: string }[] }[];
  }[];
  const stay = async (
    p: (typeof inventory)[number],
    from: number,
    to: number,
    guestName: string,
  ) => {
    const r = await page.request.post("/api/v1/reservations", {
      data: {
        propertyId: p.id,
        roomTypeId: p.roomTypes[0]!.id,
        ratePlanId: p.roomTypes[0]!.ratePlans[0]!.id,
        arrivalDate: day(from),
        departureDate: day(to),
        adults: 2,
        guestName,
      },
    });
    expect(r.status(), await r.text()).toBe(201);
  };
  for (const p of inventory) {
    await stay(p, 10, 13, "Ana Costa");
    await stay(p, 15, 18, "Ben Lima");
    const min = await page.request.put("/api/v1/ari/min-stay", {
      data: { propertyId: p.id, firstNight: day(0), lastNight: day(60), minStay: 3 },
    });
    expect(min.ok(), await min.text()).toBe(true);
  }

  // the home page says it in one line, with the money and the button
  await page.goto("/");
  const home = page.getByTestId("opportunity-home").getByTestId("opportunity-blocked_nights");
  await expect(home).toContainText("Open 4 nights nobody can book");
  await expect(home).toContainText("€330 at today’s prices");

  // the page: leave one gap out, and the button and the money follow
  await page.goto("/opportunities");
  const card = page.getByTestId("opportunity-blocked_nights");
  await expect(card.getByTestId("opportunity-line")).toHaveCount(2);
  await expect(card).toContainText("2 free nights in gaps shorter than the 3-night minimum");
  await card.getByTestId("gap").first().click();
  await expect(card.getByTestId("fix-blocked_nights")).toHaveText("Open 2 nights");
  await card.getByTestId("gap").first().click();
  await expect(card.getByTestId("opportunity-value")).toHaveText("€330");
  await card.getByTestId("fix-blocked_nights").click();
  const note = page.getByTestId("opportunity-note");
  await expect(note).toContainText("4 nights can be booked now");
  await expect(note).toBeFocused();
  await expect(card).toHaveCount(0);

  // the calendar has it, and only on those nights
  const minStay = async (p: { id: string }) => {
    const q = `propertyId=${p.id}&firstNight=${day(12)}&lastNight=${day(18)}`;
    const text = await (await page.request.get(`/api/v1/ari/calendar?${q}`)).text();
    return [...text.matchAll(/"minStay":(\d+)/g)].map((m) => Number(m[1]));
  };
  expect(await minStay(inventory[0]!)).toEqual([3, 2, 2, 3, 3, 3, 3]);

  // take it back: both listings, and both lines return
  await note.getByRole("button", { name: "Undo" }).click();
  await expect(note).toContainText("Everything is back the way it was");
  await expect(card.getByTestId("opportunity-line")).toHaveCount(2);
  expect(await minStay(inventory[1]!)).toEqual([3, 3, 3, 3, 3, 3, 3]);

  // the host's assistant sees the same line and makes the same fix
  const list = (await (
    await page.request.get("/api/v1/opportunities?kind=blocked_nights")
  ).json()) as {
    total: number;
    opportunities: { key: string; propertyId: string; listing: string; canApply: boolean }[];
  };
  expect(list.total).toBe(2);
  const loft = list.opportunities.find((o) => o.listing === "Harbour Loft")!;
  expect(loft.canApply).toBe(true);
  const applied = await page.request.post("/api/v1/opportunities/apply", {
    data: { propertyId: loft.propertyId, keys: [loft.key] },
  });
  expect(await applied.json()).toMatchObject({ fixed: 1, nightsChanged: 2, alreadyGone: 0 });

  // a guest books the nights it opened: that is the result, and only that
  await stay(
    inventory.find((p) => p.id === loft.propertyId)!,
    13,
    15,
    "Cara Dias",
  );
  await page.goto("/opportunities");
  const done = page.getByTestId("opportunities-done");
  await expect(done.getByTestId("fixed-row").first()).toContainText("2 nights booked since: €160");
  await expect(done).toContainText("€160 booked on nights you opened");
  await expect(done.getByTestId("fixed-row").nth(1)).toContainText("Undone");

  // not now, never, and back again
  await expect(card.getByTestId("opportunity-line")).toHaveCount(1);
  await card.getByTestId("not-now").click();
  await expect(note).toContainText("Put aside for a week");
  await expect(card).toHaveCount(0);
  await note.getByRole("button", { name: "Never show it again" }).click();
  await expect(note).toContainText("It will not come back");
  const aside = page.getByTestId("opportunities-aside");
  await expect(aside).toContainText("For good");
  await aside.getByRole("button", { name: "Show again" }).first().click();
  await expect(card.getByTestId("opportunity-line")).toHaveCount(1);
});
