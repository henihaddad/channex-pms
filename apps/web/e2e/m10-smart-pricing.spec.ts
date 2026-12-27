import { expect, test, type Page } from "@playwright/test";

/**
 * Smart pricing (spec 06 §6.5): a revenue manager sets up a portfolio in one step, sees why
 * every price is what it is, applies the suggestions and takes them back, hands one listing
 * over to run by itself, and a price typed by hand is left alone.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rita");
  await page.getByLabel("Email").fill(`rita-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Revenue Co");
  await page.getByLabel("Web address").fill(`rev-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
/** "−€8.47" → -847 */
const minor = (text: string) =>
  Math.round(Number(/[\d.]+/.exec(text.replaceAll(",", ""))![0]) * 100) *
  (/^[−-]/.test(text) ? -1 : 1);

test("suggest, explain, apply, undo, automatic, and a hand-typed price is kept", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: {
      orgId,
      count: 2,
      days: 400,
      titles: ["Harbour Loft", "Garden Studio"],
      cities: ["Porto", "Porto"],
      weekendUpliftMinor: 2000,
    },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");

  // one step sets up every listing, as suggestions only
  await page.goto("/calendar/smart-pricing");
  await page.getByTestId("set-up-smart-pricing").click();
  await expect(page.getByTestId("smart-pricing-listing")).toHaveCount(2);
  await expect(page.getByTestId("smart-pricing-listing").first()).toContainText("Suggest");

  // the studio: raising the base price shows its effect before anything is saved
  await page.getByRole("link", { name: "Harbour Loft" }).click();
  await expect(page.getByTestId("smart-pricing-studio")).toBeVisible();
  await expect(page.getByTestId("save-bar")).toHaveCount(0);
  await page.getByTestId("price-max").fill("400");
  await page.getByTestId("price-base").fill("150");
  await expect(page.getByTestId("save-bar")).toBeVisible();
  await expect(page.getByTestId("price-change").first()).toBeVisible();

  // every price is the sum of its lines
  const lines = await page.getByTestId("why-price").locator("[data-factor] dd").allTextContents();
  expect(lines.length).toBeGreaterThan(1);
  const total = (await page.getByTestId("why-total").textContent())!;
  expect(lines.reduce((sum, l) => sum + minor(l), 0)).toBe(minor(total));

  // apply all, then take them all back
  await page.getByTestId("apply-prices").click();
  await expect(page.getByTestId("smart-pricing-note")).toContainText(/\d+ nights changed/);
  await expect(page.getByTestId("price-change")).toHaveCount(0);
  await page.getByTestId("undo-run").click();
  await expect(page.getByTestId("smart-pricing-note")).toContainText("back to the price before");
  await expect(page.getByTestId("price-change").first()).toBeVisible();

  // the host's assistant and scripts see the same suggestions, the same sum, and can undo too
  const list = await page.request.get("/api/v1/pricing/suggestions?days=90&limit=5");
  expect(list.status()).toBe(200);
  const { listings } = (await list.json()) as {
    listings: Array<{
      propertyId: string;
      ratePlanId: string;
      listing: string;
      nights: Array<{ night: string; smartPriceMinor: number; reason: string }>;
    }>;
  };
  const harbour = listings.find((l) => l.listing === "Harbour Loft")!;
  expect(harbour.nights).toHaveLength(5);
  const [first] = harbour.nights;
  expect(first!.reason.length).toBeGreaterThan(3);
  const explained = (await (
    await page.request.get(
      `/api/v1/pricing/explain?propertyId=${harbour.propertyId}&night=${first!.night}`,
    )
  ).json()) as { smartPriceMinor: number; sum: Array<{ amountMinor: number }> };
  expect(explained.smartPriceMinor).toBe(first!.smartPriceMinor);
  expect(explained.sum.reduce((a, f) => a + f.amountMinor, 0)).toBe(first!.smartPriceMinor);
  const applied = await page.request.post("/api/v1/pricing/suggestions/apply", {
    data: { propertyId: harbour.propertyId, nights: [first!.night] },
  });
  expect(await applied.json()).toMatchObject({ listings: [{ nightsChanged: 1 }] });
  await page.reload();

  // automatic: the prices go in by themselves, now and after every booking
  await page.getByTestId("mode-automatic").check();
  await page.getByTestId("save-smart-pricing").click();
  await expect(page.getByTestId("smart-pricing-note")).toContainText(
    /Smart pricing is running\. \d+ nights/,
  );
  await expect(page.getByTestId("price-change")).toHaveCount(0);

  // a price typed by hand wins until it is handed back
  await page.getByRole("button", { name: "Set my own price" }).click();
  await page.getByTestId("own-price").fill("222");
  await page.getByTestId("save-own-price").click();
  await expect(page.getByTestId("smart-pricing-note")).toContainText("€222");
  const drained = (await (
    await request.post("/api/v1/test/drain", { data: { orgId } })
  ).json()) as { smartPricing: { changed: number }[] };
  expect(drained.smartPricing.length).toBeGreaterThan(0);
  await page.reload();
  await expect(page.getByTestId("smart-pricing-studio")).toBeVisible();
  await expect(page.getByTestId("why-card")).toContainText("You set €222 by hand");

  // the overview runs several listings at once
  await page.goto("/calendar/smart-pricing");
  await page.getByRole("checkbox", { name: "Choose every listing" }).check();
  await page.getByTestId("bulk-off").click();
  await expect(page.getByTestId("smart-pricing-note")).toContainText("2 listings changed");
  await expect(page.getByTestId("smart-pricing-listing").first()).toContainText("Off");
});
