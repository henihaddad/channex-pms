import { expect, test, type Browser, type Page } from "@playwright/test";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";

/**
 * Guest money (spec 10 §10.4c; personas: the owner-operator, `finance`, the guest): the host takes a
 * ready-made payment plan and sees it on an example stay; a guest reads every day and amount before
 * they pay the first, the reservation says the same, and a plan that changes later changes nothing
 * for them. Money that moves on its own day needs a clock: `booking-money.int.test.ts` has one.
 */
test.use({ actionTimeout: 30_000 });

const moves = (page: Page, kind: string) => page.locator(`li[data-move="${kind}"]`);
/** "€1,234.50" → 123450. */
const minor = (text: string | null) =>
  Math.round(Number((text ?? "").replace(/[^\d.]/g, "")) * 100);
const euros = (m: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(m / 100);

/** Somebody in a browser of their own. */
const somebody = async (browser: Browser): Promise<Page> => (await browser.newContext()).newPage();

/** From the search to the checkout of the first room that is offered. */
async function checkout(guest: Page, place: string, from: number, to: number): Promise<void> {
  await guest.goto(`/book/${place}?arrival=${lisbonDay(from)}&departure=${lisbonDay(to)}&adults=2`);
  await guest.getByTestId("book-offer").first().click();
  await expect(guest.getByTestId("quote")).toBeVisible();
}

/** Who is staying, the card, the terms, and the button. */
async function bookWith(guest: Page, email: string, card: string): Promise<void> {
  await guest.getByLabel("First name").fill("Ana");
  await guest.getByLabel("Last name").fill("Silva");
  await guest.getByLabel("Email", { exact: true }).fill(email);
  await guest.getByLabel("Card", { exact: true }).fill(card);
  await guest.getByTestId("accept-terms").check();
  await guest.getByTestId("confirm-booking").click();
}

test("a payment plan: seen on an example, agreed to by the guest, kept when it changes", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `plan-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);

  // a ready-made plan, changed, with the example following every key
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-part_now").click();
  const editor = page.getByTestId("plan-editor");
  const preview = page.getByTestId("plan-preview");
  await hydrated(editor.getByTestId("part-share-value").first());
  await expect(editor.getByTestId("plan-part")).toHaveCount(2);
  await preview.getByTestId("example-price").fill("1000");
  await editor.getByTestId("part-share-value").first().fill("40");
  await expect(preview.getByTestId("example-days")).toContainText("€400.00");
  await expect(preview.getByTestId("example-days")).toContainText("€600.00");
  await expect(preview.getByTestId("example-sentences")).toContainText("we take €600.00 on");
  await editor.getByTestId("part-share-value").first().fill("140");
  await editor.getByTestId("save-plan").click();
  await expect(editor).toContainText("add up to more than 100%");
  await editor.getByTestId("part-share-value").first().fill("40");
  await editor.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();
  await expect(page.getByTestId("plan-row")).toContainText("40% when they book");
  await expect(page.getByTestId("plan-row")).toContainText("the rest 30 days before arrival");

  // the host's own words, for whoever would rather not pay by card
  const words = "By transfer to PT50 0002 0123, with your booking number.";
  await page.getByTestId("how-to-pay-text").fill(words);
  await page.getByTestId("save-how-to-pay").click();
  await expect(main(page)).toContainText("Saved.");

  // the guest reads every day of payment, and agrees to it, before they pay the first
  const guest = await somebody(browser);
  await checkout(guest, alfama, 60, 63);
  const total = minor(await guest.getByTestId("quote-total").textContent());
  const first = minor(await guest.getByTestId("quote-due").textContent());
  expect(first).toBe(Math.round(total * 0.4));
  await expect(guest.getByTestId("quote-later")).toHaveText(euros(total - first));
  await expect(guest.getByTestId("checkout-form")).toContainText(
    `we take ${euros(total - first)} on`,
  );
  await expect(guest.getByTestId("checkout-form")).toContainText("I agree that the later amounts");
  await bookWith(guest, `ana-${slug}@example.com`, "tok_visa");
  await expect(guest.getByTestId("booking-confirmed")).toBeVisible();
  await expect(guest.getByTestId("confirmed-money")).toContainText(euros(total - first));

  // the reservation says the same, in words
  await page.goto("/reservations");
  await page.locator('[data-testid="reservations-table"] tbody tr a').first().click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  await expect(moves(page, "received")).toContainText(euros(first));
  await expect(moves(page, "planned")).toContainText(euros(total - first));
  await expect(moves(page, "planned")).toContainText("30 days before arrival");
  await expect(moves(page, "unplanned")).toHaveCount(0);
  const stay = page.url();

  // a plan that is switched off is not what the next guest reads; who has booked keeps theirs
  await page.goto("/financials/payment-plans");
  const off = page.getByTestId("plan-switch");
  await hydrated(off);
  await off.click();
  await expect(page.getByTestId("plan-row")).toContainText("Switched off");
  await checkout(guest, alfama, 70, 73);
  await expect(guest.getByTestId("checkout-form")).not.toContainText("we take");
  await page.goto(stay);
  await expect(moves(page, "planned")).toContainText(euros(total - first));

  // the page a payment link opens takes a card, and says how else to pay
  await hydrated(page.getByTestId("ask-payment"));
  await page.getByTestId("ask-payment").click();
  const dialog = page.getByTestId("money-dialog");
  await dialog.getByTestId("money-amount").fill("50");
  await dialog.getByTestId("ask-email").uncheck();
  await dialog.getByTestId("money-submit").click();
  await guest.goto(new URL(await dialog.getByTestId("payment-url").inputValue()).pathname);
  await expect(guest.getByTestId("how-to-pay")).toContainText("Other ways to pay");
  await expect(guest.getByTestId("how-to-pay")).toContainText(words);
});

test("nobody pays twice: an answer that got lost, a check by the bank, a page that was closed", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `twice-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  const rows = page.locator('[data-testid="reservations-table"] tbody tr');
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-part_now").click();
  await hydrated(page.getByTestId("part-share-value").first());
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();

  // the card is charged and the answer gets lost: the page says so, looks again by itself, finds it
  const ana = await somebody(browser);
  await checkout(ana, alfama, 60, 63);
  const kept = ana.url();
  await bookWith(ana, `ana-${slug}@example.com`, "tok_lost");
  await expect(ana.getByTestId("payment-waiting")).toContainText("do not pay again");
  await expect(ana.getByTestId("confirm-booking")).toHaveCount(0);
  await expect(ana.getByTestId("booking-confirmed")).toBeVisible();
  const reference = (await ana.getByTestId("booking-reference").textContent()) ?? "";
  // the checkout opened again is the booking, not another payment
  await ana.goto(kept);
  await expect(ana.getByTestId("booking-reference")).toHaveText(reference);

  // the bank wants to check; they take another card, and what they typed is still there
  const ben = await somebody(browser);
  await checkout(ben, alfama, 70, 73);
  await bookWith(ben, `ben-${slug}@example.com`, "tok_3ds");
  await expect(ben.getByTestId("complete-3ds")).toBeVisible();
  await ben.getByTestId("pay-anew").click();
  await expect(ben.getByLabel("First name")).toHaveValue("Ana");
  await bookWith(ben, `ben-${slug}@example.com`, "tok_visa");
  await expect(ben.getByTestId("booking-confirmed")).toBeVisible();

  // somebody closes the page while nobody knows: the booking is made without them
  const cleo = await somebody(browser);
  await checkout(cleo, alfama, 80, 83);
  await bookWith(cleo, `cleo-${slug}@example.com`, "tok_lost");
  await expect(cleo.getByTestId("payment-waiting")).toBeVisible();
  await cleo.close();
  await request.post("/api/v1/test/drain", { data: { orgId, paymentsNow: true } });
  await page.goto("/reservations");
  await expect(rows).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    await page.goto("/reservations");
    await rows.nth(i).getByRole("link").first().click();
    await expect(page.getByTestId("reservation-detail")).toBeVisible();
    await expect(moves(page, "received")).toHaveCount(1);
  }

  // the page of a payment link does the same, and the office sees that it is being paid
  await hydrated(page.getByTestId("ask-payment"));
  await page.getByTestId("ask-payment").click();
  const dialog = page.getByTestId("money-dialog");
  await dialog.getByTestId("money-amount").fill("50");
  await dialog.getByTestId("ask-email").uncheck();
  await dialog.getByTestId("money-submit").click();
  const link = new URL(await dialog.getByTestId("payment-url").inputValue()).pathname;
  await ana.goto(link);
  await ana.getByLabel("Card", { exact: true }).fill("tok_3ds");
  await ana.getByTestId("pay").click();
  await expect(ana.getByTestId("complete-3ds")).toBeVisible();
  await page.reload();
  await expect(moves(page, "planned").filter({ hasText: "is not through yet" })).toHaveCount(1);
  await ana.getByTestId("complete-3ds").click();
  await expect(ana.getByTestId("payment-page")).toHaveAttribute("data-state", "paid");
  await page.reload();
  await expect(moves(page, "received")).toHaveCount(2);
});
