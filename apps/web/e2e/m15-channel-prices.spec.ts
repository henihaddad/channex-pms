import { expect, test, type Page } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * Prices on each channel and direct discounts (spec 06 §6.6a, spec 10 BE-12): the host says
 * what a channel keeps, adds enough to cover it, and the page only says "on Booking.com" once
 * the channel has it. The guest on the host's own site sees the lower price, and a longer stay
 * gets the discount it earns.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`markup-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Markup Co");
  await page.getByLabel("Web address").fill(`markup-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("a fee is covered on the channel, and the guest who books direct pays less", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 90, titles: ["Harbour Loft"], rooms: [1] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()) as { channelPrices: { sent: number; failed: number } };
  };
  await drain();
  const [home] = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
  }[];

  // nothing to price before a channel is connected
  await page.goto("/channels/prices");
  await expect(page.getByTestId("prices-page")).toHaveCount(0);
  await page.goto(`/channels/new?propertyId=${home!.id}`);
  await pickOption(page, { label: "Channel" }, { value: "BookingCom" });
  await page.getByTestId("wizard-next").click();
  await page.getByTestId("field-hotel_id").fill("12345");
  await page.getByTestId("wizard-test").click();
  await expect(page.getByText("Connection works.")).toBeVisible();
  await page.getByTestId("wizard-load").click();
  await expect(page.getByTestId("mapping-editor")).toBeVisible();
  await page.getByTestId("wizard-create").click();
  await page.getByTestId("wizard-activate").click();
  await expect(page.getByText(/Prices and availability are on their way/)).toBeVisible();
  await drain();

  // no bookings yet, so the host types the fee; covering 15 % of a raised price takes 17.65 %
  await page.goto("/channels/prices");
  const row = page.getByTestId("price-row");
  const cell = row.getByTestId("cell-booking_com");
  await expect(cell.getByTestId("standing")).toHaveCount(0);
  await page.getByTestId("fee-booking_com").fill("15");
  await expect(page.getByTestId("you-keep")).toContainText("€68");
  await page.getByTestId("keep-price-booking_com").click();
  await expect(cell.getByTestId("add-booking_com")).toHaveValue("17.65");
  await expect(page.getByTestId("guest-pays")).toContainText("€94.12");
  await expect(page.getByTestId("channel-keeps")).toContainText("€14.12");
  await expect(page.getByTestId("you-keep")).toContainText("€80");

  // a number that is no percentage cannot be saved
  await cell.getByTestId("add-booking_com").fill("ten");
  await expect(page.getByTestId("save-prices")).toBeDisabled();
  await cell.getByTestId("add-booking_com").fill("17,65");
  await page.getByTestId("save-prices").click();
  await expect(cell.getByTestId("standing")).toHaveAttribute("data-standing", "sending");
  expect((await drain()).channelPrices).toEqual({ sent: 1, failed: 0 });
  // the page looks again by itself
  await expect(cell.getByTestId("standing")).toHaveAttribute("data-standing", "on", {
    timeout: 15_000,
  });
  await page.reload();
  await expect(page.getByTestId("fee-booking_com")).toHaveValue("15");
  await expect(cell.getByTestId("add-booking_com")).toHaveValue("17.65");
  await expect(page.getByTestId("prices-save-bar")).toHaveCount(0);

  // the host's own site: open for booking, 10 % off a week, and a code worth less than that
  await page.goto(`/properties/${home!.id}/booking-engine`);
  await page.getByTestId("toggle-engine").click();
  await expect(page.getByTestId("engine-state")).toHaveAttribute("data-enabled", "1");
  await page.locator('input[name="code"]').fill("small5");
  await page.locator('input[name="value"]').fill("5");
  await page.getByTestId("add-promo").click();
  await expect(page.getByTestId("promo-row")).toContainText("SMALL5");
  await page.goto(`/calendar/settings?propertyId=${home!.id}`);
  await expect(page.locator("#markup")).toContainText("17.65%");
  await page.locator('input[name="weekly"]').fill("10");
  await page.getByRole("button", { name: /^Save$/ }).click();
  await expect(page.locator('input[name="weekly"]')).toHaveValue(/10/);

  const guest = await (await browser.newContext()).newPage();
  const stay = (nights: number, promo = "") =>
    `org=${orgId}&arrival=${day(20)}&departure=${day(20 + nights)}&adults=2${promo}`;
  await guest.goto(`/book?${stay(2)}`);
  const card = guest.getByTestId("storefront-card");
  await expect(card).toContainText("€80");
  await expect(card.getByTestId("card-compare")).toContainText("€94.12 on Booking.com");
  await expect(card.getByTestId("card-discount")).toHaveCount(0);

  await guest.goto(`/book?${stay(7)}`);
  await expect(card.getByTestId("card-discount")).toContainText("10% off for a week or more");
  await expect(card).toContainText("€72");
  // a week may be cheaper there too, so nothing is claimed about it
  await expect(card.getByTestId("card-compare")).toHaveCount(0);

  await guest.goto(`/book/${home!.id}?${stay(7, "&promo=small5")}`);
  await expect(guest.getByTestId("quote-discount")).toContainText("€56");
  await expect(guest.getByTestId("code-beaten")).toBeVisible();
  await guest.getByTestId("book-offer").click();
  await expect(guest.getByTestId("quote")).toContainText("10% off for a week or more");

  // back to the calendar's own price on the channel
  await page.goto("/channels/prices");
  await cell.getByTestId("add-booking_com").fill("0");
  await page.getByTestId("save-prices").click();
  await expect(cell.getByTestId("standing")).toHaveAttribute("data-standing", "sending");
  await page.getByTestId("undo-prices").click();
  await expect(cell.getByTestId("add-booking_com")).toHaveValue("17.65");
  await expect(cell.getByTestId("standing")).toHaveAttribute("data-standing", "on");
});
