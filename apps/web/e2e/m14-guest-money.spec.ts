import { expect, test, type Browser, type Page } from "@playwright/test";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";

/**
 * Guest money (spec 10 §10.4c, 08 §8.9b; personas: the owner-operator, `finance`, the guest): the
 * host takes a ready-made payment plan and sees it on an example stay; a guest reads every day and
 * amount before they pay the first, the reservation says the same, and a plan that changes later
 * changes nothing for them. A damage deposit is read before booking, blocked on its day, and what is
 * kept of it says why. Who booked on a channel and pays here is asked in their conversation there.
 * Money that moves on its own day needs a clock: `booking-money.int.test.ts`,
 * `channel-money.int.test.ts` and `deposits.int.test.ts` have one.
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
async function bookWith(guest: Page, email: string, card: string, name = "Ana"): Promise<void> {
  await guest.getByLabel("First name").fill(name);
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
  // and what happens next, on which day, without anybody here doing anything
  const next = moves(page, "planned").getByTestId("next-step");
  await expect(next).toHaveAttribute("data-turn", "itself");
  await expect(next).toContainText(/4242 is charged on .* · Ana hears about it on /);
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
  await dialog.getByTestId("ask-write").uncheck();
  await dialog.getByTestId("money-submit").click();
  await guest.goto(new URL(await dialog.getByTestId("payment-url").inputValue()).pathname);
  await expect(guest.getByTestId("how-to-pay")).toContainText("Other ways to pay");
  await expect(guest.getByTestId("how-to-pay")).toContainText(words);

  // nobody is to write to this guest: what is due today is then for the host to see to, and why
  await page.goto(stay);
  await hydrated(page.getByTestId("ask-when-due"));
  await page.getByTestId("ask-when-due").click();
  const due = moves(page, "planned").filter({ hasText: "€50.00" }).getByTestId("next-step");
  await expect(due).toHaveText("Your turn: messages about payments are off for this guest");
  await expect(due).toHaveAttribute("data-turn", "yours");
  await page.goto("/financials");
  const waiting = page.getByTestId("money-waiting");
  await expect(waiting).toContainText("Waiting on you");
  await expect(waiting.getByTestId("balance-due").getByRole("listitem")).toHaveCount(1);
  await expect(waiting.getByTestId("balance-due")).toContainText("Ana Silva");
  await expect(waiting.getByTestId("balance-due")).toContainText("due today");
  await expect(waiting.getByTestId("balance-due")).toContainText("are off for this guest");
  await expect(waiting.getByTestId("money-calm")).toContainText("statements to send");

  // once it is written down as paid, nothing waits, and the page says what it looked at
  await waiting.getByTestId("balance-due").getByRole("link").click();
  await hydrated(page.getByTestId("record-payment"));
  await page.getByTestId("record-payment").click();
  await dialog.getByTestId("money-amount").fill("50");
  await dialog.getByTestId("money-submit").click();
  await expect(moves(page, "planned")).toHaveCount(1);
  await page.goto("/financials");
  await expect(waiting).toContainText("Nothing needs you here today");
  await expect(waiting.getByTestId("money-calm")).toContainText("guests who are late");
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
  await dialog.getByTestId("ask-write").uncheck();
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

test("money the card processor will not send back: the host is told, and nobody pays it twice", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `back-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  // who has paid everything has money to come as soon as the price goes down
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-all_now").click();
  await hydrated(page.getByTestId("save-plan"));
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();
  const guest = await somebody(browser);
  for (const [name, from] of [
    ["Ana", 60],
    ["Ben", 70],
  ] as const) {
    await checkout(guest, alfama, from, from + 3);
    await bookWith(guest, `${name}-${slug}@example.com`, "tok_empty", name);
    await expect(guest.getByTestId("booking-confirmed")).toBeVisible();
  }

  /** The reservation of this guest, and the amount that goes back to them, which is refused. */
  const giveBack = async (name: string) => {
    await page.goto("/reservations");
    const row = page.getByTestId("reservations-table").getByRole("row", { name });
    await row.getByRole("link").first().click();
    await hydrated(moves(page, "received").getByTestId("give-back"));
    await moves(page, "received").getByTestId("give-back").click();
    const dialog = page.getByTestId("money-dialog");
    await dialog.getByTestId("money-amount").fill("30");
    await expect(dialog.getByTestId("back-effects")).toContainText("The bill then comes to");
    await dialog.locator('input[name="reason"]').fill("The shower was cold");
    await dialog.getByTestId("money-submit").click();
    await expect(moves(page, "returned")).toContainText("Did not go back");
    await expect(moves(page, "returned")).toContainText("not enough money in your account");
  };
  const step = async (which: string) => {
    await page.getByTestId(`stuck-${which}`).click();
    const asked = page.locator('dialog[open][data-testid="stuck-dialog"]');
    await expect(asked).toContainText("€30.00");
    await asked.getByTestId("money-submit").click();
    await expect(asked).toHaveCount(0);
  };

  // the host reads why, and hands the money over another way
  await giveBack("Ana");
  await step("byHand");
  await expect(moves(page, "returned")).toContainText("Bank transfer");
  await expect(page.getByTestId("guest-credit")).toHaveCount(0);

  // the next one waits on the page about money and in the alerts, until somebody tries it again
  await giveBack("Ben");
  await page.goto("/alerts");
  await expect(main(page)).toContainText("€30.00 did not go back to the guest");
  await page.goto("/financials");
  const list = page.getByTestId("money-to-give-back");
  await expect(list).toContainText("Ben Silva");
  await expect(list).not.toContainText("Ana Silva");
  await hydrated(list.getByTestId("stuck-again"));
  await step("again");
  await expect(main(page)).toContainText("Settled: €30.00 has gone back to the guest");
  await expect(list).toHaveCount(0);
  await page.goto("/alerts");
  await expect(main(page)).not.toContainText("did not go back to the guest");
});

