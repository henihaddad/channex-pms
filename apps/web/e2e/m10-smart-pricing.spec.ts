import { expect, test, type Page } from "@playwright/test";
import { samplePlaces, signUp } from "./sample";

/**
 * Smart pricing (spec 06 §6.5c): a revenue-minded host turns suggestions on, reads why a price is
 * what it is, uses one night and takes it back, uses a night from the calendar, and lets one place
 * run by itself only once it has a lowest price.
 */
const toastText = (page: Page) => page.getByTestId("toast");

test("suggestions explain themselves, apply and undo, and autopilot asks for a floor", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const orgId = await signUp(page, "Paulo", `pricing-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");

  await page.goto("/calendar/pricing");
  await page.getByTestId("pricing-start").click();
  await expect(page.getByTestId("pricing-waiting")).toContainText(/\d+ nights/, {
    timeout: 60_000,
  });

  await page.getByRole("link", { name: /Chiado Rooftop/ }).click();
  const chart = page.getByTestId("price-chart");
  await expect(chart).toBeVisible();
  const why = page.getByTestId("why-card");
  const apply = page.getByTestId("apply-night");

  await test.step("one night, with its reasons, applied and taken back", async () => {
    // the chart is read with the arrow keys as well as with the mouse
    await chart.focus();
    await expect(async () => {
      await page.keyboard.press("ArrowRight");
      await expect(apply).toBeVisible({ timeout: 100 });
    }).toPass({ timeout: 30_000 });
    // the base price, at least one reason, and the price they add up to
    expect(await why.getByRole("listitem").count()).toBeGreaterThan(2);
    await apply.click();
    await expect(toastText(page)).toBeVisible();
    await expect(why).toContainText("Price is right");
    await page.getByTestId("toast-action").click();
    await expect(apply).toBeVisible();
  });

  await test.step("autopilot needs a lowest price first", async () => {
    await page.getByRole("radio", { name: "Autopilot" }).check();
    await expect(page.getByTestId("pricing-problems")).toBeVisible();
    // saving it as it is changes nothing: the place would run by itself with no floor
    await page.getByTestId("save-pricing").click();
    await expect(page.getByTestId("save-pricing")).toBeEnabled();
    await expect(page.getByTestId("pricing-problems")).toBeVisible();
    await page.getByTestId("use-floor").click();
    await expect(page.getByTestId("pricing-problems")).toHaveCount(0);
    await page.getByTestId("save-pricing").click();
    // saved: nothing is left to save
    await expect(page.getByTestId("save-pricing")).toHaveCount(0);
    await page.goto("/calendar/pricing");
    await expect(
      page.getByTestId("pricing-place").filter({ hasText: "Chiado Rooftop" }),
    ).toContainText("Autopilot");
  });

  await test.step("the calendar shows the tips and uses one", async () => {
    await page.goto("/calendar?view=strip");
    await expect(page.locator("#main").getByTestId("grid-stats")).toContainText("loaded in", {
      timeout: 60_000,
    });
    const cell = page
      .locator("[data-cell]")
      .filter({ has: page.getByTestId("tip-mark") })
      .first();
    const name = await cell.getAttribute("data-cell");
    await cell.click();
    await expect(page.getByTestId("smart-night")).toBeVisible();
    await page.getByTestId("use-smart-price").click();
    await expect(page.getByTestId("calendar-toast")).toContainText("1 night");
    await expect(page.locator(`[data-cell="${name!}"]`).getByTestId("tip-mark")).toHaveCount(0);
    // the night remembers who set the price, and from what
    await expect(page.getByTestId("night-history")).toContainText("Paulo");
  });
});
