import { expect, test, type Page } from "@playwright/test";

/**
 * Prices from a file (spec 06 §6.5b), in a currency with three decimals (spec 14 §14.8): what is typed
 * and what the file says are dinars from the first price to the last, nothing is written unseen, and
 * a file taken back can be sent again corrected.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Leïla");
  await page.getByLabel("Email").fill(`leila-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Dar Zarrouk");
  await page.getByLabel("Web address").fill(`dar-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("TN");
  await page.getByLabel("Currency", { exact: true }).selectOption("TND");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}

const night = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** Intl puts a no-break space after the code of a currency without a sign. */
const dinars = (figure: string) => `TND\u00a0${figure}`;

test("prices in dinars, from the first one typed to a file sent twice", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");

  // the first price: something nobody can read is said on the spot, never taken for nothing
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Dar Zarrouk");
  const price = page.getByLabel("Base rate per night");
  await price.fill("a lot");
  await page.getByTestId("create-property").click();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(price).toBeFocused();
  await price.fill("180,500");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await request.post("/api/v1/test/drain", { data: { orgId } });

  await page.goto(`${new URL(page.url()).pathname}/pricing`);
  await expect(page.getByTestId("rails-row")).toContainText(dinars("180.500"));
  await page.getByTestId("floor-minor").fill("95,750");
  await page.getByTestId("ceiling-minor").fill("1200");
  await page.getByTestId("save-pricing").click();
  await expect(page.getByTestId("rails-row")).toContainText(
    `${dinars("95.750")} to ${dinars("1,200")}`,
  );

  // a spreadsheet saved here separates with semicolons and writes 210,500 for 210 dinars and a half
  const lines = [
    "Date;Prix;Séjour min",
    `${night(30)};210,500;2`,
    `${night(31)};90;2`,
    "soon;100;1",
  ];
  await page.getByTestId("import-file").setInputFiles({
    name: "prices.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(lines.join("\n")),
  });
  await page.getByTestId("dry-run-import").click();
  await expect(page.getByTestId("import-cells")).toHaveText("1 night would change");
  await expect(page.getByTestId("import-samples")).toContainText(dinars("210.500"));
  await expect(page.getByTestId("import-refused")).toContainText(
    `below your lowest price, ${dinars("95.750")}`,
  );
  await expect(page.getByTestId("parse-errors")).toContainText("Line 4: “soon” is not a date");

  // whatever is altered after that is read again before it can be written
  await page.getByTestId("import-csv").fill(`date,price\n${night(30)},205.250`);
  await expect(page.getByTestId("apply-import")).toHaveCount(0);
  await page.getByTestId("dry-run-import").click();
  await expect(page.getByTestId("import-samples")).toContainText(dinars("205.250"));
  await page.getByTestId("apply-import").click();
  await page.getByTestId("undo-import").click();
  await expect(page.getByTestId("import-result")).toContainText("every night is as it was");

  // taking it back was not a price of its own: the corrected file is not held up
  await page.getByTestId("import-csv").fill(`date,price\n${night(30)},199.900`);
  await page.getByTestId("dry-run-import").click();
  await expect(page.getByTestId("import-cells")).toHaveText("1 night would change");
  await expect(page.getByTestId("import-held")).toHaveCount(0);
  await page.getByTestId("apply-import").click();
  await expect(page.getByTestId("undo-import")).toBeVisible();
});
