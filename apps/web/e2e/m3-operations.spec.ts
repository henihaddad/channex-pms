import { expect, test, type Page } from "@playwright/test";
import { hydrated } from "./sample";
import { aPhoto, fillDate, readLog } from "./ui";

/**
 * M3 exit (spec 15): a staff booking on the single creation path generates a
 * turnover task with no manual step; the cleaner completes it offline with a
 * photo and loses nothing on reconnect (OPS-6); on the reservation the guest gets
 * a door code of their own, PII opens under audit and the folio is invoiced gaplessly.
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
  for (const [arr, dep, name, hour, wish] of [
    [d1, d2, "Ana", "", ""],
    [d2, d3, "Bo", "18:30", "Two single beds, please"],
  ] as const) {
    await page.goto("/reservations/new");
    await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).toHaveCount(1);
    await fillDate(page, "arrivalDate", arr);
    await fillDate(page, "departureDate", dep);
    await page.getByLabel("Full name").fill(`${name} Silva`);
    await page.getByLabel("Email").fill(`${name.toLowerCase()}-${stamp}@example.com`);
    await page.getByLabel("Arrives about").fill(hour);
    await page.getByLabel("Asks for").fill(wish);
    await page.getByTestId("create-booking").click();
    await expect(page.getByTestId("reservation-detail")).toBeVisible();
  }
  // what Bo said stands on the reservation, and goes on to whoever cleans before they come (OPS-19)
  const arrival = page.getByTestId("expected-arrival");
  await expect(arrival).toContainText("18:30");
  // whoever answers the phone writes down a later hour, and can take it back
  const undo = page.getByTestId("toast").getByRole("button", { name: "Undo" });
  await hydrated(arrival.getByTestId("change-arrival"));
  await arrival.getByTestId("change-arrival").click();
  await page.getByLabel("Expected arrival time").fill("20:15");
  await arrival.getByTestId("save-arrival").click();
  await expect(arrival).toContainText("20:15");
  await undo.click();
  await expect(arrival).toContainText("18:30");
  await expect(page.getByTestId("wishes")).toContainText("Two single beds, please");
  await page.getByTestId("tell-cleaners").click();
  await expect(page.locator("#tell-cleaners")).toHaveValue("Two single beds, please");
  await page.getByTestId("tell-cleaners-send").click();
  await expect(page.getByTestId("cleaners-told")).toBeVisible();
  const notes = page.getByTestId("notes");
  await expect(notes).toContainText("Cleaners see this");
  // taken away by mistake: the undo brings back the same note, for the same readers
  await notes.getByTestId("remove-note").click();
  await expect(notes).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Note removed.");
  await undo.click();
  await expect(notes).toContainText("Cleaners see this");
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // the board shows the same-day changeover; assign it to me
  await page.goto(`/operations?date=${d2}`);
  const lane = page.locator(`[data-lane="${d2}"]`);
  await expect(lane.locator("[data-task]")).toHaveCount(1);
  await expect(lane).toContainText("Same-day turnover");
  await expect(lane).toContainText("next guests about 18:30");
  await expect(lane.getByTestId("told")).toContainText("Two single beds, please");
  // choosing saves by itself
  await hydrated(lane.getByTestId("assignee"));
  await lane.getByTestId("assignee").selectOption({ label: "Ops (you)" });
  await expect(lane.locator('[data-state="assigned"]')).toHaveCount(1);

  // the cleaner app: accept, go offline, complete with a photo, come back online, nothing lost.
  // A photo from a phone takes a moment to be made small, and nobody waits for it
  await page.addInitScript(() => {
    const read = window.createImageBitmap.bind(window) as (file: Blob) => Promise<ImageBitmap>;
    window.createImageBitmap = async (file: ImageBitmapSource) => {
      await new Promise((done) => setTimeout(done, 300));
      return read(file as Blob);
    };
  });
  await page.goto("/cleaner");
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("cleaner-task")).toHaveCount(1);
  await expect(page.getByTestId("cleaner-task")).toContainText("next guest arrives about 18:30");
  await expect(page.getByTestId("told-next")).toContainText("Two single beds, please");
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
  await page.getByTestId("photo-beds_made").setInputFiles(aPhoto("beds"));
  await page.getByTestId("photo-bathroom_cleaned").setInputFiles(aPhoto("bath"));
  // both are on the page before the office has them, from this phone
  const photos = page.getByTestId("photo");
  await expect(photos).toHaveCount(2);
  await expect(photos.first()).toHaveAttribute("data-waiting", "1");
  await expect(photos.first().locator("img")).toHaveAttribute("src", /^blob:/);
  await page.getByTestId("done").click();
  await expect(page.getByTestId("pending-sync")).toContainText("waiting to sync");
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "done");
  await context.setOffline(false);
  await expect(page.getByTestId("online-state")).toHaveText("Online");
  await expect(page.getByTestId("pending-sync")).toHaveCount(0, { timeout: 20_000 });
  await page.reload();
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("refused")).toHaveCount(0);
  await expect(photos).toHaveCount(2);
  await expect(photos.first()).toHaveAttribute("data-waiting", "0");
  await page.goto(`/operations?date=${d2}`);
  await expect(page.locator(`[data-lane="${d2}"]`).locator('[data-state="done"]')).toHaveCount(1);
  await page.goto("/operations/blocks");
  await expect(page.locator("select[name=status]").first()).toHaveValue("clean");

  // nobody has said how guests get into this place: this one gets a code all the same
  await page.goto("/reservations?view=arrivals_today");
  await page.locator("[data-booking] a").first().click();
  const doors = page.getByTestId("stay-doors");
  await expect(doors).toHaveAttribute("data-state", "none");
  await hydrated(doors.getByTestId("stay-doors-open"));
  await doors.getByTestId("stay-doors-open").click();
  await page.getByTestId("give-code").click();
  await page.getByLabel("A code for this guest only").fill("4718");
  await page.getByRole("checkbox", { name: /The door knows it already/ }).check();
  await page.getByTestId("typed-code-save").click();
  await expect(page.getByTestId("stay-door")).toHaveCount(1);
  await page.keyboard.press("Escape");
  // the window stands inside the box and shows the same code: only once it is gone there is one
  await expect(page.getByTestId("stay-door")).toHaveCount(0);
  await expect(doors).toHaveAttribute("data-state", "ready");
  await expect(doors).not.toContainText("4718");
  await doors.getByTestId("show-code").click();
  await expect(doors.getByTestId("covered-code")).toContainText("4718");

  // PII under audit, invoice numbered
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
  await readLog(page, "booking:read_pii", "access_credential:issue");
});
