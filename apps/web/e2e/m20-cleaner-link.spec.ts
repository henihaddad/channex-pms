import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { photo, pickOption } from "./ui";

/** Somebody who cleans and has no account: a link is all they need (spec 08 §8.7a). */
const PASSWORD = "correct horse battery staple";

/** The day in Lisbon, where the listing is. */
const day = (n: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(
    new Date(Date.now() + n * 86_400_000),
  );

interface Home {
  id: string;
  roomTypes: { id: string; ratePlans: { id: string }[] }[];
}

/** One listing of somebody new, and Rosa, who cleans it as a rule. */
async function house(page: Page, request: APIRequestContext, name: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Lena");
  await page.getByLabel("Email").fill(`${name}-${stamp}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Organization name").fill("Clean Co");
  await page.getByLabel("Web address").fill(`${name}-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip((await drain()).status() === 404, "test hooks disabled");

  await page.goto("/properties/new");
  await page.getByLabel("Property name").fill("Rua Nova 4");
  await page.getByTestId("create-property").click();
  await expect(page.getByTestId("property-state")).toBeVisible();
  await drain();
  const [home] = (await (await page.request.get("/api/v1/properties/inventory")).json()) as Home[];
  const room = home!.roomTypes[0]!;

  await page.goto("/operations/crews");
  await page.getByLabel("Checklist name").fill("After check-out");
  await page.locator("select[name=taskType]").selectOption("departure");
  await page.getByRole("button", { name: "Add checklist" }).click();
  await expect(page.getByText("After check-out · Check-out clean")).toBeVisible();

  // added with a number that WhatsApp could not find; what was typed and chosen is still there
  const email = `rosa-${stamp}@example.com`;
  await page.goto("/operations/cleaners");
  await page.getByTestId("add-cleaner").first().click();
  await page.locator("#cleaner-name").fill("Rosa");
  await pickOption(page, { testId: "cleaner-language" }, { value: "pt" });
  await page.locator("#cleaner-phone").fill("912 345 678");
  await page.locator("#cleaner-email").fill(email);
  await page.getByText("E-mail them their link now").click();
  const theirs = page.getByRole("checkbox", { name: "Rua Nova 4" });
  await page.locator("label", { has: theirs }).click();
  await page.getByTestId("save-cleaner").click();
  await expect(page.locator("#cleaner-phone-error")).toBeVisible();
  await expect(page.locator("select[name=language]")).toHaveValue("pt");
  await expect(theirs).toBeChecked();
  await page.locator("#cleaner-phone").fill("+351 912 345 678");
  await page.getByTestId("save-cleaner").click();
  await expect(page.getByTestId("cleaners-news")).toContainText("Rosa has a page now");
  const chat = new URL((await page.getByTestId("send-whatsapp").getAttribute("href")) ?? "");
  expect(chat.pathname).toBe("/351912345678");
  const link = /\/clean\/[\w-]+/.exec(chat.searchParams.get("text") ?? "")![0];

  // how to get in is written once, for the home
  const row = page.locator(`[data-home="${home!.id}"]`);
  await expect(row.getByTestId("whose")).toHaveText("Rosa");
  await row.locator("summary").click();
  await expect(row.getByTestId("home-cleaner").locator("option:checked")).toHaveText("Rosa");
  await row.locator("textarea").fill("Key box by the blue door, code 4471.");
  await row.getByTestId("save-home").click();
  await expect(page).toHaveURL(/home=/);

  return {
    drain,
    link,
    email,
    book: async (from: number, to: number) => {
      const made = await page.request.post("/api/v1/reservations", {
        data: {
          propertyId: home!.id,
          roomTypeId: room.id,
          ratePlanId: room.ratePlans[0]!.id,
          arrivalDate: day(from),
          departureDate: day(to),
          adults: 2,
          guestName: "Nora Holm",
        },
      });
      expect(made.status(), await made.text()).toBe(201);
      await drain();
      return ((await made.json()) as { reservationId: string }).reservationId;
    },
  };
}

test("a clean from the first yes to the last photo, on a phone and without an account", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "link");
  const stay = await h.book(0, 1);
  const last = await request.get(
    `/api/v1/test/last-mail?template=cleaner_notice&to=${encodeURIComponent(h.email)}`,
  );
  const { mail } = (await last.json()) as { mail: { params: Record<string, string> } };
  expect(new URL(mail.params.url!).pathname).toBe(h.link);
  expect(JSON.stringify(mail)).not.toContain("4471");

  const phone = await browser.newContext({
    locale: "pt-PT",
    viewport: { width: 390, height: 844 },
  });
  const rosa = await phone.newPage();
  await rosa.goto(h.link);
  await expect(rosa.getByTestId("clean-hero")).toContainText("Hoje não há limpezas");
  const job = rosa.getByTestId("job");
  await expect(rosa.getByTestId("group-tomorrow").getByTestId("job")).toHaveCount(1);
  // the way in is there from the day before; who sleeps there is not her business
  await expect(job.getByTestId("way-in")).toContainText("code 4471");
  await expect(rosa.locator("body")).not.toContainText("Nora");
  await job.getByTestId("yes").click();
  await expect(job).toHaveAttribute("data-state", "accepted");
  const feed = await (await request.get(`${h.link}/calendar.ics`)).text();
  expect(feed).toContain("BEGIN:VEVENT");
  expect(feed).not.toContain("4471");

  // the host sees the yes, writes a note, and the guests leave a day early
  await page.goto(`/operations?date=${day(1)}`);
  await page
    .locator(`[data-lane="${day(1)}"]`)
    .getByTestId("open-clean")
    .click();
  const clean = page.getByTestId("clean");
  await expect(clean).toHaveAttribute("data-state", "accepted");
  const address = page.url();
  await page.locator("textarea[name=note]").fill("The cot goes back into the cupboard.");
  await page.getByTestId("save-note").click();
  await page.goto(`/reservations/${stay}`);
  await page.getByTestId("check-in").click();
  await page.getByTestId("check-out").click();
  await expect(page.getByTestId("check-out")).toHaveCount(0);

  await rosa.reload();
  await expect(job.getByTestId("guests-left")).toBeVisible();
  await expect(job.getByTestId("note")).toContainText("The cot goes back");
  await job.getByTestId("here").click();
  await job.getByTestId("tick-bins_emptied").check();
  await job.getByTestId("finish").click();
  await expect(job.getByTestId("job-problem")).toContainText("Beds made");
  await job.getByTestId("problem").click();
  await job.getByTestId("problem-what").fill("The shower drips.");
  await job.getByTestId("problem-photo").setInputFiles(photo("bath"));
  await expect(job.locator('[data-testid="photo"][data-sent="true"]')).toHaveCount(1);
  await job.getByTestId("problem-send").click();
  await expect(job.getByTestId("told")).toContainText("The shower drips.");

  // in a cellar, without a signal: she goes on, and all of it arrives by itself
  await phone.setOffline(true);
  await job.getByTestId("tick-keys_in_lockbox").check();
  await job.getByTestId("photo-beds_made").setInputFiles(photo("bed"));
  await job.getByTestId("photo-bathroom_cleaned").setInputFiles(photo("bath"));
  await expect(job.getByTestId("photo")).toHaveCount(2);
  await job.getByTestId("finish").click();
  await expect(rosa.getByTestId("offline")).toBeVisible();
  await phone.setOffline(false);
  await expect(rosa.getByTestId("offline")).toHaveCount(0, { timeout: 20_000 });
  await expect(job).toHaveAttribute("data-state", "done");
  await rosa.reload();
  await expect(job).toHaveAttribute("data-state", "done");
  await phone.close();

  await page.goto(address);
  await expect(clean).toHaveAttribute("data-state", "done");
  await expect(page.locator('[data-testid="clean-list"] li[data-done="true"]')).toHaveCount(4);
  await expect(page.getByTestId("problem")).toContainText("The shower drips.");
  const seen = page.getByTestId("clean-photo").first();
  await expect.poll(() => seen.evaluate((x: HTMLImageElement) => x.naturalWidth)).toBe(24);
  await page.getByTestId("inspect-clean").click();
  await expect(clean).toHaveAttribute("data-state", "inspected");
});

