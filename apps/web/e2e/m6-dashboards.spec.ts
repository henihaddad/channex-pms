import { expect, test, type Page } from "@playwright/test";
import { fillDate } from "./ui";

/**
 * M6 exit (spec 15, spec 11 §11.6): after a rollup the front page of Reports, the report and its
 * files show the same occupancy; what is booked ahead is there from the first day; a report is set
 * up to go out by mail; a low-occupancy alert is raised and can be actioned; Reports on the
 * 200-listing seed loads under 2 s.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rev");
  await page.getByLabel("Email").fill(`rev-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("KPI Co");
  await page.getByLabel("Web address").fill(`kpi-${stamp}`);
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

const lastOf = (d: Date): string =>
  iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));

test("rollup → overview, report and files agree; mail; alerts; Reports of 200 listings under 2 s", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");

  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("KPI Flat");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // two staff bookings this month, from today
  const now = localToday();
  const month = iso(now).slice(0, 7);
  for (const [offset, name] of [
    [0, "Ana"],
    [3, "Bo"],
  ] as const) {
    await page.goto("/reservations/new");
    await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).toHaveCount(1);
    await fillDate(page, "arrivalDate", iso(new Date(now.getTime() + offset * 86_400_000)));
    await fillDate(page, "departureDate", iso(new Date(now.getTime() + (offset + 2) * 86_400_000)));
    await page.getByLabel("Full name").fill(`${name} Silva`);
    await page.getByLabel("Email").fill(`${name.toLowerCase()}-${stamp}@example.com`);
    await page.getByTestId("create-booking").click();
    await expect(page.getByTestId("reservation-detail")).toBeVisible({ timeout: 60_000 });
  }
  const drained = (await (
    await request.post("/api/v1/test/drain", { data: { orgId, rollups: true } })
  ).json()) as { rollups: { days: number } };
  expect(drained.rollups.days).toBeGreaterThan(0);

  // the occupancy on the front page of Reports is the report's, and the one in its files
  await page.goto("/");
  await expect(page.getByTestId("dashboard")).toHaveAttribute("data-role", "portfolio");
  await page.goto("/reports?period=this_month");
  const occupancy = /\d+\.\d%/.exec((await page.getByTestId("kpi-occupancy").textContent()) ?? "");
  expect(occupancy).not.toBeNull();
  // both stays are ahead of us: they are on the books although nothing was counted here before
  await expect(
    page.getByTestId("booked-ahead").locator('[data-label="Nights booked"]').last(),
  ).toHaveText("4");
  await page.goto("/reports/kpi_summary?period=this_month");
  await expect(page.getByTestId("report-row")).toHaveCount(1);
  await expect(page.getByTestId("report-row")).toContainText("KPI Flat");
  await expect(page.getByTestId("report-row")).toContainText(occupancy![0]);
  const csv = await page.request.get("/api/v1/reports/kpi_summary.csv?period=this_month");
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain(`KPI Flat,${occupancy![0]},`);
  const xlsx = await page.request.get("/api/v1/reports/kpi_summary.xlsx?period=this_month");
  expect(xlsx.headers()["content-type"]).toContain("spreadsheetml.sheet");
  const pdf = await page.request.get("/api/v1/reports/production_by_day.pdf?period=this_month");
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  // every day from the one the listing joined on, the last one too
  await page.goto(`/reports/production_by_day?from=${month}-01&to=${lastOf(now)}`);
  const daysHere = Number(lastOf(now).slice(8)) - now.getUTCDate() + 1;
  await expect(page.getByTestId("report-row")).toHaveCount(daysHere);

  // the same every month, by mail
  await page.goto("/reports/kpi_summary");
  await expect(page.getByTestId("mail-to")).toHaveValue(`rev-${stamp}@example.com`);
  await page.getByTestId("mail-to").fill(`boss-${stamp}@example.com`);
  await page.getByTestId("save-mail").click();
  await expect(page.getByTestId("mail-answer")).toBeVisible();
  await page.goto("/reports");
  await expect(page.getByTestId("mail-row")).toContainText("Properties compared");
  await expect(page.getByTestId("mail-row")).toContainText(`boss-${stamp}@example.com`);

  // alerts: a single-unit listing with empty nights within 7 days is below 40 %
  await page.goto("/alerts");
  await expect(page.getByTestId("alert-item").first()).toHaveAttribute(
    "data-type",
    "low_occupancy",
  );
  // wait for the action to commit: with a pooled database the list page can otherwise render first
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/alerts")),
    page.getByTestId("action-alert").first().click(),
  ]);
  await page.goto("/alerts?state=actioned");
  await expect(page.getByTestId("alert-item").first()).toHaveAttribute("data-state", "actioned");

  // perf budget (spec 11 §11.6): the portfolio dashboard over 200 listings
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 200, days: 60 },
  });
  expect(seeded.ok()).toBeTruthy();
  await request.post("/api/v1/test/drain", { data: { orgId, rollups: true } });
  for (const [path, shows, rows] of [
    ["/reports", "league-table", 0],
    ["/reports/kpi_summary", "report-row", 200],
  ] as const) {
    const started = Date.now();
    await page.goto(path);
    await expect(page.getByTestId(shows).first()).toBeVisible();
    const ms = Date.now() - started;
    expect(await page.getByTestId("report-row").count(), path).toBeGreaterThanOrEqual(rows);
    expect(ms, path).toBeLessThan(2000);
  }
});
