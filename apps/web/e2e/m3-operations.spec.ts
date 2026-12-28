import { expect, test, type Page } from "@playwright/test";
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

  // a checklist with a photo-required item
  await page.goto("/operations/crews");
  await page.getByLabel("Checklist name").fill("Standard changeover");
  await page.getByRole("button", { name: "Add checklist" }).click();
  // a single PGlite connection serialises the suite: the portfolio spec's provisioning can hold it for a while
  await expect(page.getByText("Standard changeover · Same-day turnover")).toBeVisible({
    timeout: 90_000,
  });

  // staff booking arriving today, departing tomorrow; a second one arriving tomorrow makes a same-day changeover
  const today = localToday();
  const d1 = iso(today);
  const d2 = iso(new Date(today.getTime() + 86_400_000));
  const d3 = iso(new Date(today.getTime() + 3 * 86_400_000));
  for (const [arr, dep, name, hour, wish] of [
    [d1, d2, "Ana", "", ""],
    [d2, d3, "Bo", "18:30", "Two single beds, please"],
  ] as const) {
    // typed before the page's scripts have arrived, as on a slow phone: nothing of it is lost
    let wake = (): void => undefined;
    const awake = new Promise<void>((resolve) => (wake = resolve));
    await page.route(/\.js(\?|$)/, async (route) => {
      await awake;
      await route.continue();
    });
    await page.goto("/reservations/new", { waitUntil: "commit" });
    await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).toHaveCount(1);
    await fillDate(page, "arrivalDate", arr);
    await fillDate(page, "departureDate", dep);
    await page.getByLabel("Full name").fill(`${name} Silva`);
    await page.getByLabel("Email").fill(`${name.toLowerCase()}-${stamp}@example.com`);
    await page.getByLabel("Arrives about").fill(hour);
    await page.getByLabel("Asks for").fill(wish);
    wake();
    await expect(page.getByTestId("availability")).toHaveAttribute("data-state", "available");
    await page.unrouteAll({ behavior: "wait" });
    await page.getByTestId("create-booking").click();
    await expect(page.getByTestId("reservation-detail")).toBeVisible();
  }
  // what Bo said stands on the reservation, and goes on to whoever cleans before they come (OPS-9)
  await expect(page.getByTestId("expected-arrival")).toContainText("18:30");
  await expect(page.getByTestId("wishes")).toContainText("Two single beds, please");
  await page.getByTestId("tell-cleaners").click();
  await expect(page.locator("#tell-cleaners")).toHaveValue("Two single beds, please");
  await page.getByTestId("tell-cleaners-send").click();
  await expect(page.getByTestId("cleaners-told")).toBeVisible();
  await expect(page.getByTestId("notes")).toContainText("Cleaners see this");
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // the board shows the same-day changeover; assign it to me
  await page.goto(`/operations?date=${d2}`);
  const lane = page.locator(`[data-lane="${d2}"]`);
  await expect(lane.locator("[data-task]")).toHaveCount(1);
  await expect(lane).toContainText("Same-day turnover");
  await expect(lane).toContainText("next guests about 18:30");
  await expect(lane.getByTestId("told")).toContainText("Two single beds, please");
  await lane.getByTestId("assignee").selectOption({ label: "Me" });
  await lane.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(lane.locator('[data-state="assigned"]')).toHaveCount(1);

  // the cleaner app: accept, go offline, complete with a photo, come back online, nothing lost
  await page.goto("/cleaner");
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("cleaner-task")).toHaveCount(1);
  await expect(page.getByTestId("cleaner-task")).toContainText("next guests about 18:30");
  await expect(page.getByTestId("told-next")).toContainText("Two single beds, please");
  await page.getByTestId("accept").click();
  await expect(page.getByTestId("cleaner-task")).toHaveAttribute("data-state", "accepted");
  await page.getByTestId("on-site").click();
  // a tick is kept the moment it is made: the phone may die before the flat is clean
  await page.getByTestId("item-bathroom_cleaned").check();
  await page.reload();
  await page.locator('input[type="date"]').fill(d2);
  await expect(page.getByTestId("item-bathroom_cleaned")).toBeChecked();
  await context.setOffline(true);
  await expect(page.getByTestId("online-state")).toHaveText("Offline");
  for (const key of ["beds_made", "bins_emptied", "keys_in_lockbox"])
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
  // a morning without a signal outlives the session's short token
  await context.clearCookies({ name: "pms_at" });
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
  // the bill in detail is folded away on the Money card
  await page.getByTestId("charges").click();
  const folio = page.getByTestId("folio").first();
  await folio.locator("input[name=description]").fill("Late check-out");
  await folio.locator("input[name=amount]").first().fill("30");
  await folio.getByRole("button", { name: "Add charge" }).click();
  await expect(folio).toContainText("Late check-out");
  await folio.getByTestId("issue-invoice").click();
  await expect(page.getByTestId("folio").first()).toContainText("INV-");

  // nobody comes for the room: what that means is said before, and the night can be sold again (§8.10)
  const forSale = async (state: "available" | "unavailable") => {
    const desk = await context.newPage();
    await desk.goto("/reservations/new");
    await fillDate(desk, "arrivalDate", d1);
    await fillDate(desk, "departureDate", d2);
    await expect(desk.getByTestId("availability")).toHaveAttribute("data-state", state);
    await desk.close();
  };
  await forSale("unavailable");
  const absence = (what: string) => page.locator(`[data-testid^="${what}"]`).first();
  await absence("no-show-").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("go back on sale");
  await expect(dialog).toContainText("Their door code stops working");
  await dialog.locator('[data-testid$="-fee"]').fill("40");
  // neither the night nor the late check-out is charged to somebody who was never there, only the fee
  await expect(dialog.locator('[data-testid$="-effect"]')).toContainText("€40.00");
  await dialog.locator('[data-testid$="-confirm"]').click();
  await expect(page.getByTestId("stay-closed")).toBeVisible();
  await expect(page.getByTestId("money-state")).toContainText("€40.00");
  await expect(page.getByTestId("check-in")).toHaveCount(0);
  await forSale("available");
  // their own page says so too, and no longer how to get in
  const [entry] = await Promise.all([
    context.waitForEvent("request", (r) => r.url().includes("/guest/enter")),
    page.getByTestId("open-portal").click(),
  ]);
  const theirs = await context.newPage();
  const link = new URL(entry.url());
  await theirs.goto(link.pathname + link.search);
  await expect(theirs.getByTestId("guest-missed")).toBeVisible();
  await expect(theirs.getByTestId("guest-access")).toHaveCount(0);
  await page.goto("/reservations?view=no_shows");
  await page.locator("[data-booking] a").first().click();

  // and then they are at the door after all
  await absence("came-after-all-").click();
  await expect(dialog).toContainText("They get a new one");
  await dialog.locator('[data-testid$="-confirm"]').click();
  await expect(page.getByTestId("check-in")).toBeVisible();
  await expect(page.getByTestId("money-state")).toContainText("€130.00");
  await expect(page.getByTestId("timeline")).toContainText("Marked as a no-show");
  await expect(page.getByTestId("timeline")).toContainText("Expected after all");
  await forSale("unavailable");
  await theirs.reload();
  await expect(theirs.getByTestId("guest-access")).toBeVisible();

  await page.goto("/settings/audit");
  await expect(page.locator("code", { hasText: "booking:read_pii" }).first()).toBeVisible();
  await expect(page.locator("code", { hasText: "access_credential:issue" }).first()).toBeVisible();
});

