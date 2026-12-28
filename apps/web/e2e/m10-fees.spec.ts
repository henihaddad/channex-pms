import { expect, test, type Page } from "@playwright/test";
import { hydrated, samplePlaces, signUp } from "./sample";

/**
 * Fees and discounts (spec 10 §10.2b) for the owner-operator who has the same cleaning fee typed
 * in three places: a listing brings its fees along from Airbnb, a change here is worked out on an
 * example, sent to Airbnb, copied to other places and taken back. And what a channel adds to the
 * price (spec 06 §6.6): asked for here, taken by Airbnb, then shown on the calendar's nights.
 */
const place = (page: Page, name: string) => page.getByTestId("fee-place").filter({ hasText: name });
const editor = (page: Page) => page.getByTestId("charges-editor");
const fee = (page: Page, id: string) => editor(page).locator(`[data-fee="${id}"]`);

test("one place for fees: brought from Airbnb, changed here, the same there, and for other places", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  const orgId = await signUp(page, "Rita", `fees-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId }, timeout: 120_000 });

  // the host's Airbnb listings come in with what they charge
  await page.goto("/channels");
  await page.getByTestId("connect-airbnb").click();
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/channels\/[0-9a-f-]+$/);
  await page.getByTestId("import-listings").click();
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-done")).toContainText("New properties: 2");
  await drain();
  await page.goto("/channels");
  await page
    .getByTestId("health-board")
    .getByRole("link", { name: "Fake Loft by the River" })
    .click();
  await page.getByTestId("activate-connection").click();
  await expect(page.getByTestId("connection-state")).toHaveAttribute("data-state", "active", {
    timeout: 70_000,
  });

  await page.goto("/calendar/fees");
  const loft = place(page, "Fake Loft by the River");
  await expect(loft).toContainText("€45 cleaning fee");
  await expect(loft).toContainText("10% off 7 nights or more");
  await expect(loft.getByTestId("airbnb-state")).toHaveAttribute("data-state", "own");
  await hydrated(loft);
  await loft.click();
  await expect(editor(page).getByTestId("airbnb-now")).toContainText("The same as here");

  // a dearer clean, and a cheaper one for one or two nights, which no longer pay the first
  const total = editor(page).getByTestId("example-total");
  const before = await total.textContent();
  await fee(page, "cleaning").getByTestId("fee-amount").fill("55");
  await expect(total).not.toHaveText(before!);
  await editor(page).getByTestId("add-cleaning").click();
  await expect(fee(page, "cleaning_2").getByTestId("fee-amount")).toBeFocused();
  await page.keyboard.type("30");
  await expect(fee(page, "cleaning").getByTestId("fee-min")).toHaveValue("3");
  await editor(page).getByTestId("example-nights").selectOption("2");
  await expect(editor(page).getByTestId("worked-example")).toContainText("€30.00");
  await expect(editor(page).getByTestId("airbnb-now")).toContainText("Different from here");

  // the switch says what will happen, and that Airbnb has no fee with a name of one's own
  await editor(page).getByTestId("airbnb-follow").check({ force: true });
  await editor(page).getByTestId("add-other").click();
  await editor(page).getByTestId("save-charges").click();
  await expect(editor(page)).toContainText("Give this fee a name.");
  await fee(page, "other").getByTestId("fee-name").fill("Boat house");
  await fee(page, "other").getByTestId("fee-amount").fill("20");
  await expect(editor(page).getByTestId("airbnb-left")).toContainText("Boat house");
  await fee(page, "other").getByTestId("remove-fee").click();
  await expect(editor(page).getByTestId("airbnb-left")).toHaveCount(0);
  await editor(page).getByTestId("save-charges").click();
  await expect(page.getByTestId("toast")).toContainText("Airbnb gets it in a moment");
  await expect(loft.getByTestId("airbnb-state")).toHaveAttribute("data-state", "sending");
  await drain();
  await expect(loft.getByTestId("airbnb-state")).toHaveAttribute("data-state", "same", {
    timeout: 20_000,
  });
  await loft.click();
  await expect(editor(page).getByTestId("airbnb-now")).toContainText("€55 cleaning fee");
  await expect(editor(page).getByTestId("airbnb-now")).toContainText("The same as here");

  // the same fees for every place, and back again
  await editor(page).getByTestId("spread-open").click();
  const spread = page.getByTestId("spread-dialog");
  await spread.getByTestId("spread-all").click();
  await spread.getByTestId("spread-save").click();
  await expect(page.getByTestId("toast")).toContainText("11 places saved");
  await expect(place(page, "Alfama Loft")).toContainText("€55 cleaning fee");
  await page.getByTestId("toast-action").click();
  await expect(page.getByTestId("toast")).toContainText("Back to how it was");
  await expect(place(page, "Alfama Loft")).toContainText("No fees");
  await expect(loft).toContainText("€55 cleaning fee");

  // closing with something typed offers the way back to it
  await place(page, "Alfama Loft").click();
  await editor(page).getByTestId("discount-weekly").fill("7.5");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("toast")).toContainText("not saved");
  await page.getByTestId("toast-action").click();
  await expect(editor(page).getByTestId("discount-weekly")).toHaveValue("7.5");
  await editor(page).getByTestId("save-charges").click();
  await expect(place(page, "Alfama Loft")).toContainText("7.5% off 7 nights or more");

  // what Airbnb adds for its own guests: no guest pays it before Airbnb has it
  await loft.click();
  const airbnb = editor(page).locator('[data-testid="channel-adds"][data-channel="airbnb"]');
  const pays = airbnb.getByTestId("markup-pays");
  const plain = await pays.textContent();
  await airbnb.getByTestId("markup").fill("150");
  await editor(page).getByTestId("save-charges").click();
  await expect(airbnb).toContainText("Enter a percentage from 0 to 100");
  await airbnb.getByTestId("markup").fill("3.1");
  await expect(pays).not.toHaveText(plain!);
  await expect(airbnb).toContainText("Airbnb gets this when you save");
  await editor(page).getByTestId("save-charges").click();
  await expect(page.getByTestId("toast")).toContainText("On its way to Airbnb");
  await expect(loft).toContainText("Airbnb +3.1%");
  await expect(loft.getByTestId("markup-state")).toHaveAttribute("data-state", "sending");
  await drain();
  await expect(loft.getByTestId("markup-state")).toHaveCount(0, { timeout: 20_000 });
  await loft.click();
  await expect(airbnb.getByTestId("markup-standing")).toHaveAttribute("data-state", "same");
  await page.keyboard.press("Escape");

  await page.goto(`/calendar?view=strip&propertyId=${(await loft.getAttribute("data-place"))!}`);
  await expect(page.locator("#main").getByTestId("grid-stats")).toContainText("loaded in", {
    timeout: 60_000,
  });
  await page.locator("[data-cell]").nth(5).hover();
  await expect(page.getByTestId("night-card")).toContainText("Airbnb · +3.1%");
});
