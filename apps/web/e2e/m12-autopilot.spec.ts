import { expect, test, type Page } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * The inbox autopilot (spec 09 §9.11): the host writes the Wi-Fi into the guide once. The
 * autopilot first shows what it would say, then writes drafts, then answers on its own, with
 * time to step in; what it cannot answer comes to a person with the reason, and an answer that
 * was wrong is one click from being marked, which takes it out of that conversation.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Iris");
  await page.getByLabel("Email").fill(`auto-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Quiet Co");
  await page.getByLabel("Web address").fill(`quiet-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("it drafts, answers in the host's words, says why it did not, and can be stopped", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const orgId = await signUp(page, Date.now().toString(36));
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 60, titles: ["Harbour Loft"], rooms: [4] },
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

  // the Wi-Fi, written once, the way a host writes it
  await page.goto(`/properties/${home!.id}/guide?locale=en&section=wifi`);
  await page.getByTestId("guide-field-wifi-name").fill("HarbourGuests");
  await page.getByTestId("guide-field-wifi-password").fill("tide-and-tea");
  await page.getByTestId("save-guide").click();
  await expect(page.getByTestId("guide-section-wifi")).toContainText("Written");
  await page.getByTestId("toggle-publish").click();
  await expect(page.getByTestId("guide-published")).toHaveAttribute("data-state", "published");

  const stay = async (guestName: string): Promise<string> => {
    const r = await page.request.post("/api/v1/reservations", {
      data: {
        propertyId: home!.id,
        roomTypeId: room.id,
        ratePlanId: room.ratePlans[0]!.id,
        arrivalDate: day(0),
        departureDate: day(3),
        adults: 2,
        guestName,
      },
    });
    expect(r.status(), await r.text()).toBe(201);
    return ((await r.json()) as { reservationId: string }).reservationId;
  };
  const writes = async (bookingId: string, guestName: string, body: string) => {
    const r = await request.post("/api/v1/test/message", {
      data: { propertyId: home!.id, localBookingId: bookingId, guestName, body },
    });
    expect(r.status(), await r.text()).toBe(201);
    await drain();
    await drain();
  };
  const open = async (guestName: string) => {
    await page.goto("/inbox?view=all");
    await page.getByTestId("thread-row").filter({ hasText: guestName }).click();
    await expect(page.getByTestId("booking-sidebar")).toBeVisible();
    await expect(page.getByRole("heading", { name: guestName })).toBeVisible();
  };
  const sent = async (): Promise<string[]> =>
    (
      (await (await request.get("/api/v1/test/message")).json()) as { sent: { body: string }[] }
    ).sent.map((m) => m.body);

  // before anything is on: what would it do with this?
  await page.goto("/inbox/autopilot");
  await expect(page.getByTestId("autopilot-step-off")).toHaveAttribute("data-on", "1");
  await page.getByTestId("try-message").fill("What is the wifi password? Can we get a refund?");
  await page.getByTestId("try-run").click();
  const tried = page.getByTestId("try-result");
  await expect(tried).toHaveAttribute("data-send", "0");
  await expect(tried).toContainText("It is about money back.");
  await expect(tried.getByTestId("try-draft")).toContainText("tide-and-tea");

  // step one: drafts. The answer is in the box when the conversation is opened
  await page.getByTestId("autopilot-use-draft").click();
  await expect(page.getByTestId("autopilot-step-draft")).toHaveAttribute("data-on", "1");
  const ana = await stay("Ana Silva");
  await writes(ana, "Ana Silva", "Hi! What is the wifi password?");
  await page.goto("/inbox");
  await expect(page.getByTestId("thread-row").first()).toContainText("Draft ready");
  await open("Ana Silva");
  await expect(page.getByTestId("autopilot-offer")).toContainText(
    "Written from your guide (Wi-Fi)",
  );
  await expect(page.getByTestId("guest-body")).toHaveValue(/HarbourGuests[\s\S]*tide-and-tea/);
  await page.getByTestId("send-guest").click();
  await expect(page.locator('[data-testid="message"][data-kind="guest_message"]')).toHaveCount(2);
  await expect(page.getByTestId("autopilot-offer")).toHaveCount(0);

  // step two: on its own, after asking once
  await page.goto("/inbox/autopilot");
  await expect(page.getByTestId("autopilot-log-row").first()).toContainText("You sent its draft");
  await page.getByTestId("autopilot-use-send").click();
  await expect(page.getByRole("dialog")).toContainText("only when every sentence is covered");
  await page.getByTestId("autopilot-use-send-confirm").click();
  await expect(page.getByTestId("autopilot-step-send")).toHaveAttribute("data-on", "1");

  // the answer stands in the conversation with its time running, and a person may be faster
  const ben = await stay("Ben Lima");
  await writes(ben, "Ben Lima", "Hello, could you send me the wifi password please?");
  await open("Ben Lima");
  const waiting = page.getByTestId("autopilot-waiting");
  await expect(waiting).toContainText(/Goes out in [01]:\d\d/);
  await expect(waiting.getByTestId("autopilot-text")).toContainText("tide-and-tea");
  expect((await sent()).filter((m) => m.includes("tide-and-tea"))).toHaveLength(1);
  await waiting.getByTestId("autopilot-edit").click();
  await expect(page.getByTestId("guest-body")).toHaveValue(/tide-and-tea/);
  await expect(waiting).toHaveCount(0);

  // no waiting at all: it goes out, says so, and can be called wrong
  await page.goto("/inbox/autopilot");
  await pickOption(page, { testId: "rule-wait" }, { value: "0" });
  await page.getByTestId("save-rules").click();
  await expect(page.getByTestId("autopilot-rules")).toContainText("Saved");
  const cleo = await stay("Cleo Reis");
  await writes(cleo, "Cleo Reis", "Hi, what's the wifi password?");
  expect((await sent()).filter((m) => m.includes("tide-and-tea"))).toHaveLength(2);
  await open("Cleo Reis");
  await expect(page.getByTestId("messages")).toContainText("Autopilot · from your guide (Wi-Fi)");
  await expect(page.getByTestId("handover")).toHaveCount(0);
  await page.getByTestId("autopilot-wrong").click();
  await expect(page.getByTestId("autopilot-sent")).toContainText("Marked as wrong");
  await expect(page.getByTestId("autopilot-paused")).toBeVisible();

  // something is broken: the guest hears at once, the team gets it with the reason
  const dina = await stay("Dina Alves");
  await writes(dina, "Dina Alves", "The shower is leaking and there is water on the floor");
  await open("Dina Alves");
  await expect(page.getByTestId("autopilot-offer")).toContainText(
    "Left to you · Something does not work.",
  );
  await expect(page.locator('[data-testid="message"][data-delivery="sent"]')).toHaveCount(1);
  await page.goto("/maintenance");
  await expect(page.getByText("The shower is leaking").first()).toBeVisible();

  // every one of them is in the log, with what became of it
  await page.goto("/inbox/autopilot");
  const log = page.getByTestId("autopilot-log");
  await expect(log.getByTestId("autopilot-log-row")).toHaveCount(4);
  await expect(log).toContainText("marked as wrong");
  await expect(page.getByTestId("look-back")).toHaveAttribute("data-messages", "4");
});
