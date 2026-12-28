import { expect, test } from "@playwright/test";

/** One e-mail a day, at the hour each person chooses, in their language (spec 11 §11.2a). */
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("a host sees this morning's brief, starts it, and gets it in the language they read", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const email = `brief-${stamp}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Brief Co");
  await page.getByLabel("Web address").fill(`brief-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  // nobody comes and nothing waits: the page says that no mail goes out on such a day (DAY-3)
  await page.goto("/brief");
  await expect(page.getByText("A quiet day", { exact: true })).toBeVisible();
  await expect(page.getByTestId("brief-now")).toHaveCount(0);

  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
  const seeded = await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 30, titles: ["Harbour Flat"], cities: ["Porto"] },
  });
  test.skip(seeded.status() === 404, "test hooks disabled");
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  const [home] = (await (await page.request.get("/api/v1/properties/inventory")).json()) as {
    id: string;
    roomTypes: { id: string; ratePlans: { id: string }[] }[];
  }[];
  const room = home!.roomTypes[0]!;
  const booked = await page.request.post("/api/v1/reservations", {
    data: {
      propertyId: home!.id,
      roomTypeId: room.id,
      ratePlanId: room.ratePlans[0]!.id,
      arrivalDate: day(0),
      departureDate: day(2),
      adults: 2,
      guestName: "Somebody Secret",
    },
  });
  expect(booked.status(), await booked.text()).toBe(201);
  await drain();

  // the mail itself is on the page, with the home and without the guest
  await page.reload();
  const mail = page.frameLocator('[data-testid="brief-preview"]');
  await expect(mail.getByText("Harbour Flat").first()).toBeVisible();
  await expect(mail.getByText("Secret")).toHaveCount(0);
  await expect(page.getByTestId("brief-subject")).toContainText("1 arrival");

  // no day to come on is refused, and what was chosen stays
  const days = page.getByTestId("brief-form").getByRole("checkbox");
  for (let i = 0; i < 7; i++) await days.nth(i).uncheck({ force: true });
  await page.getByTestId("brief-on").click();
  await expect(page.getByText("Choose at least one day.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Monday" }).check({ force: true });
  await page.getByRole("checkbox", { name: "Friday" }).check({ force: true });
  await page.getByTestId("brief-on").click();
  await expect(page.getByTestId("brief-page")).toHaveAttribute("data-on", "true");
  await expect(page.getByRole("checkbox", { name: "Friday" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Sunday" })).not.toBeChecked();
  await expect(page.getByTestId("brief-next")).toContainText(email);

  // the language of the header is the language of the mails, this one included
  const languages = page.getByTestId("language-menu");
  await languages.locator("summary").click();
  await languages.locator('button[value="fr"]').click();
  await expect(page.getByTestId("brief-subject")).toContainText("1 arrivée");
  await page.getByTestId("brief-now").click();
  await expect(page.getByTestId("brief-sent")).toContainText(email);
  await drain();
  const sent = await request.get("/api/v1/test/last-mail", {
    params: { template: "morning_brief", to: email },
  });
  expect(sent.ok()).toBe(true);
  const { mail: got } = (await sent.json()) as {
    mail: { locale: string; params: { brief: string } };
  };
  expect(got.locale).toBe("fr");
  expect(got.params.brief).toContain("Harbour Flat");
  expect(got.params.brief).not.toContain("Secret");

  await page.getByTestId("brief-off").click();
  await expect(page.getByTestId("brief-page")).toHaveAttribute("data-on", "false");
});