test("a damage deposit: read before booking, blocked by itself, and what is kept says why", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `deposit-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  const onTime = () =>
    request.post("/api/v1/test/drain", { data: { orgId, collectDue: true, paymentsNow: true } });

  // the host asks for it in the plan, and reads what a card is for
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-on_arrival").click();
  const editor = page.getByTestId("plan-editor");
  const preview = page.getByTestId("plan-preview");
  await hydrated(editor.getByTestId("plan-deposit"));
  await editor.getByTestId("plan-deposit").check();
  await editor.getByTestId("save-plan").click();
  await expect(editor).toContainText("Say how much the deposit is.");
  await editor.getByTestId("deposit-amount").fill("200");
  await expect(editor.getByTestId("deposit-how")).toContainText("For stays of up to 3 nights");
  // the example says which it is for its own nights
  await preview.getByTestId("example-nights").fill("7");
  await expect(preview.getByTestId("example-days")).toContainText("€200.00 charged to their card");
  await preview.getByTestId("example-nights").fill("2");
  await expect(preview.getByTestId("example-days")).toContainText("€200.00 blocked on their card");
  await expect(preview.getByTestId("example-sentences")).toContainText("damage deposit of €200.00");
  await editor.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-row")).toContainText("deposit of €200.00");

  // a guest who comes tomorrow reads it beside the price and above the button, never in the total
  const ana = await somebody(browser);
  await checkout(ana, alfama, 1, 3);
  const total = await ana.getByTestId("quote-total").textContent();
  await expect(ana.getByTestId("quote-deposit")).toContainText("€200.00, given back");
  await expect(ana.getByTestId("checkout-form")).toContainText("It is not taken");
  await bookWith(ana, `ana-${slug}@example.com`, "tok_visa");
  await expect(ana.getByTestId("booking-confirmed")).toBeVisible();

  // it is blocked on the card they left, without anybody pressing a button
  await onTime();
  await page.goto("/reservations");
  await page.locator('[data-testid="reservations-table"] tbody tr a').first().click();
  const deposit = page.getByTestId("deposit");
  await expect(deposit).toHaveAttribute("data-state", "held");
  await expect(deposit).toContainText("Blocked on the card");
  await expect(page.getByTestId("bill-total")).toHaveText(total ?? "");

  // a lamp is broken: the host keeps what it costs, and the guest reads why
  await hydrated(deposit.getByTestId("deposit-settle"));
  await deposit.getByTestId("deposit-settle").click();
  const about = page.getByTestId("deposit-dialog");
  await about.getByRole("radio", { name: "Keep what the damage costs" }).check({ force: true });
  await about.getByTestId("money-amount").fill("50");
  await about.locator('[name="reason"]').fill("The lamp by the bed is broken");
  await expect(about.getByTestId("deposit-effects")).toContainText("€150.00 on the card is let go");
  await about.getByTestId("money-submit").click();
  await expect(deposit).toHaveAttribute("data-state", "part_kept");
  await expect(page.getByTestId("bill-total")).toHaveText(euros(minor(total) + 5_000));
  const { mail } = (await (
    await request.get(`/api/v1/test/last-mail?template=deposit_settled&to=ana-${slug}@example.com`)
  ).json()) as { mail: { params: Record<string, string> } };
  const own = new URL(mail.params.portalUrl!);
  await ana.goto(own.pathname + own.search);
  await expect(ana.getByTestId("guest-deposit")).toHaveAttribute("data-state", "part_kept");
  await expect(ana.getByTestId("guest-deposit")).toContainText("The lamp by the bed is broken");

  // another guest leaves theirs by a link: too far ahead for a bank to keep it blocked
  const ben = await somebody(browser);
  await checkout(ben, alfama, 60, 63);
  await bookWith(ben, `ben-${slug}@example.com`, "tok_visa", "Ben");
  await expect(ben.getByTestId("booking-confirmed")).toBeVisible();
  await page.goto("/reservations");
  await page
    .getByTestId("reservations-table")
    .getByRole("row", { name: "Ben" })
    .getByRole("link")
    .first()
    .click();
  await expect(deposit).toHaveAttribute("data-state", "asked");
  await hydrated(deposit.getByTestId("deposit-change"));
  await deposit.getByTestId("deposit-change").click();
  await about.getByTestId("deposit-opens").fill("100");
  await about.getByTestId("money-submit").click();
  await expect(about).toBeHidden();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await deposit.getByTestId("deposit-link").click();
  await expect(deposit).toContainText("Link copied");
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await ben.goto(new URL(link).pathname);
  await expect(ben.getByTestId("payment-page")).toHaveAttribute("data-state", "open");
  await expect(ben.getByTestId("payment-page")).toContainText("€200.00 is taken from your card");
  await ben.getByLabel("Card", { exact: true }).fill("tok_visa");
  await ben.getByTestId("pay").click();
  await expect(ben.getByTestId("payment-page")).toHaveAttribute("data-state", "held");
  await page.reload();
  await expect(deposit).toHaveAttribute("data-state", "held");
  await expect(deposit).toContainText("Charged to the card");
});

test("a guest who booked on Booking.com and pays here: asked in their conversation there", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `there-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  /** Two nights for €200 on a channel, taken in the way every booking is. */
  const booked = async (guest: string, from: number, more: Record<string, string> = {}) => {
    const nights = { [lisbonDay(from)]: 10_000, [lisbonDay(from + 1)]: 10_000 };
    const r = await request.post("/api/v1/test/booking", {
      data: { orgId, propertyId: alfama, guest, nights, ...more },
    });
    await request.post("/api/v1/test/drain", { data: { orgId } });
    const { bookingId } = (await r.json()) as { bookingId: string };
    await page.goto(`/reservations/${bookingId}`);
    await expect(page.getByTestId("reservation-detail")).toBeVisible();
  };

  // one plan for whoever pays here, wherever they book
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-part_now").click();
  await hydrated(page.getByTestId("part-share-value").first());
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();

  // it holds for a guest of Booking.com too, and the reservation says where they read it
  await booked("Ana Silva", 60);
  const payments = page.getByTestId("payments");
  await expect(moves(page, "planned")).toHaveCount(2);
  const first = moves(page, "planned").filter({ hasText: "€60.00" });
  await expect(first.getByTestId("next-step")).toHaveText("Ana is asked for it today");
  await expect(payments).toContainText("In your conversation on Booking.com, on the day");
  await hydrated(first.getByTestId("write-guest"));
  await first.getByTestId("write-guest").click();
  await expect(payments).toContainText("Sent to Ana");
  await request.post("/api/v1/test/drain", { data: { orgId } });

  // they follow the link in that message, pay, and are thanked in the same place
  await page.reload();
  const talk = page.getByTestId("conversation");
  await expect(talk).toContainText("Automatic message");
  const [link] = /https?:\/\/\S+\/pay\/\S+/.exec(await talk.innerText()) ?? [""];
  const guest = await somebody(browser);
  await guest.goto(new URL(link).pathname);
  await expect(guest.getByTestId("payment-page")).toContainText("€60.00");
  await guest.getByLabel("Card", { exact: true }).fill("tok_visa");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("payment-page")).toHaveAttribute("data-state", "paid");
  await request.post("/api/v1/test/drain", { data: { orgId } });
  await page.reload();
  await expect(moves(page, "received")).toContainText("€60.00");
  await expect(moves(page, "planned")).toHaveCount(1);
  await expect(talk.getByRole("listitem")).toHaveCount(2);

  // Airbnb lets nobody do that: no button, and the reason where an amount stands open
  await booked("Ben Costa", 70, { channel: "AirBNB", collect: "ota" });
  await expect(page.getByTestId("ask-payment")).toHaveCount(0);
  await hydrated(page.getByTestId("add-charge"));
  await page.getByTestId("add-charge").click();
  const dialog = page.getByTestId("money-dialog");
  await dialog.locator('[name="description"]').fill("Late check-out");
  await dialog.getByTestId("money-amount").fill("30");
  await dialog.getByTestId("money-submit").click();
  await expect(moves(page, "unplanned")).toContainText("only be asked for money on Airbnb itself");
});

