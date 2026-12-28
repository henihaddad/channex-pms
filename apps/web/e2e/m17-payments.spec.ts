import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Money that is asked for by a link, that comes back, and instalments that ask for themselves
 * (spec 10 §10.4b and §10.4c, spec 08 §8.9).
 */
const PASSWORD = "correct horse battery staple";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function signUp(page: Page, name: string, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`${name}-${stamp}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("Paid Co");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}

/** One listing at EUR 80 a night, and what every test here does with it. */
async function house(page: Page, request: APIRequestContext, name: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const orgId = await signUp(page, name, stamp);
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 90, titles: ["Harbour Flat"], cities: ["Porto"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async (paymentsOn?: string) => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId, paymentsOn } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();
  const [home] = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
    roomTypes: { id: string; ratePlans: { id: string }[] }[];
  }[];
  const room = home!.roomTypes[0]!;
  return {
    drain,
    propertyId: home!.id,
    roomTypeId: room.id,
    mail: (guest: string) => `${guest}-${stamp}@example.com`,
    book: async (guestName: string, from: number, to: number): Promise<string> => {
      const r = await page.request.post("/api/v1/reservations", {
        data: {
          propertyId: home!.id,
          roomTypeId: room.id,
          ratePlanId: room.ratePlans[0]!.id,
          arrivalDate: day(from),
          departureDate: day(to),
          adults: 2,
          guestName,
          email: `${guestName.split(" ")[0]!.toLowerCase()}-${stamp}@example.com`,
        },
      });
      expect(r.status(), await r.text()).toBe(201);
      return ((await r.json()) as { reservationId: string }).reservationId;
    },
  };
}

/** Taking and returning money asks for the password first; the button is then pressed again. */
async function again(page: Page, press: () => Promise<void>) {
  await press();
  await expect(page.getByRole("heading", { name: "Confirm it is you" })).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("confirmed-notice")).toBeVisible();
  await press();
}

test("a link asks for what is open when it is paid, and money goes back the way it came", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "links");
  const stay = await h.book("Nora Holm", 20, 23);

  // the host sees the message before it goes, and what became of it
  await page.goto(`/reservations/${stay}`);
  await page.getByTestId("ask-payment").click();
  await expect(page.getByTestId("ask-all")).toBeChecked();
  await expect(page.getByTestId("ask-preview")).toContainText("€240");
  await page.getByTestId("ask-send").click();
  await expect(page.getByTestId("pay-outcome")).toHaveAttribute("data-outcome", "sent");
  await h.drain();
  await page.goto(`/reservations/${stay}`);
  const link = page.getByTestId("pay-link");
  await expect(link).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("conversation")).toContainText("/pay/");
  // asking again gives the same address
  await page.getByTestId("ask-payment").click();
  await page.getByTestId("ask-link").click();
  await expect(page.getByTestId("pay-link")).toHaveCount(1);
  const address = new URL(await page.getByTestId("pay-address").inputValue()).pathname;

  // the guest pays €40 in cash: the same link now asks for the rest
  await again(page, async () => {
    const folio = page.getByTestId("folio");
    if (!(await folio.isVisible())) await page.getByTestId("record-payment").click();
    await page.locator('select[name="method"]').selectOption("cash");
    await page.getByTestId("payment-amount").fill("40");
    await page.getByRole("button", { name: "Add payment" }).click();
  });
  await expect(page.getByTestId("folio")).toContainText("Balance €200");

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(address);
  await expect(guest.getByTestId("pay-amount")).toContainText("200.00");
  await expect(guest.locator('[data-sum="total"]')).toContainText("240.00");
  await guest.locator("#cardToken").fill("tok_decline");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("declined")).toBeVisible();
  await page.goto(`/reservations/${stay}`);
  await expect(link).toHaveAttribute("data-opened", "yes");
  await guest.locator("#cardToken").fill("tok_visa");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("pay-paid")).toBeVisible();
  await guest.reload();
  await expect(guest.getByTestId("pay-paid")).toBeVisible();

  // paid on the bill, and the link says so
  await page.goto(`/reservations/${stay}`);
  await expect(link).toHaveAttribute("data-state", "paid");
  await expect(page.getByTestId("money")).toContainText("€240");

  // cancelled without a fee: €200 goes back to the card, €40 is given back by hand
  await page.getByTestId("cancel-reservation").click();
  await expect(page.getByTestId("cancel-paid").first()).toContainText("€240");
  const free = page.getByTestId("fee-none");
  if (await free.isVisible()) await free.check();
  await page.getByTestId("cancel-reservation-confirm").click();
  await expect(page.getByTestId("reservation-detail")).toHaveAttribute("data-status", "cancelled");
  await expect(page.getByTestId("give-back")).toContainText("€240");
  await page.getByTestId("send-back").click();
  await page.getByTestId("send-back-confirm").click();
  await expect(page.getByTestId("money-outcome")).toHaveAttribute("data-outcome", "sent");
  await expect(page.getByTestId("give-back")).toContainText("€40");
  await page.getByTestId("gave-back").click();
  await page.getByTestId("gave-back-confirm").click();
  await expect(page.getByTestId("money-outcome")).toHaveAttribute("data-outcome", "noted");
  await expect(page.getByTestId("give-back")).toHaveCount(0);
  // nobody can pay for a stay that was cancelled
  await guest.goto(address);
  await expect(guest.getByTestId("pay-form")).toHaveCount(0);
  await guestContext.close();
});

test("something new goes on the bill, and a link that was taken back is closed", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "extra");
  const stay = await h.book("Omar Said", 20, 22);
  await page.goto(`/reservations/${stay}`);
  await page.getByTestId("ask-payment").click();
  await page.getByTestId("ask-other").check();
  // more than is open is refused while it is typed
  await page.getByTestId("ask-label").fill("Boat trip");
  await page.getByTestId("ask-amount").fill("900");
  await expect(page.getByTestId("ask-problem")).toHaveAttribute("data-code", "too_much");
  await page.getByTestId("ask-add").check();
  await page.getByTestId("ask-amount").fill("55,50");
  await expect(page.getByTestId("ask-problem")).toHaveCount(0);
  await page.getByTestId("ask-link").click();
  const address = new URL(await page.getByTestId("pay-address").inputValue()).pathname;
  await expect(page.getByTestId("money")).toContainText("€215.50");

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await guest.goto(address);
  await expect(guest.getByTestId("pay-for")).toContainText("Boat trip");
  await expect(guest.getByTestId("pay-amount")).toContainText("55.50");
  // the bank wants to know more, and the payment goes on after it
  await guest.locator("#cardToken").fill("tok_3ds");
  await guest.getByTestId("pay").click();
  await guest.getByTestId("complete-3ds").click();
  await expect(guest.getByTestId("pay-paid")).toBeVisible();

  await page.goto(`/reservations/${stay}`);
  await page.getByTestId("ask-payment").click();
  await page.getByTestId("ask-link").click();
  const rest = new URL(await page.getByTestId("pay-address").inputValue()).pathname;
  await page.getByTestId("withdraw-pay-link").click();
  await page.getByTestId("withdraw-pay-link-confirm").click();
  await expect(page.getByTestId("pay-outcome")).toHaveAttribute("data-outcome", "withdrawn");
  await guest.goto(rest);
  await expect(guest.getByTestId("pay-withdrawn")).toBeVisible();
  await guest.goto("/pay/nobody-knows-this-one");
  await expect(guest.getByTestId("pay-invalid")).toBeVisible();
  await guestContext.close();
});

test("instalments ask for themselves on their day, and the guest can be early", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "rules");
  await page.goto("/financials/payment-rules");
  // the password comes before the form, so that nothing typed is lost to it
  await page.getByTestId("add-payment-rule").click();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Confirm" }).click();
  const rule = async (name: string, when: string, take?: string) => {
    const form = page.getByTestId("payment-rule");
    if (!(await form.isVisible())) await page.getByTestId("add-payment-rule").click();
    await form.getByLabel("Name").fill(name);
    await form.locator("select").first().selectOption(when);
    if (take) await form.locator("select").nth(1).selectOption(take);
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("payment-rule-row").filter({ hasText: name })).toBeVisible();
    await expect(form).toHaveCount(0);
  };
  // 30% when it is booked, the rest 14 days before
  await expect(page.getByTestId("payment-rule")).toBeVisible();
  await rule("Deposit", "confirmation", "percent");
  await rule("Rest", "before_arrival");

  // the form says what the guest will be asked for, before the booking is made
  await page.goto(
    `/reservations/new?propertyId=${h.propertyId}&roomTypeId=${h.roomTypeId}&arrivalDate=${day(30)}&departureDate=${day(35)}&guest=Ines%20Prado&adults=2`,
  );
  await expect(page.getByTestId("ruled-payment")).toHaveCount(2);
  await expect(page.getByTestId("ruled")).toContainText("€120");
  await expect(page.getByTestId("ruled")).toContainText("€280");
  await page.locator('input[name="email"]').fill(h.mail("ines"));
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  const reservation = page.url().split("?")[0]!;
  const row = (state: string) => page.locator(`[data-testid="pay-link"][data-state="${state}"]`);
  await expect(row("planned")).toHaveCount(2);

  await h.drain(day(0));
  await page.goto(reservation);
  await expect(row("open")).toHaveCount(1);
  await expect(row("open")).toContainText("€120");
  await expect(row("planned")).toContainText("€280");

  // the guest sees what comes next, and pays everything at once instead
  const opened = page.context().waitForEvent("page");
  await page.getByTestId("open-portal").click();
  const guest = await opened;
  await expect(guest.getByTestId("payments-ahead")).toContainText("280.00");
  await guest.getByTestId("pay-now").click();
  await expect(guest.getByTestId("pay-amount")).toContainText("400.00");
  await guest.locator("#cardToken").fill("tok_visa");
  await guest.getByTestId("pay").click();
  await expect(guest.getByTestId("pay-paid")).toBeVisible();

  // nothing is left to ask for on the day of the second one
  await h.drain(day(16));
  await page.goto(reservation);
  await expect(row("open")).toHaveCount(0);
  await expect(row("planned")).toHaveCount(0);
  await expect(row("paid")).toHaveCount(1);
});
