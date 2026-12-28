import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { deliver, phone, tap } from "./phone";
import { pickOption } from "./ui";

/** The app on the phone, and what it rings for (spec 09 §9.13). */

// the small headless browser shows no notifications
test.use({ channel: "chromium" });

const PASSWORD = "correct horse battery staple";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

interface Home {
  id: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}

async function newHost(page: Page, request: APIRequestContext, name: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const email = `${name}-${stamp}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("Phone Co");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    test.skip(r.status() === 404, "test hooks disabled");
    expect(r.ok(), await r.text()).toBe(true);
  };
  await drain();
  return { email, orgId, drain };
}

const homeOf = async (page: Page) =>
  ((await (await page.request.get("/api/v1/properties/inventory")).json()) as Home[])[0]!;

async function book(page: Page, home: Home, from: number, to: number) {
  const room = home.roomTypes[0]!;
  const made = await page.request.post("/api/v1/reservations", {
    data: {
      propertyId: home.id,
      roomTypeId: room.id,
      ratePlanId: room.ratePlans[0]!.id,
      arrivalDate: day(from),
      departureDate: day(to),
      adults: 2,
      guestName: "Nora Holm",
    },
  });
  expect(made.status(), await made.text()).toBe(201);
}

test("a phone rings when a guest waits, says why it stayed silent, and falls silent with its owner", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(180_000);
  const device = await phone(context);
  const { orgId, drain, email } = await newHost(page, request, "phone");
  await request.post("/api/v1/test/seed-portfolio", {
    data: { orgId, count: 1, days: 30, titles: ["Harbour Flat"], cities: ["Porto"] },
  });
  await drain();

  // switched on with one touch, and it says so at once
  await page.goto("/phone");
  const state = page.getByTestId("phone-switch");
  await expect(state).toHaveAttribute("data-state", "off");
  await expect(page.getByTestId("qr-code")).toHaveAttribute("data-text", /\/phone$/);
  await page.getByTestId("phone-on").click();
  await expect(state).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("phone-device")).toHaveAttribute("data-here", "true");
  await expect(page.getByTestId("phone-problem")).toHaveCount(0);
  expect((await device.rings(request)).map((r) => r.title)).toEqual(["It works"]);

  // what somebody did themselves is no news to them
  const home = await homeOf(page);
  await book(page, home, 9, 11);
  await drain();
  expect(await device.rings(request)).toHaveLength(1);

  // a guest writes: the phone shows who, where and what, and a tap opens the conversation
  const writes = async (guestName: string, body: string) => {
    const r = await request.post("/api/v1/test/message", {
      data: { propertyId: home.id, guestName, body },
    });
    expect(r.status()).toBe(201);
    await drain();
  };
  await writes("Clara Holm", "Is there a lift in the building?");
  const [, first] = await device.rings(request);
  expect(first).toMatchObject({
    title: "Clara Holm · Harbour Flat",
    body: "Is there a lift in the building?",
  });
  expect(await deliver(page, first!)).toEqual([{ title: first!.title, body: first!.body }]);
  await page.goto(new URL(await tap(page)).pathname + new URL(first!.navigate).search);
  await expect(page.getByTestId("conversation")).toContainText("Is there a lift");

  // names and words off the locked screen, by choice
  await page.goto("/phone");
  await expect(state).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("phone-log-row").first()).toHaveAttribute("data-state", "rung");
  await page.locator("input[name=names]").uncheck();
  await page.getByTestId("phone-save").click();
  await expect(page.getByTestId("phone-saved")).toBeVisible();
  await writes("Jonas Weber", "Can we bring our dog?");
  const hidden = (await device.rings(request))[2]!;
  expect(hidden.title).toBe("A guest wrote: Harbour Flat");
  expect(JSON.stringify(hidden)).not.toMatch(/Jonas|dog/);

  // quiet hours that hold now: it is kept for later, and the page says until when
  const hour = new Date().getUTCHours();
  const clock = (h: number) => `${String((h + 24) % 24).padStart(2, "0")}:00`;
  await page.goto("/phone");
  await pickOption(page, { testId: "phone-from" }, { value: clock(hour - 1) });
  await pickOption(page, { testId: "phone-to" }, { value: clock(hour + 3) });
  await page.getByTestId("phone-save").click();
  await expect(page.getByTestId("phone-saved")).toBeVisible();
  await writes("Mia Rossi", "How far is the beach?");
  expect(await device.rings(request)).toHaveLength(3);
  await page.reload();
  const newest = page.getByTestId("phone-log-row").first();
  await expect(newest).toHaveAttribute("data-state", "waiting");
  await expect(newest).toHaveAttribute("data-why", "quiet");
  await expect(newest).toContainText(clock(hour + 3));

  // signed out, the phone belongs to nobody
  await page.locator("input[name=quiet]").uncheck();
  await page.getByTestId("phone-save").click();
  await expect(page.getByTestId("phone-saved")).toBeVisible();
  const before = (await device.rings(request)).length;
  await page.getByTestId("account-menu").click();
  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL(/\/login/);
  await writes("Paul Beck", "Where do we park?");
  expect(await device.rings(request)).toHaveLength(before);

  // and rings again for the same person, without asking them anything
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await page.goto("/phone");
  await expect(state).toHaveAttribute("data-state", "on");
  await expect(page.getByTestId("phone-device")).toHaveAttribute("data-here", "true");
});

test("somebody who cleans with a link hears about a new clean at once", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const { drain } = await newHost(page, request, "phone-clean");
  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Rua Nova 4");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await drain();
  await page.goto("/operations/cleaners");
  await page.getByTestId("add-cleaner").first().click();
  await page.locator("#cleaner-name").fill("Rosa");
  await pickOption(page, { testId: "cleaner-language" }, { value: "pt" });
  await page.locator("label", { has: page.getByRole("checkbox", { name: "Rua Nova 4" }) }).click();
  await page.getByTestId("save-cleaner").click();
  await expect(page.getByTestId("cleaners-news")).toContainText("Rosa");

  // standing beside each other: the camera of her phone reads the address
  await page.getByTestId("show-code").click();
  const code = page.getByTestId("link-code").getByTestId("qr-code");
  await expect(code).toBeVisible();
  const link = new URL((await code.getAttribute("data-text"))!).pathname;

  const theirs = await browser.newContext({
    locale: "pt-PT",
    viewport: { width: 390, height: 844 },
  });
  const device = await phone(theirs);
  const rosa = await theirs.newPage();
  await rosa.goto(link);
  await rosa.getByTestId("phone-on").click();
  await expect(rosa.getByTestId("phone-switch")).toHaveAttribute("data-state", "on");
  expect(await device.rings(request)).toHaveLength(1);

  // an app of its own, which opens at her page
  const manifest = await rosa.locator('link[rel="manifest"]').getAttribute("href");
  const app = (await (await request.get(manifest!)).json()) as { start_url: string; lang: string };
  expect(app).toMatchObject({ start_url: link, lang: "pt" });

  await book(page, await homeOf(page), 2, 4);
  await drain();
  const [, clean] = await device.rings(request);
  expect(clean!.lang).toBe("pt");
  expect(clean!.title).toContain("Rua Nova 4");
  expect(new URL(clean!.navigate).pathname).toBe(link);
  expect(JSON.stringify(clean)).not.toContain("Nora");
  await deliver(rosa, clean!);
  expect(new URL(await tap(rosa)).pathname).toBe(link);

  await rosa.getByTestId("phone-off").click();
  await expect(rosa.getByTestId("phone-switch")).toHaveAttribute("data-state", "off");
  await book(page, await homeOf(page), 6, 8);
  await drain();
  expect(await device.rings(request)).toHaveLength(2);
  await theirs.close();
});
