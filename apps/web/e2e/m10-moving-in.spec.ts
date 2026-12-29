import { expect, test, type Page } from "@playwright/test";
import { hydrated, lisbonDay, main, signUp } from "./sample";

/**
 * A listing that lived elsewhere before (spec 05 §5.3a). It comes with the prices and the closed
 * nights it has, and nothing goes on sale because it moved.
 */
interface Night {
  date: string;
  priceMinor: number | null;
  stopSell: boolean;
}
/** The nights of the one rate of a place, as our own calendar has them. */
async function nightsOf(page: Page, propertyId: string, first: string, last: string) {
  const q = new URLSearchParams({ propertyId, firstNight: first, lastNight: last });
  const r = await page.request.get(`/api/v1/ari/calendar?${q.toString()}`);
  expect(r.status()).toBe(200);
  const { properties } = (await r.json()) as {
    properties: { roomTypes: { ratePlans: { nights: Night[] }[] }[] }[];
  };
  return properties[0]!.roomTypes[0]!.ratePlans[0]!.nights;
}
const propertyIn = (url: string) => url.split("/properties/")[1]!.split(/[?#/]/)[0]!;

test("a listing from elsewhere comes with its prices and closed nights", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const orgId = await signUp(page, "Rui", `rui-${Date.now().toString(36)}`);
  const [shut, open] = [lisbonDay(5), lisbonDay(6)];
  const there = await request.post("/api/v1/test/remote-property", {
    data: { title: "Casa do Rio", rate: 13_500, closed: [shut] },
  });
  test.skip(there.status() === 404, "test hooks disabled");
  const { propertyId: remote } = (await there.json()) as { propertyId: string };

  await page.goto("/properties");
  const id = page.getByLabel("Channex property ID");
  await hydrated(id);
  await id.fill(remote);
  await page.getByRole("button", { name: "Adopt" }).click();
  await expect(main(page).getByRole("status")).toContainText("Its rooms and rates are here");
  // a second time it is refused, by somebody else as well as by us
  await id.fill(remote);
  await page.getByRole("button", { name: "Adopt" }).click();
  await expect(main(page).getByRole("alert")).toBeVisible();

  await request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 });
  await page.goto("/properties");
  await expect(page.locator('li[data-state="live"]')).toHaveCount(1);
  const home = page.getByRole("link", { name: "Casa do Rio" }).first();
  const propertyId = propertyIn((await home.getAttribute("href"))!);
  expect(await nightsOf(page, propertyId, shut, open)).toMatchObject([
    { date: shut, priceMinor: 13_500, stopSell: true },
    { date: open, priceMinor: 13_500, stopSell: false },
  ]);

  // and the calendar shows both
  await page.goto(`/calendar?propertyId=${propertyId}&days=14`);
  await expect(main(page).getByTestId("grid-stats")).toContainText("loaded in", {
    timeout: 60_000,
  });
  await expect(main(page)).toContainText("135");

  // an Airbnb listing is shown field by field before anything of it is written
  await page.goto("/channels");
  await page.getByTestId("connect-airbnb").click();
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page).toHaveURL(/\/channels\/[0-9a-f-]+$/);

  await page.goto("/properties/import?listing=10000002&property=new");
  const table = page.getByTestId("import-diff");
  const row = (field: string) => table.getByTestId("diff-row").filter({ hasText: field }).first();
  await expect(row("Nightly prices")).toContainText("nights priced");
  // the stand-in listing is closed on the 15th of every month
  await expect(row("Bookings and blocked nights")).toContainText("12 nights closed here too");
  await expect(table).not.toContainText("{");

  await hydrated(page.getByTestId("import-exactly"));
  await page.getByTestId("import-exactly").click();
  await page.waitForURL(/\/properties\/[0-9a-f-]{36}/);
  const nights = await nightsOf(page, propertyIn(page.url()), lisbonDay(0), lisbonDay(40));
  expect(nights).toHaveLength(41);
  for (const n of nights) expect(n.stopSell, n.date).toBe(n.date.endsWith("-15"));
  // 95 a night, 115 at the weekend, and nothing we made up
  expect(new Set(nights.map((n) => n.priceMinor))).toEqual(new Set([9_500, 11_500]));
});
