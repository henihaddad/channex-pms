import { expect, test, type Page } from "@playwright/test";

/**
 * Extras around a stay (spec 10 §10.5a): the host says once what may be offered. Every guest
 * then sees only the hours and nights the calendar can keep, or what is in the way; what the
 * host wants to decide waits, and is checked again the moment they say yes.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`extras-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Later Co");
  await page.getByLabel("Web address").fill(`later-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("guests pick what the calendar allows, the host answers the rest, and nobody is promised too much", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 60, titles: ["Harbour Loft"], rooms: [1] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();
  const [home] = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
    roomTypes: { id: string; ratePlans: { id: string }[] }[];
  }[];
  const room = home!.roomTypes[0]!;
  const stay = async (guestName: string, from: number, to: number): Promise<string> => {
    const r = await page.request.post("/api/v1/reservations", {
      data: {
        propertyId: home!.id,
        roomTypeId: room.id,
        ratePlanId: room.ratePlans[0]!.id,
        arrivalDate: day(from),
        departureDate: day(to),
        adults: 2,
        guestName,
        email: `${guestName.split(" ")[0]!.toLowerCase()}-${orgId}@example.com`,
      },
    });
    expect(r.status(), await r.text()).toBe(201);
    return ((await r.json()) as { reservationId: string }).reservationId;
  };
  // Ben arrives on the day Ana leaves, soon enough for every offer to be open
  const ana = await stay("Ana Silva", 1, 2);
  const ben = await stay("Ben Lima", 2, 4);
  await drain();

  // nothing is offered before the host says so; the preview shows it on the real next arrivals
  await page.goto("/reservations/extras");
  for (const kind of ["early_check_in", "late_check_out", "extra_night"])
    await expect(page.getByTestId(`offer-card-${kind}`)).toHaveAttribute("data-mode", "off");
  await page.getByTestId("mode-early_check_in-instant").click();
  await page.getByTestId("mode-late_check_out-ask").click();
  await page.getByTestId("mode-extra_night-instant").click();
  const first = page.getByTestId("preview-row").first();
  await expect(first).toContainText("Ana");
  await expect(first.getByTestId("preview-late_check_out")).toContainText("until 13:00");
  await page.getByTestId("save-offers").click();
  await expect(page.getByTestId("offers-save-bar")).toHaveCount(0);
  await page.getByTestId("tell-departure").check();
  await expect(page.getByTestId("tell-departure")).toBeEnabled();
  await page.reload();
  await expect(page.getByTestId("offer-card-late_check_out")).toHaveAttribute("data-mode", "ask");
  await expect(page.getByTestId("tell-departure")).toBeChecked();

  /** The page of a stay, the way its guest sees it. */
  const guestPage = async (bookingId: string): Promise<Page> => {
    await page.goto(`/reservations/${bookingId}`);
    const opened = page.context().waitForEvent("page");
    await page.getByTestId("open-portal").click();
    const guest = await opened;
    await expect(guest.getByTestId("guest-stay")).toBeVisible();
    return guest;
  };

  // Ana: an earlier hour is agreed on the spot and on the bill
  const guest = await guestPage(ana);
  const early = guest.getByTestId("offer-early_check_in");
  await expect(early).toHaveAttribute("data-state", "open");
  await early.getByTestId("option-13:00").click();
  await early.getByTestId("order").click();
  await expect(early).toHaveAttribute("data-state", "agreed");
  await expect(guest.getByTestId("guest-folio")).toContainText("Early check-in, 13:00");

  // the clean before Ben leaves her two more hours, not three; the host is asked
  const late = guest.getByTestId("offer-late_check_out");
  await expect(late.getByTestId("option-13:00")).toBeVisible();
  await expect(late.getByTestId("option-14:00")).toHaveCount(0);
  await late.getByTestId("option-13:00").click();
  await late.getByTestId("order").click();
  await expect(late).toHaveAttribute("data-state", "waiting");
  await expect(guest.getByTestId("guest-folio")).not.toContainText("Late check-out");
  // the night after belongs to Ben, the one before is free
  const nights = guest.getByTestId("offer-extra_night");
  await expect(nights.getByTestId("option-before:1")).toBeVisible();
  await expect(nights.getByTestId("option-after:1")).toHaveCount(0);

  // the host says yes, with what that sets going written next to it
  await page.goto("/reservations/extras");
  const asked = page.getByTestId("extra-request");
  await expect(asked).toHaveCount(1);
  await expect(asked).toHaveAttribute("data-possible", "1");
  await expect(asked).toContainText("Ana Silva");
  await asked.getByTestId("extra-yes").click();
  await expect(asked).toHaveCount(0);
  await drain();
  await guest.reload();
  await expect(late).toHaveAttribute("data-state", "agreed");
  await expect(guest.getByTestId("guest-folio")).toContainText("Late check-out, 13:00");

  // that hour is Ben's too: his page says why there is no earlier check-in for him
  const other = await guestPage(ben);
  await expect(other.getByTestId("offer-early_check_in")).toHaveAttribute("data-state", "closed");
  await expect(other.getByTestId("offer-early_check_in").getByTestId("offer-why")).toContainText(
    "Other guests leave at 13:00 that day, and the place is ready at 15:00.",
  );

  // the reservation keeps it all together, and what was agreed can be called off
  await page.goto(`/reservations/${ana}`);
  const card = page.getByTestId("stay-extras");
  await expect(card.getByTestId("agreed-extra")).toHaveCount(2);
  const later = card.getByTestId("agreed-extra").filter({ hasText: /check-out by 13:00/i });
  await later.getByTestId("call-off").click();
  await page.getByRole("dialog").getByTestId("call-off-confirm").click();
  await expect(card.getByTestId("agreed-extra")).toHaveCount(1);
  await guest.reload();
  await expect(guest.getByTestId("guest-folio")).not.toContainText("Late check-out");
});
