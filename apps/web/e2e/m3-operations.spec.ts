import { expect, test, type Page } from "@playwright/test";
import { hydrated } from "./sample";
import { fillDate } from "./ui";

/**
 * M3 exit (spec 15): a staff booking on the single creation path generates a
 * turnover task with no manual step; the cleaner completes it offline with a
 * photo and loses nothing on reconnect (OPS-6); the reservation detail issues a
 * door code, reveals PII under audit and invoices the folio gaplessly.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Ops");
  await page.getByLabel("Email").fill(`ops-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Ops Co");
  await page.getByLabel("Web address").fill(`ops-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Today in the property's timezone (the wizard default), at noon UTC so day offsets stay on the same date. */
function localToday(): Date {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Lisbon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return new Date(`${day}T12:00:00Z`);
}

test("staff booking → turnover task → cleaner completes offline → folio invoiced", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");

  // a listing, provisioned and live on the FakeProvider
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Ops Flat");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // a checklist, typed line by line, with a photo needed for two of them
  await page.goto("/operations/crews");
  const list = page.locator('[data-list="changeover"]');
  const write = list.getByRole("button", { name: "Write a list: After a stay" });
  await hydrated(write);
  await write.click();
  for (const [i, line] of [
    "Beds made",
    "Bathroom cleaned",
    "Bins emptied",
    "Keys in lockbox",
  ].entries()) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.type(line);
  }
  for (const line of ["Beds made", "Bathroom cleaned"])
    await list.getByRole("button", { name: `Needs a photo: ${line}` }).click();
  await list.getByTestId("list-save").click();
  // a single PGlite connection serialises the suite: the portfolio spec's provisioning can hold it for a while
  await expect(page.getByTestId("toast")).toContainText("The list is saved", { timeout: 90_000 });
  await expect(list.getByRole("listitem")).toHaveCount(4);

  // staff booking arriving today, departing tomorrow; a second one arriving tomorrow makes a same-day changeover
  const today = localToday();
  const d1 = iso(today);
  const d2 = iso(new Date(today.getTime() + 86_400_000));
  const d3 = iso(new Date(today.getTime() + 3 * 86_400_000));
  for (const [arr, dep, name] of [
    [d1, d2, "Ana"],
    [d2, d3, "Bo"],
  ] as const) {
    await page.goto("/reservations/new");
    await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).toHaveCount(1);
    await fillDate(page, "arrivalDate", arr);
    await fillDate(page, "departureDate", dep);
    await page.getByLabel("Full name").fill(`${name} Silva`);
    await page.getByLabel("Email").fill(`${name.toLowerCase()}-${stamp}@example.com`);
    await page.getByTestId("create-booking").click();
    await expect(page.getByTestId("reservation-detail")).toBeVisible();
  }
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // the board shows the same-day changeover; assign it to me
  await page.goto(`/operations?date=${d2}`);
  const lane = page.locator(`[data-lane="${d2}"]`);
  await expect(lane.locator("[data-task]")).toHaveCount(1);
  await expect(lane).toContainText("Same-day turnover");
  // choosing saves by itself
  await hydrated(lane.getByTestId("assignee"));
  await lane.getByTestId("assignee").selectOption({ label: "Ops (you)" });
  await expect(lane.locator('[data-state="assigned"]')).toHaveCount(1);

  // the cleaner app: accept, go offline, complete with a photo, come back online, nothing lost
  await page.goto("/cleaner");
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("cleaner-task")).toHaveCount(1);
  await page.getByTestId("accept").click();
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "accepted");
  // the signal goes the moment the office has the step, before the day could be loaded again
  await page.route("**/api/v1/cleaner/day?*", (r) => r.abort());
  await page.getByTestId("on-site").click();
  await expect(page.getByTestId("cleaner-app")).toHaveAttribute("data-queued", "0");
  await context.setOffline(true);
  await expect(page.getByTestId("item-beds_made")).toBeVisible();
  await page.unroute("**/api/v1/cleaner/day?*");
  await expect(page.getByTestId("online-state")).toHaveText("Offline");
  for (const key of ["beds_made", "bathroom_cleaned", "bins_emptied", "keys_in_lockbox"])
    await page.getByTestId(`item-${key}`).check();
  await page.getByTestId("photo-beds_made").setInputFiles({
    name: "beds.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from("fake-jpeg-bytes"),
  });
  await page.getByTestId("photo-bathroom_cleaned").setInputFiles({
    name: "bath.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from("fake-jpeg-bytes"),
  });
  await page.getByTestId("done").click();
  await expect(page.getByTestId("pending-sync")).toContainText("waiting to sync");
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "done");
  await context.setOffline(false);
  await expect(page.getByTestId("online-state")).toHaveText("Online");
  await expect(page.getByTestId("pending-sync")).toHaveCount(0, { timeout: 20_000 });
  await page.reload();
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "done");
  await page.goto(`/operations?date=${d2}`);
  await expect(page.locator(`[data-lane="${d2}"]`).locator('[data-state="done"]')).toHaveCount(1);
  await page.goto("/operations/blocks");
  await expect(page.locator("select[name=status]").first()).toHaveValue("clean");

  // reservation detail: door code issued and revealed, PII under audit, invoice numbered
  await page.goto("/reservations?view=arrivals_today");
  await page.locator("[data-booking] a").first().click();
  await page.getByTestId("issue-code").click();
  await expect(page.getByTestId("issued-code")).toContainText(/\d{6}/);
  await page.getByTestId("reveal-pii").click();
  await expect(page.getByTestId("guest-pii")).toContainText("Ana Silva");
  // room revenue posts at daily close; a charge added now can be invoiced immediately, gaplessly numbered
  await page.getByTestId("add-charge").click();
  const dialog = page.getByTestId("money-dialog");
  await dialog.locator("input[name=description]").fill("Late check-out");
  await dialog.getByTestId("money-amount").fill("30");
  await dialog.getByTestId("money-submit").click();
  await expect(page.getByTestId("money")).toContainText("Late check-out");
  await page.locator("#folio > summary").click();
  const folio = page.getByTestId("folio").first();
  await expect(folio).toContainText("Late check-out");
  await folio.getByTestId("issue-invoice").click();
  await expect(page.getByTestId("folio").first()).toContainText("INV-");
  await page.goto("/settings/audit");
  await expect(page.locator("code", { hasText: "booking:read_pii" }).first()).toBeVisible();
  await expect(page.locator("code", { hasText: "access_credential:issue" }).first()).toBeVisible();
});
