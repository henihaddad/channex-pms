import { expect, test, type Locator, type Page } from "@playwright/test";
import { lisbonDay, samplePlaces, signUp } from "./sample";
import { fillDate, pickOption } from "./ui";

/**
 * The room rack inside the calendar (spec 06 CAL-12, spec 08 §8.4 and §8.10): a hotel's front desk
 * moves a guest by dragging, trades two guests, keeps a room off sale, gives a waiting stay a room
 * and stretches a stay, each with an undo.
 */
const DAY = [1, 2, 3, 4, 5, 6].map((n) => lisbonDay(n));

const row = (page: Page, room: string): Locator =>
  page
    .locator('[data-row-kind="unit"]')
    .filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${room}\\b`) }) });
const bar = (page: Page, guest: string): Locator =>
  page.getByTestId("booking-bar").filter({ hasText: guest });
const night = (page: Page, room: string, date: string): Locator =>
  row(page, room).locator(`[data-room-night$=":${date}"]`);
const toast = (page: Page): Locator => page.getByTestId("calendar-toast");

async function book(
  page: Page,
  guest: string,
  room: string | null,
  from: string,
  to: string,
): Promise<void> {
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Casa do Largo" },
  );
  await expect(page.locator('select[name="roomTypeId"] option', { hasText: "Double" })).toHaveCount(
    1,
  );
  await pickOption(
    page,
    { locator: page.locator('select[name="roomTypeId"]') },
    { label: /Double/ },
  );
  await fillDate(page, "arrivalDate", from);
  await fillDate(page, "departureDate", to);
  if (room) {
    await expect(
      page.locator('select[name="unitId"] option', { hasText: new RegExp(`^${room}\\b`) }),
    ).toHaveCount(1);
    await pickOption(
      page,
      { locator: page.locator('select[name="unitId"]') },
      { label: new RegExp(`^${room}\\b`) },
    );
  }
  await page.getByLabel("Full name").fill(guest);
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
}

async function openCalendar(page: Page): Promise<void> {
  await page.goto("/calendar?view=strip");
  // while the page streams, its parts are in the document twice for a moment
  await expect(page.locator("#main").getByTestId("grid-stats")).toContainText("loaded in", {
    timeout: 60_000,
  });
  await pickOption(page, { testId: "calendar-filter" }, { label: "Casa do Largo" });
  await page.waitForURL(/propertyId=/);
  await expect(page.locator('[data-row-kind="property"]')).toHaveCount(1);
  await expect(row(page, "101")).toBeVisible();
}

/** Where it stands once it stands still: the rows make room for what is still being loaded. */
async function atRest(page: Page, what: Locator) {
  const place = async () => (await what.boundingBox())!;
  let at = await place();
  await expect(async () => {
    const before = at;
    await page.waitForTimeout(250);
    at = await place();
    expect(at).toEqual(before);
  }).toPass();
  return at;
}

/** Press, move in steps and let go: what a hand does, so the browser sees every move. */
async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const a = await atRest(page, from);
  await page.mouse.move(a.x + 14, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 20, a.y + a.height + 12, { steps: 4 });
  const b = await atRest(page, to);
  await page.mouse.move(a.x + 14, b.y + b.height / 2, { steps: 6 });
  await expect(page.getByTestId("drag-label")).toBeVisible();
  await page.mouse.up();
}

test("the front desk moves, trades, blocks, assigns and extends from the calendar", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Rita", `rooms-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");

  await book(page, "Ana Alves", "101", DAY[0]!, DAY[2]!);
  await book(page, "Bo Berg", "102", DAY[0]!, DAY[2]!);
  await book(page, "Cleo Cruz", null, DAY[0]!, DAY[1]!);

  await openCalendar(page);
  await expect(row(page, "101")).toContainText("Ana");
  await expect(row(page, "102")).toContainText("Bo");
  await expect(page.locator('[data-row-kind="waiting"]')).toContainText("Cleo");

  await test.step("a guest moves to a free room, and back", async () => {
    await drag(page, bar(page, "Ana"), row(page, "201"));
    await expect(row(page, "201")).toContainText("Ana");
    await expect(row(page, "101")).not.toContainText("Ana");
    await expect(toast(page)).toContainText("201");
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(row(page, "101")).toContainText("Ana");
    await expect(row(page, "201")).not.toContainText("Ana");
  });

  await test.step("two guests trade rooms", async () => {
    await drag(page, bar(page, "Ana"), row(page, "102"));
    await expect(row(page, "102")).toContainText("Ana");
    await expect(row(page, "101")).toContainText("Bo");
  });

  await test.step("a room is kept off sale, and refuses a guest until it is back", async () => {
    await night(page, "202", DAY[0]!).click();
    await expect(page.getByTestId("room-panel")).toBeVisible();
    await page.getByTestId("block-note").fill("Shower leaks");
    await page.getByTestId("block-room").click();
    await expect(row(page, "202").getByTestId("block-bar")).toBeVisible();
    await drag(page, bar(page, "Ana"), row(page, "202"));
    await expect(toast(page)).toBeVisible();
    await expect(row(page, "202")).not.toContainText("Ana");
    await expect(row(page, "102")).toContainText("Ana");
    await row(page, "202").getByTestId("block-bar").click();
    await expect(page.getByTestId("block-card")).toContainText("Shower leaks");
    await page.getByTestId("unblock-room").click();
    await expect(row(page, "202").getByTestId("block-bar")).toHaveCount(0);
  });

  await test.step("a stay with no room gets one", async () => {
    await page.getByTestId("assign-all").click();
    await expect(page.locator('[data-row-kind="waiting"]')).toHaveCount(0);
    await expect(bar(page, "Cleo")).toHaveCount(1);
  });

  await test.step("a stay is stretched by a night at the price of that night, and back", async () => {
    await bar(page, "Ana").hover();
    const grip = bar(page, "Ana").locator("xpath=..").getByTestId("stay-end");
    const g = (await grip.boundingBox())!;
    const one = (await night(page, "202", DAY[1]!).boundingBox())!.width;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + one / 2, g.y + g.height / 2, { steps: 4 });
    await page.mouse.move(g.x + g.width / 2 + one, g.y + g.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId("stay-dates")).toBeVisible();
    await expect(page.getByRole("radio", { name: /^New price/ })).toBeChecked();
    await expect(page.getByTestId("stay-difference")).toContainText("€");
    await page.getByTestId("stay-dates-save").click();
    await expect(page.getByTestId("stay-dates")).toHaveCount(0);
    await expect(toast(page)).toBeVisible();
    await bar(page, "Ana").click();
    await expect(page.getByTestId("stay-card")).toContainText("3 nights");
    await page.keyboard.press("Escape");
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(toast(page)).toContainText(/undone|back/i);
    await bar(page, "Ana").click();
    await expect(page.getByTestId("stay-card")).toContainText("2 nights");
  });
});
