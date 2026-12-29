import { expect, test, type Page } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * M2 exit criterion (spec 15): a 20-listing portfolio from a template, connect
 * Airbnb (OAuth) and Booking.com, map, edit rates and see cells reach `synced`
 * through the realtime channel, all on the FakeProvider.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Ana");
  await page.getByLabel("Email").fill(`ana-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Coastal Stays");
  await page.getByLabel("Web address").fill(`coastal-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  const org = (await page.context().cookies()).find((c) => c.name === "pms_org");
  return org?.value ?? "";
}

test("20 listings from a template connect Airbnb and Booking.com, map, and sync rate edits", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");

  // a template from the wizard, then 20 listings from it in one CSV import (listing #40 in three minutes)
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Template source");
  await page.getByTestId("wizard-advanced").locator("summary").click();
  // wait for the action to commit: with a pooled database the list page can otherwise render first
  await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().includes("/properties/new"),
    ),
    page.getByRole("button", { name: "Save as template" }).click(),
  ]);
  await page.goto("/properties");
  await expect(page.getByText(/^Template /)).toBeVisible();
  await page.goto("/properties/import/csv");
  await pickOption(page, { label: "Template" }, { index: 1 });
  const rows = Array.from(
    { length: 20 },
    (_, i) =>
      `Listing ${String(i + 1).padStart(2, "0")},single_unit,EUR,Lisbon,PT,${String(100 + i)},2`,
  );
  await page
    .getByLabel("CSV")
    .fill(["title,kind,currency,city,country,base_rate,min_stay", ...rows].join("\n"));
  await page.getByTestId("import-submit").click();
  await expect(page.locator(".alert")).toContainText("Created 20 properties");

  // the worker's provisioning and initial push, run in-process by the test hook
  const drained = (await (
    await request.post("/api/v1/test/drain", { data: { orgId } })
  ).json()) as { provisioned: number; live: number };
  expect(drained.provisioned).toBe(20);
  expect(drained.live).toBe(20);
  await page.goto("/properties");
  await expect(page.locator('li[data-state="live"]')).toHaveCount(20);

  // Airbnb is a primary path (CH-5): authorised once through Channex (the Airbnb partner), which
  // sends the host back with the new channel; then listings map to rate plans and the connection activates
  await page.goto("/properties");
  const airbnbListing = page.getByRole("link", { name: "Listing 02" });
  const airbnbPropertyId = (await airbnbListing.getAttribute("href"))!.split("/").pop()!;
  // channel accounts want the password again (spec 02 §2.4 `!`). The one typed at sign-up counts for
  // five minutes; an hour later this link, which is not a form, leads to the page that asks for it
  await page.request.post("/api/v1/test/forget-password");
  await page.goto("/channels");
  await page.getByTestId("connect-airbnb").click();
  await expect(page).toHaveURL(/\/step-up/);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/channels\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Airbnb");
  await expect(page.getByTestId("mapping-editor")).toBeVisible();
  // CH-5 import: the host's listings become properties with Airbnb's content and prices
  await page.getByTestId("import-listings").click();
  await expect(page.getByTestId("import-row")).toHaveCount(2);
  await page.getByTestId("import-run").click();
  await expect(page.getByTestId("import-done")).toContainText("New properties: 2");
  await page.goto("/properties");
  await expect(page.getByRole("link", { name: "Fake Loft by the River" })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("mapping-editor")).toBeVisible();
  const airbnbRows = page.locator('[data-testid^="map-"]');
  await expect(airbnbRows.first()).toBeVisible();
  const n = await airbnbRows.count();
  for (let i = 0; i < n; i++) {
    const testId = (await airbnbRows.nth(i).getAttribute("data-testid"))!;
    await pickOption(page, { testId }, { index: 1 });
  }
  // the import linked both listings to their new properties: linking them again to Listing 02 is
  // refused by name (Channex rejects a listing mapped twice; such drafts used to stay stuck)
  await page.getByTestId("save-mappings").click();
  await expect(page.getByText(/is already linked to "Fake Loft by the River"/)).toBeVisible();
  // the imported property's own connection is the one that goes live, once the worker has set the
  // new property up on the channel manager
  await request.post("/api/v1/test/drain", { data: { orgId } });
  await page.goto("/channels");
  await page
    .getByTestId("health-board")
    .getByRole("link", { name: "Fake Loft by the River" })
    .click();
  await page.getByTestId("activate-connection").click();
  // the success alert is transient: the page refreshes and the Activate card leaves once the state is
  // active; activation waits up to 45 s for Airbnb to confirm a new listing link (CH-5)
  await expect(page.getByTestId("connection-state")).toHaveAttribute("data-state", "active", {
    timeout: 70_000,
  });
  await page.goto("/channels");
  await expect(page.getByTestId("health-board").locator('[data-state="active"]')).toHaveCount(1);
  void airbnbPropertyId;

  // Booking.com through the descriptor-driven wizard (CH-1..CH-6)
  await page.goto("/properties");
  const firstListing = page.getByRole("link", { name: "Listing 01" });
  const href = await firstListing.getAttribute("href");
  const propertyId = href!.split("/").pop()!;
  await page.goto(`/channels/new?propertyId=${propertyId}`);
  await pickOption(page, { label: "Channel" }, { value: "BookingCom" });
  await page.getByTestId("wizard-next").click();
  await page.getByTestId("field-hotel_id").fill("12345");
  await page.getByTestId("wizard-test").click();
  await expect(page.getByText("Connection works.")).toBeVisible();
  await page.getByTestId("wizard-load").click();
  await expect(page.getByTestId("mapping-editor")).toBeVisible();
  await expect(page.getByText(/Every room and rate plan is matched/)).toBeVisible();
  await page.getByTestId("wizard-create").click();
  await expect(page.getByText(/not live yet/)).toBeVisible();
  await page.getByTestId("wizard-activate").click();
  await expect(page.getByText(/Prices and availability are on their way/)).toBeVisible();
  await page.getByTestId("wizard-done").click();
  await expect(page.getByTestId("health-board").locator('[data-state="active"]')).toHaveCount(2);

  // channels the provider alone can authorise are connected inside Channex's embedded screen (CH-5);
  // pulling mirrors what Channex holds, so the connection just activated shows up once, not twice
  await page.goto("/channels");
  await page.getByTestId("connect-via-channex").click();
  await expect(page).toHaveURL(/\/channels\/connect/);
  await page.goto(`/channels/connect?propertyId=${propertyId}`);
  const frame = page.frameLocator('[data-testid="channex-screen"]');
  await expect(frame.getByTestId("fake-channex-screen")).toBeVisible();
  await page.getByTestId("sync-connections").click();
  await expect(page.getByTestId("mirrored-connection")).toHaveCount(2);
  await expect(
    page.getByTestId("mirrored-connection").filter({ hasText: "Booking.com" }),
  ).toHaveCount(1);
  await expect(page.getByTestId("mirrored-connection").filter({ hasText: "Airbnb" })).toHaveCount(
    1,
  );

  // edit a rate on the calendar: optimistic pending → synced over SSE after the push
  await page.goto(`/calendar?propertyId=${propertyId}&days=14`);
  await expect(page.getByTestId("grid-stats")).toContainText("loaded in");
  const cell = page.locator("[data-cell]").nth(3);
  const cellKey = await cell.getAttribute("data-cell");
  // keyboard-first (CAL-1): click to focus, type the new rate, Enter commits
  await cell.click();
  await page.keyboard.type("150");
  await expect(page.getByTestId("cell-editor")).toHaveValue("150");
  await page.keyboard.press("Enter");
  const edited = page.locator(`[data-cell="${cellKey}"]`);
  await expect(edited).toHaveAttribute("data-state", "pending");
  await expect(edited).toContainText("150");
  await request.post("/api/v1/test/drain", { data: { orgId } });
  await expect(edited).toHaveAttribute("data-state", "synced", { timeout: 20_000 });

  // undo is server-backed (CAL-4): survives a reload
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Undone");
  await page.reload();
  await expect(page.locator(`[data-cell="${cellKey}"]`)).toContainText("100");

  // a range selection opens the side panel (CAL-2): click, shift-click, set a price, save
  await expect(page.getByTestId("grid-stats")).toContainText("loaded in");
  const first = page.locator("[data-cell]").nth(3);
  const firstKey = await first.getAttribute("data-cell");
  await first.click();
  await page
    .locator("[data-cell]")
    .nth(6)
    .click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("selection-panel")).toContainText("4 nights");
  await page.getByTestId("panel-price").fill("130");
  await page.getByTestId("panel-save-price").click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Saved");
  await expect(page.locator(`[data-cell="${firstKey}"]`)).toContainText("130");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Undone");
  await expect(page.locator(`[data-cell="${firstKey}"]`)).toContainText("100");

  // drag across nights selects them (CAL-2); cells are addressed by key because columns virtualise
  const [planId, day0] = firstKey!.split(":") as [string, string];
  const plusDays = (iso: string, n: number) =>
    new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  await page.locator(`[data-cell="${planId}:${day0}"]`).hover();
  await page.mouse.down();
  await page.locator(`[data-cell="${planId}:${plusDays(day0, 2)}"]`).hover();
  await page.mouse.up();
  await expect(page.getByTestId("selection-panel")).toContainText("3 nights");

  // a percentage change previews first (BULK-1), then applies from the preview
  await page.getByText("More settings").click();
  await page.getByTestId("panel-pct").fill("30");
  await page.getByTestId("panel-preview-pct").click();
  await expect(page.getByTestId("bulk-preview")).toContainText("nights would change");
  await expect(page.locator(`[data-cell="${firstKey}"]`)).toContainText("100");
  await page.getByTestId("bulk-apply").click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Applied to");
  await expect(page.locator(`[data-cell="${firstKey}"]`)).toContainText("130");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Undone");
  await expect(page.locator(`[data-cell="${firstKey}"]`)).toContainText("100");

  // a longest stay can be taken away again: the field is emptied, or the first one is undone. The
  // channel is told "none" each time, because it refuses an empty value (docs: ari)
  const longest = page.locator("#panel-max-stay");
  const night = page.locator(`[data-cell="${firstKey}"]`);
  const sent = async () => {
    await expect(night).toHaveAttribute("data-state", "pending");
    await request.post("/api/v1/test/drain", { data: { orgId } });
    await expect(night).toHaveAttribute("data-state", "synced", { timeout: 20_000 });
  };
  const save = async (nights: string) => {
    await night.click();
    await longest.fill(nights);
    await page.getByTestId("panel-save-price").click();
    await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Saved");
    await sent();
  };
  await sent();
  await save("7");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("calendar").getByRole("status")).toContainText("Undone");
  await sent();
  await night.click();
  await expect(longest).toHaveValue("");
  await save("5");
  await save("");
  await page.reload();
  await night.click();
  await expect(longest).toHaveValue("");

  // the list of one day closes a night on every channel, and its Undo opens it again (CAL-9)
  const day = `/calendar?propertyId=${propertyId}&view=day&date=${plusDays(day0, 3)}`;
  await page.goto(day);
  await page.getByTestId("day-close-out").click();
  await page.getByTestId("day-close-out-confirm").click();
  await expect(page.getByTestId("day-stopped")).toBeVisible();
  await page.getByTestId("day-undo").click();
  await expect(page.getByTestId("day-stopped")).toHaveCount(0);
  await page.goto(day);
  await expect(page.getByTestId("day-property")).toBeVisible();
  await expect(page.getByTestId("day-stopped")).toHaveCount(0);
});
