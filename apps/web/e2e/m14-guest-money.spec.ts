import { expect, test, type Page } from "@playwright/test";

/**
 * Guest money (spec 10 §10.4c, §10.4d, spec 08 §8.9, spec 11 §11.6; personas: host, guest, front
 * desk, bookkeeper): the host takes a ready payment plan; a guest pays the first part at the
 * checkout, reads when the rest is due and pays it early on their own page; the desk adds a charge
 * and sends the link, writes down cash, gives part of it back to the card with a reason; cancelling
 * says what goes back before it does it; the list of transactions and its spreadsheet hold it all.
 * Money that moves on its own day needs a clock: `guest-money.int.test.ts` has one.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Mia");
  await page.getByLabel("Email").fill(`mia-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Money Co");
  await page.getByLabel("Web address").fill(`money-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
test.use({ actionTimeout: 30_000 });

const plus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
/** "€1,234.50" → 123450. */
const minor = (text: string | null) =>
  Math.round(Number(/-?€([\d,]+(?:\.\d\d)?)/.exec(text ?? "")![1]!.replace(/,/g, "")) * 100);
const euros = (cents: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(cents / 100);

test("a plan collects by itself, the guest pays, the desk gives back, the books agree", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, stamp);
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip((await drain()).status() === 404, "test hooks disabled");

  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Money Flat");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible({ timeout: 90_000 });
  const propertyId = page.url().split("/properties/")[1]!.split(/[/?]/)[0]!;
  await drain();
  await page.goto(`/properties/${propertyId}/booking-engine`);
  await page.getByTestId("toggle-engine").click();
  await expect(page.getByTestId("engine-state")).toHaveAttribute("data-enabled", "1");

  // a ready plan: 30% now, the rest before arrival; the editor shows it on an example stay
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-part_now").click();
  await expect(page.getByTestId("plan-part")).toHaveCount(2);
  await expect(page.getByTestId("plan-preview")).toContainText("€");
  await page.getByTestId("plan-keep-card").check();
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();
  await expect(page.getByTestId("plan-row")).toHaveCount(1);

  // the guest reads every day of payment before they pay the first
  const guestCtx = await browser.newContext();
  const guest = await guestCtx.newPage();
  await guest.goto(`/book/${propertyId}?arrival=${plus(60)}&departure=${plus(63)}&adults=2`);
  await guest.getByTestId("book-offer").click();
  const total = minor(await guest.getByTestId("quote-total").textContent());
  const first = minor(await guest.getByTestId("quote-due").textContent());
  expect(first).toBe(Math.round(total * 0.3));
  await expect(guest.getByTestId("pay-days")).toContainText(euros(total - first));
  const guestEmail = `ana-${stamp}@example.com`;
  await guest.getByLabel("First name").fill("Ana");
  await guest.getByLabel("Last name").fill("Silva");
  await guest.getByLabel("Email", { exact: true }).fill(guestEmail);
  await guest.getByLabel("Card", { exact: true }).fill("tok_visa");
  await guest.getByTestId("accept-terms").check();
  await guest.getByTestId("confirm-booking").click();
  await expect(guest.getByTestId("booking-confirmed")).toBeVisible();

  // the desk sees the same, and that nobody has to do anything
  await page.goto("/reservations");
  await page.locator('[data-testid="reservations-table"] tbody tr a').first().click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  const stay = page.url().split("?")[0]!.split("#")[0]!;
  const payments = page.getByTestId("payments").locator("li");
  await expect(payments).toHaveCount(2);
  await expect(payments.nth(0)).toHaveAttribute("data-state", "done");
  await expect(payments.nth(1)).toHaveAttribute("data-state", "later");
  await expect(payments.nth(1)).toContainText(euros(total - first));
  await expect(page.getByTestId("money-next")).not.toHaveAttribute("data-turn", "ours");

  // the guest pays the rest early, on the page every message about money leads to
  const mail = (await (
    await request.get(
      `/api/v1/test/last-mail?template=booking_confirmation&to=${encodeURIComponent(guestEmail)}`,
    )
  ).json()) as { mail: { params: { portalUrl: string } } };
  const portal = new URL(mail.mail.params.portalUrl);
  await guest.goto(portal.pathname + portal.search);
  await expect(guest.getByTestId("payment-tile")).toBeVisible();
  await guest.getByTestId("open-payment").click();
  await expect(guest.getByTestId("pay-lines")).toContainText(euros(total - first));
  await expect(guest.getByTestId("kept-card")).toContainText("4242");
  await guest.getByTestId("pay-stay-early").click();
  await guest.getByLabel("Card", { exact: true }).fill("tok_visa");
  await guest.getByTestId("pay-stay-submit").click();
  await expect(guest.getByTestId("pay-stay-answer")).toContainText(euros(total - first));
  await expect(guest.getByTestId("pay-moves").locator("li")).toHaveCount(2);

  // a charge added at the desk is owed at once; the link goes out, and cash is written down
  await page.goto(stay);
  await expect(page.getByTestId("money-state")).toHaveAttribute("data-state", "paid");
  await page.getByTestId("charges").click();
  const folio = page.getByTestId("folio").first();
  await folio.locator("input[name=description]").fill("Late check-out");
  await folio.locator("input[name=amount]").first().fill("30");
  await folio.getByRole("button", { name: "Add charge" }).click();
  await expect(page.getByTestId("ask-to-pay")).toContainText("€30.00");
  await page.getByTestId("ask-to-pay").click();
  await expect(page.getByTestId("money-answer")).toBeVisible();
  await guest.reload();
  await expect(guest.getByTestId("pay-stay-submit")).toContainText("€30.00");
  await page.getByTestId("record-payment").click();
  await expect(page.getByTestId("payment-amount")).toHaveValue("30");
  await page.getByTestId("save-payment").click();
  await expect(page.getByTestId("money-state")).toHaveAttribute("data-state", "paid");
  await expect(payments).toHaveCount(3);

  // charging the kept card asks for the password in the same dialog (spec 02 §2.6)
  const forgetPassword = () => page.request.post("/api/v1/test/forget-password");
  await forgetPassword();
  await page.reload();
  await page.getByTestId("charges").click();
  await folio.locator("input[name=description]").fill("Airport pick-up");
  await folio.locator("input[name=amount]").first().fill("25");
  await folio.getByRole("button", { name: "Add charge" }).click();
  await page.getByTestId("charge-card").click();
  const dialog = page.getByRole("dialog").filter({ hasText: "€25.00" });
  await dialog.getByLabel("Your password").fill("correct horse battery staple");
  await page.getByTestId("charge-card-confirm").click();
  await expect(page.getByTestId("money-answer")).toContainText("€25.00");
  await expect(page.getByTestId("money-state")).toHaveAttribute("data-state", "paid");
  await expect(payments).toHaveCount(4);

  // giving back: more than was paid too much needs a reason, and the page says where it goes; the
  // password is asked for over the page, and what was typed is still there
  await forgetPassword();
  await page.reload();
  await page.getByTestId("give-back").click();
  await page.getByTestId("give-back-amount").fill("20");
  await expect(page.getByTestId("give-back-effects")).toContainText("€20.00");
  await page.getByTestId("give-back-submit").click();
  await page.getByTestId("identity-password").fill("correct horse battery staple");
  await page.getByTestId("identity-confirm").click();
  await expect(page.getByTestId("money-out-problem")).toContainText(/why|reason/i);
  await expect(page.getByTestId("give-back-amount")).toHaveValue("20");
  await page.getByTestId("give-back-reason").fill("The shower was cold on the first day");
  await page.getByTestId("give-back-submit").click();
  await expect(page.getByTestId("money-out-done")).toContainText("€20.00");
  await guest.reload();
  await expect(guest.getByTestId("pay-moves").locator("li")).toHaveCount(5);

  // cancelling says before it happens what is kept and what goes back, and by which way
  await page.goto(stay);
  await page.getByTestId("cancel-reservation").click();
  await expect(page.getByTestId("cancel-reservation-effect")).toContainText("€");
  await page.getByTestId("cancel-reservation-confirm").click();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
  await expect(page.getByTestId("stay-closed")).toBeVisible();
  // what came by card is already on its way; the cash is for somebody to hand over
  await expect(page.getByTestId("money-state")).toHaveAttribute("data-state", "back");
  await expect(page.getByTestId("money-state")).toContainText("€30.00");
  await page.goto("/");
  await expect(page.getByTestId("dashboard")).toContainText("Give €30 back to a guest");
  await page.goto("/financials");
  await expect(page.getByTestId("to-give-back")).toContainText("Ana Silva");

  // the bookkeeper: every move once, the sums, and the same rows in a spreadsheet
  await page.goto("/financials/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(8);
  await expect(page.getByTestId("transaction-sums")).toContainText(euros(total + 3_000 + 2_500));
  const csv = await page.request.get("/api/v1/transactions/export");
  expect(csv.status()).toBe(200);
  const rows = (await csv.text()).trim().split("\r\n");
  expect(rows).toHaveLength(9);
  await guestCtx.close();
});