test("who can’t come says so, and a link can be taken back", async ({ page, request, browser }) => {
  test.setTimeout(240_000);
  const h = await house(page, request, "cannot");
  await h.book(1, 4);
  const phone = await browser.newContext({
    locale: "ar",
    viewport: { width: 390, height: 844 },
  });
  const rosa = await phone.newPage();
  await rosa.goto(h.link);
  // weeks away it is one line; opened, it says no more about the way in than when it will be there
  const job = rosa.getByTestId("group-later").getByTestId("job");
  await job.locator("summary").first().click();
  await expect(job.getByTestId("way-in-later")).toBeVisible();
  await job.getByTestId("no").click();
  await job.getByTestId("no-why").fill("Estou de férias.");
  await job.getByTestId("no-send").click();
  await expect(rosa.getByTestId("said")).toContainText("Rua Nova 4");
  await expect(rosa.getByTestId("job")).toHaveCount(0);
  await h.drain();

  await page.goto(`/operations?date=${day(4)}`);
  const lane = page.locator(`[data-lane="${day(4)}"]`);
  await expect(lane.getByTestId("cannot")).toContainText("Estou de férias.");
  // whoever plans with the assistant sees the same
  const nobody = await page.request.get(
    `/api/v1/cleans?from=${day(0)}&until=${day(7)}&show=nobody`,
  );
  expect(await nobody.text()).toContain("Estou de férias.");
  await pickOption(page, { locator: lane.getByTestId("assignee") }, { label: "Rosa" });
  await lane.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(lane.locator('[data-state="assigned"]')).toHaveCount(1);

  // asked again in person, she does it after all
  await rosa.reload();
  await job.locator("summary").first().click();
  await job.getByTestId("yes").click();
  await expect(job).toHaveAttribute("data-state", "accepted");

  // two more come, and she says yes to both on the metro; so does the page's new language
  await h.book(6, 8);
  await h.book(9, 11);
  await rosa.reload();
  await expect(job).toHaveCount(3);
  await phone.setOffline(true);
  await rosa.getByTestId("all-yes").click();
  await expect(rosa.getByTestId("all-yes")).toHaveCount(0);
  await expect(rosa.locator('[data-testid="job"][data-state="accepted"]')).toHaveCount(3);
  await expect(rosa.getByTestId("offline")).toBeVisible();
  await rosa.getByTestId("language").selectOption("fr");
  await expect(rosa.getByTestId("language")).toHaveValue("fr");
  await phone.setOffline(false);
  await expect(rosa.getByTestId("offline")).toHaveCount(0, { timeout: 20_000 });
  await expect(rosa.getByTestId("clean-page")).toHaveAttribute("lang", "fr");
  await rosa.reload();
  await expect(rosa.locator('[data-testid="job"][data-state="accepted"]')).toHaveCount(3);

  await page.goto("/operations/cleaners");
  await page.getByTestId("change-cleaner").click();
  await page.getByTestId("remove-cleaner").click();
  await page.getByTestId("remove-cleaner-confirm").click();
  await expect(page.getByTestId("cleaners-news")).toBeVisible();
  await rosa.reload();
  await expect(rosa.getByTestId("clean-invalid")).toBeVisible();
  await phone.close();
});
