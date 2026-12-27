import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { hydrated, lisbonDay, samplePlaces, signUp } from "./sample";
import { fillDate, pickOption } from "./ui";

/**
 * The inbox that has already looked things up (spec 09 §9.2a): what a guest asks is read, the reply
 * is written from the calendar and the guide in the guest's language, an hour that is promised
 * reaches the booking, a reply can wait and holds back when the guest writes first, a problem
 * becomes a repair job, and a property answers by itself only where that was switched on.
 */
const main = (page: Page): Locator => page.locator("#main");
const card = (page: Page, ask: string): Locator =>
  main(page).locator(`[data-testid="answer-card"][data-ask="${ask}"]`);

async function book(page: Page, guest: string, from: string, to: string): Promise<string> {
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Alfama Loft" },
  );
  await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).not.toHaveCount(0);
  await fillDate(page, "arrivalDate", from);
  await fillDate(page, "departureDate", to);
  await page.getByLabel("Full name").fill(guest);
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  return page.url().split("/reservations/")[1]!.split(/[?#]/)[0]!;
}

async function writes(
  request: APIRequestContext,
  orgId: string,
  m: {
    propertyId: string;
    localBookingId: string;
    guestName: string;
    body: string;
    minutesAgo?: number;
  },
): Promise<void> {
  const r = await request.post("/api/v1/test/message", { data: m });
  expect(r.status()).toBe(201);
  await request.post("/api/v1/test/drain", { data: { orgId } });
}

async function openThread(page: Page, guest: string): Promise<void> {
  await page.goto("/inbox?view=all");
  await page.getByTestId("thread-row").filter({ hasText: guest }).click();
  await page.waitForURL(/thread=/);
  await expect(main(page).getByTestId("composer")).toBeVisible();
  await hydrated(main(page).getByTestId("mode-note"));
}

test("a guest's questions are answered from the calendar and the guide, and promises are kept", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Inês", `copilot-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");

  // two guests: one leaves the morning the other arrives
  await book(page, "Tom Before", lisbonDay(3), lisbonDay(5));
  const bookingId = await book(page, "Claire Dubois", lisbonDay(5), lisbonDay(8));
  await page.goto("/properties");
  const link = main(page)
    .getByRole("link", { name: /Alfama Loft/ })
    .first();
  const propertyId = (await link.getAttribute("href"))!
    .split("/properties/")[1]!
    .split(/[?#/]/)[0]!;
  const from = { propertyId, localBookingId: bookingId, guestName: "Claire Dubois" };

  await writes(request, orgId, {
    ...from,
    body: "Bonjour ! Est-ce possible d’arriver à 13h ? Et y a-t-il un parking près de l’appartement ?",
  });

  // the list says what is asked before anything is opened
  await page.goto("/inbox");
  const row = page.getByTestId("thread-row").filter({ hasText: "Claire" });
  await expect(row.getByTestId("thread-marks")).toContainText("Parking");
  await row.click();

  // someone leaves at 11:00 that morning: the first hour that leaves time to clean, in French
  await expect(card(page, "arrival_time")).toHaveAttribute("data-fact", "leaving_that_morning");
  await expect(card(page, "parking")).toBeVisible();
  const reply = main(page).getByTestId("guest-body");
  await expect(reply).toHaveValue(/^Bonjour Claire,[\s\S]*13:30/);
  await main(page).getByTestId("send-guest").click();

  // the promised hour is on the booking, with a way back
  await expect(page.getByTestId("toast")).toContainText("13:30");
  await expect(reply).toHaveValue("");
  await expect(main(page).getByTestId("stay-hours").first()).toContainText("13:30");
  await page.goto(`/reservations/${bookingId}`);
  await expect(main(page).getByTestId("stay-hours")).toContainText("13:30");
  await hydrated(main(page).getByTestId("edit-hours"));
  await main(page).getByTestId("edit-hours").click();
  await main(page).getByRole("button", { name: "Back to house hours" }).click();
  await expect(main(page).getByTestId("stay-hours")).not.toContainText("13:30");

  // a reply that waits, and stays back because the guest writes first
  await openThread(page, "Claire Dubois");
  await main(page).getByTestId("guest-body").fill("À demain !");
  await main(page).getByTestId("send-later").click();
  await main(page)
    .getByRole("button", { name: /Tomorrow/ })
    .click();
  await expect(main(page).getByTestId("leaving")).toContainText("Tomorrow");
  await main(page).getByTestId("send-guest").click();
  await expect(main(page).getByTestId("waiting-reply")).toHaveAttribute("data-state", "scheduled");
  await writes(request, orgId, {
    ...from,
    body: "Il n’y a plus d’eau chaude, pouvez-vous venir ?",
  });
  await page.reload();
  await expect(main(page).getByTestId("waiting-reply")).toHaveAttribute("data-state", "held");
  await hydrated(main(page).getByTestId("waiting-back"));
  await main(page).getByTestId("waiting-back").click();
  await expect(main(page).getByTestId("waiting-reply")).toHaveCount(0);
  await expect(main(page).getByTestId("guest-body")).toHaveValue("À demain !");

  // the problem: the fix from the guide first, and a repair job that knows the room and the stay
  await expect(card(page, "hot_water")).toContainText("No hot water");
  await expect(main(page).getByTestId("answer-cards")).toContainText("Reply in French");
  await main(page).getByTestId("report-problem").click();
  await page.getByTestId("save-problem").click();
  await expect(page.getByTestId("toast")).toContainText("Operations");
  await expect(main(page).getByTestId("report-problem")).toHaveCount(0);
  await main(page).getByTestId("open-guest-panel").click();
  await expect(page.getByRole("dialog").getByTestId("thread-issues")).toContainText("No hot water");

  const sent = (await (await request.get("/api/v1/test/message")).json()) as {
    sent: Array<{ body: string }>;
  };
  expect(sent.sent.filter((m) => m.body === "À demain !")).toHaveLength(0);
});

test("a property answers by itself only what its guide says, and only when it was allowed to", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Rui", `alone-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const ana = await book(page, "Ana Weber", lisbonDay(10), lisbonDay(12));
  const bruno = await book(page, "Bruno Costa", lisbonDay(14), lisbonDay(16));
  await page.goto("/properties");
  const link = main(page)
    .getByRole("link", { name: /Alfama Loft/ })
    .first();
  const propertyId = (await link.getAttribute("href"))!
    .split("/properties/")[1]!
    .split(/[?#/]/)[0]!;
  const ours = main(page).locator('[data-testid="message"][data-delivery]');

  // two questions that have waited ten minutes: one the guide answers, one about money
  await writes(request, orgId, {
    propertyId,
    localBookingId: ana,
    guestName: "Ana Weber",
    body: "Is there parking near the flat?",
    minutesAgo: 10,
  });
  await writes(request, orgId, {
    propertyId,
    localBookingId: bruno,
    guestName: "Bruno Costa",
    body: "Is there parking? And can I get a refund for one night?",
    minutesAgo: 10,
  });
  await openThread(page, "Ana Weber");
  await expect(card(page, "parking")).toBeVisible(); // written, and left for a person: nobody allowed it
  await expect(main(page).getByTestId("messages")).not.toContainText("Automatic answer");

  await page.goto("/inbox/automation");
  const place = main(page).getByTestId("answer-property").filter({ hasText: "Alfama Loft" });
  await hydrated(place);
  await place.locator("summary").click();
  await place.getByTestId("auto-answer").check({ force: true });
  await place.getByTestId("house-pets").getByRole("radio", { name: "No" }).check({ force: true });
  await expect(place).toHaveAttribute("data-on", "1");
  await expect(place.locator("summary")).toContainText("Pets: no");
  await expect(async () => {
    await page.reload();
    await expect(place).toHaveAttribute("data-on", "1", { timeout: 2_000 });
    await expect(place.locator("summary")).toContainText("Pets: no", { timeout: 2_000 });
  }).toPass();

  await request.post("/api/v1/test/drain", { data: { orgId } });
  await openThread(page, "Ana Weber");
  await expect(main(page).getByTestId("messages")).toContainText(
    "Automatic answer from your guide",
  );
  await expect(ours.last()).toHaveAttribute("data-delivery", "sent");
  // money is never its to answer, and then the whole message waits for a person
  await openThread(page, "Bruno Costa");
  await expect(card(page, "refund")).toBeVisible();
  await expect(main(page).getByTestId("messages")).not.toContainText("Automatic answer");
});
