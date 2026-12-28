import { expect, test, type Page } from "@playwright/test";

/**
 * Opportunities (spec 11 §11.8): a host sees on Today that something is worth doing, does it with
 * one press, takes it back, hides what is not worth it, and asks a guest to stay longer in the
 * guest's own language. On the sample portfolio, which has one listing nobody looked at for a while.
 */
async function openSample(page: Page, stamp: string): Promise<void> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Olga");
  await page.getByLabel("Email").fill(`olga-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("River Stays");
  await page.getByLabel("Web address").fill(`river-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  await page.getByTestId("sample-open").click();
  await expect(page.getByTestId("sample-banner")).toBeVisible({ timeout: 90_000 });
}

interface Listed {
  opportunityId: string;
  propertyId: string;
  property: string;
  nights: string[];
  length: number;
  minStay: number;
}

test("money left on the table: done in one press, undone, hidden, and asked for", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await openSample(page, Date.now().toString(36));
  const list = async (kind: string) =>
    (
      (await (await page.request.get(`/api/v1/opportunities?kind=${kind}&limit=100`)).json()) as {
        opportunities: Listed[];
      }
    ).opportunities;

  // Today names the most useful ones; the page has them all
  await page.goto("/");
  await expect(page.getByTestId("worth-doing")).toBeVisible();
  await page.getByTestId("all-opportunities").click();
  await expect(page).toHaveURL(/\/opportunities$/);
  await expect(page.getByTestId("stat-free")).toContainText("up to €");
  await expect(page.getByTestId("group-unpaid")).toBeVisible();

  // a gap nobody can book: the button writes what the row says, on those nights only
  const gaps = page.getByTestId("group-gap");
  const notice = page.getByTestId("opportunity-notice");
  const gap = (await list("gap")).find((g) => g.property === "Tavira Old Town");
  const row = gaps.locator(`[data-key="${gap!.opportunityId.split("@")[0]!}"]`);
  // the four that bring the most are listed first, and which those are changes with the day
  if (!(await row.isVisible())) await gaps.locator("summary").click();
  await expect(row).toContainText(`Minimum stay ${String(gap!.minStay)} nights →`);
  const minStay = async () => {
    const q = new URLSearchParams({
      propertyId: gap!.propertyId,
      firstNight: gap!.nights[0]!,
      lastNight: gap!.nights[0]!,
    });
    const body = await (await page.request.get(`/api/v1/ari/calendar?${q.toString()}`)).text();
    return Number(/"minStay":(\d+)/.exec(body)?.[1]);
  };
  expect(await minStay()).toBe(gap!.minStay);
  await row.getByTestId("take-opportunity").click();
  await expect(notice).toContainText("Tavira Old Town");
  await expect(row).toHaveCount(0);
  expect(await minStay()).toBe(gap!.length);
  await expect(page.getByTestId("done-opportunities")).toContainText("Tavira Old Town");

  // and back, with everything as it was
  await notice.getByTestId("undo-opportunity").click();
  await expect(row).toHaveCount(1);
  expect(await minStay()).toBe(gap!.minStay);

  // a button pressed on a page that is out of date writes nothing
  const stale = await page.request.post("/api/v1/opportunities/take", {
    data: { propertyId: gap!.propertyId, opportunityId: `${gap!.opportunityId}9` },
  });
  expect(stale.status()).toBe(409);

  // closed for a reason somebody knows: not now, and not again
  const closed = page.getByTestId("group-closed");
  await closed.getByTestId("hide-opportunity").click();
  await expect(notice).toBeVisible();
  await expect(closed).toHaveCount(0);
  await notice.getByTestId("undo-opportunity").click();
  await expect(closed).toBeVisible();

  // a guest who could stay longer: the message is written, a person reads it and sends it
  const before = (await list("extend")).length;
  await page.getByTestId("write-to-guest").first().click();
  await expect(page).toHaveURL(/\/inbox\?/);
  const body = page.getByTestId("guest-body");
  await expect(body).not.toHaveValue("");
  await page.getByTestId("send-guest").click();
  await expect(body).toHaveValue("");
  await expect.poll(async () => (await list("extend")).length).toBeLessThan(before);
  await page.goto("/opportunities");
  await expect(page.getByTestId("done-opportunities")).toContainText("asked to stay longer");
});
