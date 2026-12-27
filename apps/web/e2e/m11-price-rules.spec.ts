import { expect, test, type Page } from "@playwright/test";

/**
 * Price rules (spec 06 §6.5): a host turns a ready-made rule into prices, sees why every night
 * costs what it costs, keeps one price for themselves and takes a whole run back.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rui");
  await page.getByLabel("Email").fill(`rui-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Harbour Stays");
  await page.getByLabel("Web address").fill(`harbour-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** The first Friday at least a week away: on the calendar's first screen, and not tonight. */
function friday(): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 7);
  while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}
const cell = (page: Page, listing: string, night: string) =>
  page
    .getByRole("gridcell", { name: new RegExp(`^${listing} `) })
    .and(page.locator(`[data-cell$=":${night}"]`));

test("a ready-made rule becomes prices with a reason, and every step can be taken back", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 2, days: 120, titles: ["Harbour Loft", "Old Mill"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const fri = friday();
  const night = iso(fri);

  // from a card to a live preview in one press, and to a saved rule in two
  await page.goto("/calendar/rules");
  await page.getByTestId("template-weekend").click();
  await expect(page.getByTestId("rule-preview")).toContainText("Harbour Loft");
  await expect(page.getByTestId("price-chart").first()).toBeVisible();
  await page.getByTestId("save-rule").click();
  await expect(page.getByTestId("rules-notice")).toBeVisible();
  await expect(page.getByTestId("rule-row")).toHaveCount(1);

  // suggest: the numbers wait, nothing is on sale yet
  const loft = page.getByTestId("listing-row").filter({ hasText: "Harbour Loft" });
  await loft.getByTestId("mode-suggest").click();
  await expect(loft.getByTestId("mode-suggest")).toHaveAttribute("aria-pressed", "true");
  await loft.getByRole("link", { name: "Harbour Loft" }).click();
  const changes = page.getByTestId("rule-changes");
  await expect(changes).toContainText("Weekends");
  const [before] = /\d+/.exec((await changes.getByRole("heading").textContent()) ?? "") ?? ["0"];

  // one stretch of nights is not for the rules; the rest goes on sale
  await page.getByTestId("change-reason").first().locator("summary").click();
  const line = page.getByTestId("change-line").last();
  await expect(line).toContainText("€80 → €90");
  await line.getByTestId("keep-mine").click();
  await expect(changes.getByRole("heading")).not.toContainText(before!);
  await page.getByTestId("apply-prices").click();
  await expect(page.getByTestId("rules-notice")).toBeVisible();
  await expect(page.getByTestId("undo-run")).toHaveCount(1);

  // the calendar carries the reason, in words, on the night itself: €80 + 12% = €90
  await page.goto("/calendar");
  const loftFriday = cell(page, "Harbour Loft", night);
  await expect(loftFriday).toContainText("90");
  await expect(loftFriday).toHaveAccessibleName(/raised by price rules/i);
  await expect(cell(page, "Old Mill", night)).toHaveAccessibleName(/€85/);

  // a price typed by hand wins, and K keeps it from the rules for good
  await loftFriday.click();
  await expect(page.getByTestId("why-panel")).toContainText("+12%");
  await page.getByTestId("panel-price").fill("101");
  await page.getByTestId("panel-save-price").click();
  await expect(loftFriday).toContainText("101");
  await page.goto("/calendar/rules");
  await loft.getByTestId("mode-auto").click();
  await expect(loft.getByTestId("mode-auto")).toHaveAttribute("aria-pressed", "true");
  await request.post("/api/v1/test/drain", { data: { orgId } });
  await page.goto("/calendar");
  await expect(loftFriday).toContainText("101");
  await loftFriday.click();
  await page.keyboard.press("k");
  await expect(page.getByTestId("calendar-toast")).toBeVisible();
  await expect(loftFriday).toHaveAccessibleName(/kept/i);

  // switching off with "restore" gives every other night its own price back
  await page.goto("/calendar/rules");
  await loft.getByTestId("mode-off").click();
  await page.getByRole("dialog").getByTestId("mode-off-confirm").click();
  await expect(loft.getByTestId("mode-off")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/calendar");
  const saturday = new Date(fri);
  saturday.setUTCDate(saturday.getUTCDate() + 1);
  await expect(cell(page, "Harbour Loft", iso(saturday))).toContainText("80");
  await expect(loftFriday).toContainText("101");
});
