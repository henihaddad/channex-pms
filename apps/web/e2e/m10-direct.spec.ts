import { expect, test, type Page } from "@playwright/test";
import { fillDate, pickOption } from "./ui";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";

/**
 * The money of one reservation (spec 08 §8.2, §8.4 and spec 10 §10.4b): a booking taken by phone is
 * paid by link, in cash and with a deposit, and what is still to be paid follows every step; a
 * guest who never came and a card that does not work are told to the channel from the same page.
 */
const dialog = (page: Page) => page.getByTestId("money-dialog");
const moves = (page: Page, kind: string) => page.locator(`li[data-move="${kind}"]`);
/** "€1,234.50" → 123450. */
const minor = (text: string) => Number(text.replace(/[^\d.-]/g, "").replace(".", ""));
const euros = (m: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" }).format(m / 100);

test("a phone booking: a link, cash, a deposit, something given back, and the rest follows", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `money-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Marta", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });

  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Alfama Loft" },
  );
  await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).not.toHaveCount(0);
  await fillDate(page, "arrivalDate", lisbonDay(40));
  await fillDate(page, "departureDate", lisbonDay(44));
  await page.getByLabel("Full name").fill("Clara Vidal");
  await page.getByLabel("Email", { exact: true }).fill(`clara-${slug}@example.com`);
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();

  const total = minor((await page.getByTestId("bill-total").textContent()) ?? "");
  expect(total).toBeGreaterThan(20_000);
  await expect(moves(page, "unplanned")).toContainText(euros(total));

  // 1. a part of it by link: the page opens without signing in and takes the card
  await hydrated(page.getByTestId("ask-payment"));
  await page.getByTestId("ask-payment").click();
  await dialog(page).getByTestId("money-amount").fill("100");
  await dialog(page).locator('input[name="note"]').fill("First part");
  await dialog(page).getByTestId("ask-write").uncheck();
  await dialog(page).getByTestId("money-submit").click();
  const url = await dialog(page).getByTestId("payment-url").inputValue();
  expect(url).toMatch(/\/pay\//);
  await page.keyboard.press("Escape");
  await expect(moves(page, "planned")).toContainText("First part");
  await expect(moves(page, "unplanned")).toContainText(euros(total - 10_000));

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(new URL(url).pathname);
  await expect(guest.getByTestId("payment-page")).toHaveAttribute("data-state", "open");
  await expect(guest.getByTestId("payment-page")).toContainText("€100.00");
  await expect(guest.getByTestId("payment-page")).toContainText("Alfama Loft");
  await guest.getByLabel("Card").fill("tok_decline");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("declined")).toBeVisible();
  await guest.getByLabel("Card").fill("tok_visa");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("payment-page")).toHaveAttribute("data-state", "paid");

  await page.reload();
  await expect(moves(page, "received")).toContainText("First part");
  await expect(moves(page, "planned")).toHaveCount(0);

  // 2. the rest in cash: the amount is there already
  await hydrated(page.getByTestId("record-payment"));
  // the keys listen a moment after the buttons do
  await expect(async () => {
    await page.keyboard.press("$");
    await expect(dialog(page)).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(dialog(page).getByTestId("money-amount")).toHaveValue(
    ((total - 10_000) / 100).toFixed(2).replace(/\.00$/, ""),
  );
  await dialog(page).locator('select[name="method"]').selectOption("cash");
  await dialog(page).getByTestId("money-submit").click();
  await expect(dialog(page)).toBeHidden();
  await expect(moves(page, "received")).toHaveCount(2);
  await expect(moves(page, "unplanned")).toHaveCount(0);
  await expect(main(page).getByText("Paid", { exact: true })).toBeVisible();

  // 3. something more on the bill, and off again
  await page.getByTestId("add-charge").click();
  await dialog(page).locator('input[name="description"]').fill("Late check-out");
  await dialog(page).getByTestId("money-amount").fill("30");
  await dialog(page).getByTestId("money-submit").click();
  await expect(page.getByTestId("bill-total")).toHaveText(euros(total + 3_000));
  await expect(moves(page, "unplanned")).toContainText("€30.00");
  await page.getByTestId("remove-charge").click();
  await page.getByTestId("remove-charge-confirm").click();
  await expect(page.getByTestId("bill-total")).toHaveText(euros(total));
  await expect(moves(page, "unplanned")).toHaveCount(0);

  // 4. a deposit is the guest's money: handed over in cash, no part of the bill, and given back
  const deposit = page.getByTestId("deposit");
  const about = page.getByTestId("deposit-dialog");
  await deposit.getByTestId("ask-deposit").click();
  await about.getByTestId("money-amount").fill("200");
  await about.getByTestId("money-submit").click();
  await expect(deposit).toHaveAttribute("data-state", "asked");
  await deposit.getByTestId("deposit-by-hand").click();
  await about.getByTestId("money-submit").click();
  await expect(deposit).toHaveAttribute("data-state", "held");
  await expect(deposit).toContainText("With you: Cash");
  await expect(page.getByTestId("bill-total")).toHaveText(euros(total));
  await expect(main(page).getByText("Paid", { exact: true })).toBeVisible();
  // money moves: the password once more, over the dialog, which keeps what was typed (the one from
  // signing in counts for five minutes)
  await page.request.post("/api/v1/test/forget-password");
  await deposit.getByTestId("deposit-settle").click();
  await expect(about.getByTestId("deposit-effects")).toContainText("You hand back €200.00");
  await about.getByTestId("money-submit").click();
  const again = page.locator('dialog[open][data-testid="password-again"]');
  await again.locator('input[name="password"]').fill("not my password");
  await again.getByTestId("password-confirm").click();
  await expect(again).toContainText("not right");
  await again.locator('input[name="password"]').fill("correct horse battery staple");
  await again.getByTestId("password-confirm").click();
  await expect(again).toHaveCount(0);
  await expect(deposit).toHaveAttribute("data-state", "returned");

  // 5. part of the card payment goes back, and the stay costs that much less; no password now
  await moves(page, "received").filter({ hasText: "First part" }).getByTestId("give-back").click();
  await dialog(page).getByTestId("money-amount").fill("40");
  await dialog(page).locator('input[name="reason"]').fill("The shower was cold");
  await dialog(page).getByTestId("money-submit").click();
  await expect(moves(page, "returned")).toContainText("€40.00");
  await expect(page.getByTestId("bill-total")).toHaveText(euros(total - 4_000));
  await expect(main(page).getByText("Paid", { exact: true })).toBeVisible();

  // 6. one night more: the form says what it comes to and what is left to pay, and so does the bill
  const agreed = total - 4_000;
  await hydrated(page.getByTestId("change-dates"));
  await page.getByTestId("change-dates").click();
  const form = page.getByTestId("stay-dates");
  await form.getByTestId("stay-checkOut").fill(lisbonDay(45));
  const sums = form.locator('[data-part="total"] td');
  await expect(sums.first()).toHaveText(euros(agreed));
  const longer = minor((await sums.last().textContent()) ?? "");
  expect(longer).toBeGreaterThan(agreed);
  await expect(form.getByTestId("stay-plan")).toContainText(euros(longer - agreed));
  // a total agreed on the phone is everything the guest pays
  await form.getByRole("radio", { name: "Other" }).check({ force: true });
  await form.getByTestId("stay-total").fill("a lot");
  await expect(form.getByTestId("stay-dates-save")).toBeDisabled();
  await form.getByTestId("stay-total").fill(String(agreed / 100 + 50));
  await expect(form.getByTestId("stay-difference")).toHaveText("€50.00 more for the guest");
  await form.getByTestId("stay-dates-save").click();
  await expect(page.getByTestId("bill-total")).toHaveText(euros(agreed + 5_000));
  await expect(moves(page, "unplanned")).toContainText("€50.00");
  await page.getByTestId("toast-action").click();
  await expect(page.getByTestId("bill-total")).toHaveText(euros(agreed));
  await expect(moves(page, "unplanned")).toHaveCount(0);
  await drain();
  const { mail } = (await (
    await request.get(
      `/api/v1/test/last-mail?template=booking_confirmation&to=clara-${slug}@example.com`,
    )
  ).json()) as { mail: { params: Record<string, string> } };
  expect(mail.params).toMatchObject({ changed: "1", departure: lisbonDay(44) });

  // 7. cancelled in time: the card gets its money by itself, the cash is handed over and written down
  await page.getByTestId("cancel-reservation").click();
  await expect(page.getByTestId("cancel-money")).toContainText("free");
  await page.getByTestId("cancel-reservation-confirm").click();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
  await drain();
  await page.reload();
  await expect(moves(page, "returned").filter({ hasText: "€60.00" })).toBeVisible();
  await expect(page.getByTestId("guest-credit")).toContainText(euros(total - 10_000));
  await hydrated(page.getByTestId("guest-credit").getByRole("button"));
  await page.getByTestId("guest-credit").getByRole("button").click();
  await dialog(page).locator('input[name="reason"]').fill("Handed over at the desk");
  await dialog(page).getByTestId("money-submit").click();
  await expect(page.getByTestId("guest-credit")).toHaveCount(0);
});

test("a dead card and a guest who never came are told to Booking.com from the reservation", async ({
  page,
  request,
}) => {
  test.setTimeout(420_000);
  const slug = `absent-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Marta", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });
  const propertyId = await idOfAlfama(page);
  const booked = await request.post("/api/v1/test/booking", {
    data: {
      orgId,
      propertyId,
      guest: "Olivia Stone",
      nights: { [lisbonDay(0)]: 9_000, [lisbonDay(1)]: 9_000, [lisbonDay(2)]: 11_000 },
      card: true,
    },
  });
  expect(booked.status()).toBe(201);
  const { bookingId } = (await booked.json()) as { bookingId: string };

  await page.goto(`/reservations/${bookingId}`);
  // 1. the card
  await page.getByTestId("report-card").click();
  await page.getByTestId("report-card-confirm").click();
  await expect(page.getByTestId("card-report")).toHaveAttribute("data-state", "sending");
  await drain();
  // the page looks again by itself while an answer is on its way
  await expect(page.getByTestId("card-report")).toHaveAttribute("data-state", "accepted");
  await expect(page.getByTestId("report-card")).toHaveCount(0);

  // 2. nobody came: what it costs is said first, and here it is let go
  const absent = page.locator('button[data-testid^="no-show-"]').first();
  await absent.click();
  await expect(page.getByTestId("no-show-money")).toContainText("€290.00");
  await expect(page.getByTestId("tell-channel")).toBeChecked();
  await page.getByTestId("waive-no-show").check();
  await page.locator('[data-testid^="no-show-"][data-testid$="-confirm"]').click();
  await expect(page.getByTestId("bill-total")).toHaveText("€0.00");
  await expect(main(page).getByText("No-show", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("report-card")).toHaveCount(0);
  await drain();
  await drain();
  await page.reload();
  // Booking.com cancelled it on its side; here it still reads as what happened
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
  await expect(main(page).getByText("No-show", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("timeline")).toContainText("Did not come");

  // 3. somebody marked by mistake: sold here, so it can be taken back
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Alfama Loft" },
  );
  await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).not.toHaveCount(0);
  await fillDate(page, "arrivalDate", lisbonDay(0));
  await fillDate(page, "departureDate", lisbonDay(2));
  await page.getByLabel("Full name").fill("Rosa Pinto");
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  await page.locator('button[data-testid^="no-show-"]').first().click();
  await page.locator('[data-testid^="no-show-"][data-testid$="-confirm"]').click();
  await page.getByTestId("undo-no-show").click();
  await expect(page.getByTestId("undo-no-show")).toHaveCount(0);
  await expect(page.getByTestId("check-in")).toBeVisible();
});