/**
 * Spec 05 BK-13: Booking.com hears of a guest who never came in the same press that marks them, and
 * of a card that does not work; what it does then arrives like any other change of a booking.
 */
test("Booking.com is told of a no-show and of a card that does not work", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const orgId = await signUp(page, `told-${Date.now().toString(36)}`);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Told Flat");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await request.post("/api/v1/test/drain", { data: { orgId } });
  const propertyId = /[0-9a-f-]{36}/.exec(page.url())![0];
  const channel = async (data: Record<string, unknown>) => {
    const said = await request.post("/api/v1/test/booking", {
      data: { propertyId, ...data },
    });
    expect(said.status()).toBe(201);
    return ((await said.json()) as { bookingId: string }).bookingId;
  };
  const day = (n: number) => iso(new Date(localToday().getTime() + n * 86_400_000));

  // expected yesterday, still not here: the arrival day is over, so Booking.com is told at once
  const missed = await channel({
    ...{ arrival: day(-1), departure: day(2), guest: { name: "Cleo", surname: "Reis" } },
  });
  await page.goto(`/reservations/${missed}`);
  await page.locator('[data-testid^="no-show-"]').first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox", { name: "Tell Booking.com now" })).toBeChecked();
  await expect(dialog).toContainText("This cannot be undone");
  await dialog.locator('[data-testid$="-confirm"]').click();
  const told = page.getByTestId("channel-told");
  await expect(told).toContainText("Booking.com knows since");
  // nobody can take it back any more, because the reservation is ending over there
  await expect(page.locator('[data-testid^="came-after-all-"]')).toHaveCount(0);
  await channel({});
  await page.reload();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
  await expect(told).toContainText("Booking.com has ended this one");
  await expect(page.getByTestId("timeline")).toContainText("Told Booking.com that nobody came");
  const seen = await page.request.get(`/api/v1/reservations/${missed}`);
  expect(await seen.json()).toMatchObject({
    ...{ nobodyCame: true, status: "cancelled" },
    channelKnows: { noShow: { state: "told", answer: null }, noShowCanBeToldUntil: null },
  });

  // a card that is refused: the channel asks the guest for another one, and gives them time
  const refused = await channel({
    ...{ arrival: day(20), departure: day(22), card: "4111" },
    guest: { name: "Otto", surname: "Kern" },
  });
  await page.goto(`/reservations/${refused}`);
  await page.getByTestId("report-card").click();
  await expect(dialog).toContainText("Booking.com writes to Otto");
  await page.getByTestId("report-card-confirm").click();
  const card = page.getByTestId("card-told");
  await expect(card).toContainText("Booking.com asked Otto for another card");
  await expect(page.getByTestId("end-for-card")).toHaveCount(0);
  await card.getByTestId("reveal-card").click();
  await expect(card).toContainText("reported as invalid");
});