test("every movement once: found by who and by amount, added up, and taken along as a file", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `moves-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Mia", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const alfama = await idOfAlfama(page);
  await page.goto("/financials/transactions");
  await expect(page.getByTestId("transactions")).toContainText("No payments, expenses or payouts");

  // a guest pays everything and gets something back, and a supplier sends a bill
  await page.goto("/financials/payment-plans");
  await page.getByTestId("ready-all_now").click();
  await hydrated(page.getByTestId("save-plan"));
  await page.getByTestId("save-plan").click();
  await expect(page.getByTestId("plan-notice")).toBeVisible();
  const guest = await somebody(browser);
  await checkout(guest, alfama, 60, 63);
  const total = minor(await guest.getByTestId("quote-total").textContent());
  await bookWith(guest, `ana-${slug}@example.com`, "tok_visa");
  await expect(guest.getByTestId("booking-confirmed")).toBeVisible();
  await page.goto("/reservations");
  const booked = page.getByTestId("reservations-table").getByRole("row", { name: "Ana" });
  await booked.getByRole("link").first().click();
  await hydrated(moves(page, "received").getByTestId("give-back"));
  await moves(page, "received").getByTestId("give-back").click();
  const dialog = page.getByTestId("money-dialog");
  await dialog.getByTestId("money-amount").fill("30");
  await dialog.locator('input[name="reason"]').fill("The shower was cold");
  await dialog.getByTestId("money-submit").click();
  await expect(moves(page, "returned")).toContainText(euros(3000));
  await page.goto("/owners/expenses");
  const bill = page.getByTestId("expense-form");
  await bill.locator('[name="vendor"]').fill("Makro");
  await bill.locator('[name="description"]').fill("New kettle");
  await bill.locator('[name="amount"]').fill("45");
  await page.getByTestId("create-expense").click();
  await expect(page.getByTestId("expense-row")).toHaveCount(1);

  // the page about money shows the latest, and leads to all of them
  await page.goto("/financials");
  await expect(page.getByTestId("transaction-row")).toHaveCount(3);
  await page.goto("/financials/transactions");
  const rows = page.getByTestId("transaction-row");
  const sums = page.getByTestId("transaction-sums");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Payment" })).toContainText(`+${euros(total)}`);
  await expect(rows.filter({ hasText: "Refund" })).toContainText("−€30.00");
  await expect(rows.filter({ hasText: "Makro" })).toContainText("−€45.00");
  await expect(rows.filter({ hasText: "Makro" })).toContainText("To approve");
  await expect(sums).toContainText(euros(total));
  await expect(sums).toContainText("€75.00");

  // narrowed by a pill, by a name, by the amount on a bank statement, by days
  await page.getByTestId("transaction-kinds").getByRole("link", { name: "Refunds" }).click();
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/kind=refund/);
  await expect(sums).toContainText("€30.00");
  await page.goto("/financials/transactions");
  const search = page.getByRole("searchbox", { name: "Name, code or amount" });
  await search.fill("silva");
  await search.press("Enter");
  await expect(rows).toHaveCount(2);
  await search.fill("45,00");
  await search.press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Makro");
  const days = page.getByTestId("report-period");
  await hydrated(days);
  await days.selectOption({ label: "Last month" });
  await expect(main(page)).toContainText("Nothing fits these filters");
  await page.getByTestId("clear-filters").click();
  await expect(rows).toHaveCount(3);

  // the same list for the books, and every month by itself
  const file = await page.request.get(
    (await page.getByTestId("export-csv").getAttribute("href")) ?? "",
  );
  expect(file.ok()).toBe(true);
  expect(file.headers()["content-type"]).toContain("text/csv");
  const text = await file.text();
  for (const word of ["Ana Silva", "Makro", "New kettle", "45.00", "30.00"])
    expect(text).toContain(word);
  await page.getByRole("link", { name: "Email it monthly" }).click();
  await expect(page).toHaveURL(/\/reports\/transactions#email$/);
  await expect(main(page)).toContainText("Money in and out");
});
