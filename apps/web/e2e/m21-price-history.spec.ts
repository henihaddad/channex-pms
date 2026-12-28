import { expect, test, type Page } from "@playwright/test";

/**
 * The price history of a night (spec 06 CAL-8): a revenue manager sees who or what changed a
 * price, puts an old one back with one press, takes that back again, and takes away a maximum
 * stay that was set by mistake (§6.4).
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rita");
  await page.getByLabel("Email").fill(`rita-h-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("History Co");
  await page.getByLabel("Web address").fill(`hist-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const plusDays = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

test("who changed a price, putting it back, and taking a maximum stay away", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 90, titles: ["Harbour Loft"], cities: ["Porto"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");

  const [first, second, third] = [plusDays(7), plusDays(8), plusDays(9)] as const;
  await page.goto(`/calendar?view=strip&from=${plusDays(5)}`);
  const cell = (d: string) => page.locator(`[data-cell$=":${d}"]`).first();
  await expect(cell(first)).toContainText("80");
  const key = (await cell(first).getAttribute("data-cell"))!;
  const planId = key.split(":")[0]!;

  // three nights in one press: a price and, by mistake, a maximum stay
  await cell(first).click();
  await cell(third).click({ modifiers: ["Shift"] });
  await page.getByTestId("panel-price").fill("130");
  await page.locator("#panel-max-stay").fill("7");
  await page.getByTestId("panel-save-price").click();
  await expect(cell(second)).toContainText("130");

  // H on a night says who it was, what it was, and that it was one change of three nights
  await page.keyboard.press("Escape");
  await cell(second).click();
  await page.keyboard.press("h");
  const history = page.getByTestId("night-history");
  await expect(history).toHaveAttribute("data-night", second);
  await expect(page.getByTestId("history-now")).toHaveText("€130");
  const changes = page.getByTestId("history-change");
  await expect(changes).toHaveCount(2);
  const priced = changes.filter({ hasText: "Price" });
  await expect(priced).toContainText("Changed by Rita");
  await expect(priced).toContainText("€80");
  await expect(priced).toContainText("One change of 3 nights");
  await expect(changes.filter({ hasText: "Maximum stay" })).toContainText("7 nights");

  // back to €80 with one press: it is an ordinary change, told in the history like any other
  await priced.getByTestId("put-back").click();
  await expect(page.getByTestId("history-now")).toHaveText("€80");
  await expect(changes).toHaveCount(3);
  await expect(changes.first()).toHaveAttribute("data-source", "put_back");
  await expect(changes.first().getByTestId("put-back")).toHaveText("Put €130 back");
  // the night beside it kept its price, and has a history of its own
  await page.getByTestId("history-after").click();
  await expect(history).toHaveAttribute("data-night", third);
  await expect(page.getByTestId("history-now")).toHaveText("€130");
  await expect(changes).toHaveCount(2);
  await page.getByTestId("history-close").click();
  await expect(history).toHaveCount(0);
  await expect(cell(second)).toContainText("80");
  await expect(cell(third)).toContainText("130");

  // and it can be undone like every other change
  await page.getByTestId("calendar-toast").getByRole("button", { name: /Undo/ }).click();
  await expect(cell(second)).toContainText("130");

  // an emptied maximum stay is no maximum any more, on every night of the selection
  await page.keyboard.press("Escape");
  await cell(first).click();
  await cell(third).click({ modifiers: ["Shift"] });
  await expect(page.locator("#panel-max-stay")).toHaveValue("7");
  await page.locator("#panel-max-stay").fill("");
  await page.getByTestId("panel-save-price").click();
  const property = async () => {
    const res = await page.request.get(`/api/v1/ari/grid?from=${first}&to=${third}`);
    return (
      (await res.json()) as {
        properties: Array<{
          id: string;
          roomTypes: Array<{
            ratePlans: Array<{ id: string; cells: Array<[string, { maxStay?: number }]> }>;
          }>;
        }>;
      }
    ).properties[0]!;
  };
  await expect
    .poll(async () =>
      (await property()).roomTypes[0]!.ratePlans.find((p) => p.id === planId)!.cells.map(
        (c) => c[1].maxStay,
      ),
    )
    .toEqual([0, 0, 0]);
  await page.getByTestId("panel-history").click();
  await expect(changes.first()).toContainText("no maximum");
  await page.getByTestId("history-close").click();

  // the host's assistant and scripts read the same story
  const { id: propertyId } = await property();
  const told = await page.request.get(
    `/api/v1/ari/history?propertyId=${propertyId}&night=${second}`,
  );
  expect(told.status()).toBe(200);
  const story = (await told.json()) as {
    priceNowMinor: number;
    changes: Array<{ who: string; changed: string[]; priceBeforeMinor?: number }>;
  };
  expect(story.priceNowMinor).toBe(13000);
  expect(story.changes[0]).toMatchObject({
    who: "Changed by Rita",
    changed: ["Maximum stay from 7 nights to no maximum"],
  });
  expect(story.changes.map((c) => c.who)).toContain("Put back by Rita");

  // on a phone: a tap on the night, then the link in the sheet
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/calendar?view=month&propertyId=${propertyId}&from=${second}`);
  await page.locator(`[data-day="${second}"]`).click();
  await page.getByTestId("month-history").click();
  await expect(page.getByTestId("history-now")).toHaveText("€130");
  await changes.filter({ hasText: "€80" }).last().getByTestId("put-back").click();
  await expect(page.getByTestId("history-now")).toHaveText("€80");
  await page.getByTestId("history-close").click();
  await expect(page.locator(`[data-day="${second}"]`)).toContainText("80");
  await expect(page.getByTestId("month-toast")).toBeVisible();
});

test("a click takes the night of that listing, and no other", async ({ page, request }) => {
  const orgId = await signUp(page, `c${Date.now().toString(36)}`);
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 14, days: 30 },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  await page.goto("/calendar?view=strip&days=14");
  const nights = page.locator(`[data-cell$=":${plusDays(3)}"]`);
  await expect(nights.nth(3)).toBeVisible();
  // the grid is longer than the window, and the page stands at its top
  await nights.nth(3).click();
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(1);
  await expect(nights.nth(3)).toHaveAttribute("aria-selected", "true");
});
