import { expect, test } from "@playwright/test";
import { pickOption } from "./ui";

/** The messages nearly every guest has to hear, ready to be switched on (spec 09 §9.5a). */
const PASSWORD = "correct horse battery staple";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("a new account has its guest messages in a few minutes, and sees what each listing leaves out", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`words-${stamp}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("Words Co");
  await page.getByLabel("Web address").fill(`words-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 2, days: 90, titles: ["Harbour Flat", "River Flat"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();

  // nothing goes out yet, and the page says where to start
  await page.goto("/inbox/automation");
  await page.getByTestId("ready-messages").click();
  await expect(page.getByTestId("ready-page")).toBeVisible();
  const settled = page.getByTestId("message-settled");
  await expect(page.getByTestId("message-booked").getByTestId("message-preview")).toContainText(
    "Harbour Flat",
  );
  // the Wi-Fi is not written down: the message goes out without that part, and says so here
  await expect(settled.getByTestId("message-preview")).not.toContainText("Wi-Fi");
  const gap = settled.getByTestId("message-gaps").locator("li").first();
  await expect(gap).toContainText("Wi-Fi name: left out at 2 listings");
  await gap.getByRole("link", { name: "Harbour Flat" }).click();
  await expect(page).toHaveURL(/\/guide\?section=wifi/);
  await page.getByTestId("guide-field-wifi-name").fill("HarbourNet");
  await page.getByTestId("guide-field-wifi-password").fill("sea-and-salt");
  await page.getByTestId("save-guide").click();
  await page.getByTestId("toggle-publish").click();
  await expect(page.getByTestId("guide-published")).toHaveAttribute("data-state", "published");

  await page.goto("/inbox/automation/ready");
  await expect(settled.getByTestId("message-preview")).toContainText("HarbourNet");
  await expect(gap).toContainText("Wi-Fi name: left out at River Flat");
  // the same message, as a French guest of the other flat gets it
  await pickOption(page, { testId: "ready-listing" }, { label: "River Flat" });
  await pickOption(page, { testId: "ready-language" }, { value: "fr" });
  await expect(page.getByTestId("message-booked").getByTestId("message-preview")).toContainText(
    "River Flat",
  );
  await expect(page.getByTestId("message-booked").getByTestId("message-preview")).toContainText(
    "Bonjour Camille",
  );

  // one switch, then the rest
  await page.getByTestId("ready-booked").check();
  await expect(page.getByTestId("ready-all")).toHaveText("Switch on all 7");
  await page.getByTestId("ready-cancelled").check();
  await expect(page.getByTestId("ready-all")).toHaveText("Switch on all 6");
  await page.reload();
  await expect(page.getByTestId("ready-booked")).toBeChecked();
  await expect(page.getByTestId("ready-goodbye")).not.toBeChecked();

  // a stay two months away is thanked for at once
  const homes = (await (await page.request.get("/api/v1/properties/inventory")).json()) as Array<{
    id: string;
    title: string;
    roomTypes: Array<{ id: string; ratePlans: Array<{ id: string }> }>;
  }>;
  const flat = homes.find((h) => h.title === "Harbour Flat")!;
  const made = await page.request.post("/api/v1/reservations", {
    data: {
      propertyId: flat.id,
      roomTypeId: flat.roomTypes[0]!.id,
      ratePlanId: flat.roomTypes[0]!.ratePlans[0]!.id,
      arrivalDate: day(60),
      departureDate: day(64),
      adults: 2,
      guestName: "Nora Field",
      email: `nora-${stamp}@example.com`,
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const { reservationId } = (await made.json()) as { reservationId: string };
  await drain();
  await page.goto(`/reservations/${reservationId}`);
  await expect(page.getByTestId("conversation")).toContainText("Thank you for booking");

  // the words are the host's to change, in every language, and nobody has to spell a variable
  await page.goto("/inbox/templates");
  await page
    .getByTestId("template-row")
    .filter({ hasText: "Thank you for booking" })
    .getByRole("link", { name: "Thank you for booking, English" })
    .click();
  await expect(page).toHaveURL(/edit=/);
  await expect(page.getByTestId("template-editor")).toContainText("Sent by: Thank you for booking");
  const body = page.getByTestId("template-body");
  await body.fill("Hi ");
  await page.getByTestId("template-values").locator("summary").click();
  await page.locator('[data-variable="guest.first_name"]').click();
  await expect(body).toHaveValue("Hi {{guest.first_name}}");
  await body.pressSequentially(", see you soon.");
  await expect(page.getByTestId("template-preview")).toHaveText("Hi Emma, see you soon.");
  await body.fill("Hi {{guest.first_name}}. Heating: {{guide.heating}}");
  await expect(page.getByTestId("message-gaps")).toContainText(
    "the message is not sent at 2 listings",
  );
  // marked words become a part that is left out when nothing is known
  await body.evaluate((el: HTMLTextAreaElement) => {
    const at = el.value.indexOf(" Heating");
    el.setSelectionRange(at, el.value.length);
  });
  await page.getByTestId("optional-part").click();
  await expect(body).toHaveValue("Hi {{guest.first_name}}.[[  Heating: {{guide.heating}} ]]");
  await expect(page.getByTestId("template-preview")).toHaveText("Hi Emma.");
  await expect(page.getByTestId("message-gaps")).toContainText("left out at 2 listings");
  await page.getByTestId("save-template").click();
  await expect(page.getByTestId("template-saved")).toBeVisible();
  await page.goto("/inbox/automation/ready");
  await expect(page.getByTestId("message-booked")).toContainText("Your words");

  // a second English text for the same message is refused, and nothing typed is lost
  await page.goto("/inbox/templates?edit=new");
  await page.getByLabel("Name").fill("Thank you for booking");
  await page.getByLabel("Body").fill("Another text");
  await page.getByTestId("save-template").click();
  await expect(page.getByTestId("template-problem")).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue("Thank you for booking");
  await expect(page.getByLabel("Body")).toHaveValue("Another text");
});
