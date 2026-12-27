import { expect, test, type Page } from "@playwright/test";

/**
 * Sample portfolio (spec 12 §12.3b): a person who has just signed up opens a working business in
 * one click, looks at every screen with real-looking data, and throws it away again. Nothing in it
 * can reach a channel, a bank or a guest.
 */
async function signUp(page: Page, stamp: string): Promise<void> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Sam");
  await page.getByLabel("Email").fill(`sam-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Curious Co");
  await page.getByLabel("Web address").fill(`curious-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
}

test("explore the sample portfolio, go back, and delete it", async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, Date.now().toString(36));

  await page.getByTestId("sample-open").click();
  const banner = page.getByTestId("sample-banner");
  await expect(banner).toBeVisible({ timeout: 90_000 });

  // a working business on every screen
  for (const [path, text] of [
    ["/calendar", /Casa do Mar|Alfama/],
    ["/reservations", /Airbnb/],
    ["/inbox", /Needs reply/],
    ["/reports", /Occupancy/],
    ["/owners", /Owner/],
  ] as const) {
    await page.goto(path);
    await expect(banner).toBeVisible();
    await expect(page.getByRole("main")).toContainText(text);
  }

  // back to the person's own workspace: the sample is one click away in the menu
  await page.getByTestId("sample-leave").click();
  await expect(banner).toBeHidden();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  // opening it again is instant: it is the same one
  await page.getByTestId("sample-open").click();
  await expect(banner).toBeVisible();

  await page.getByTestId("sample-delete").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(banner).toBeHidden();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
});
