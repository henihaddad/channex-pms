import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { pickOption } from "./ui";

/**
 * Online check-in (spec 10 §10.6a): the host says once what guests are asked. The guest answers
 * on their own page and the door code comes the moment they are done; the host gets the file for
 * the authority, uploads it there, and hears about it when a guest changes something afterwards.
 */
async function signUp(page: Page, stamp: string): Promise<string> {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Rita");
  await page.getByLabel("Email").fill(`check-in-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Doorstep Co");
  await page.getByLabel("Web address").fill(`doorstep-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
  return (await page.context().cookies()).find((c) => c.name === "pms_org")?.value ?? "";
}
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test("a guest checks in online, the door code follows, and the host reports them with one file", async ({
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
  const jonas = await stay("Jonas Weber", 0, 2);
  const marta = await stay("Marta Lima", 3, 5);
  await drain();

  // whose guests are reported goes by the country; the check-in time is when they can have come
  await page.goto(`/properties/${home!.id}`);
  const details = page.getByTestId("details-form");
  await pickOption(page, { locator: details.locator("[name=country]") }, { value: "PT" });
  await details.locator("[name=street]").fill("Cais da Ribeira 4");
  await details.locator("[name=postcode]").fill("4050-509");
  await details.locator("[name=city]").fill("Porto");
  await details.locator("[name=checkInTime]").fill("00:00");
  await details.getByRole("button", { name: /^Save/ }).click();

  // nothing is registered before the host says so, and the board says that it could be
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    await page.goto("/reservations/check-in");
    await expect(page.getByTestId("check-in-suggestion")).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await page.getByTestId("suggest-register").click();
  await page.waitForURL(/check-in\/settings/);
  const panel = page.getByTestId("asked-panel");
  await expect(panel).not.toContainText("SIBA");
  await page.getByTestId("ask-register").check();
  await expect(panel).toContainText("SIBA");
  await expect(panel).toContainText("passport number");
  await page.getByTestId("ask-rules").check();
  await page.getByTestId("rules-start").click();
  await expect(page.getByTestId("rules-preview")).toContainText("Jonas Weber has booked Harbour");
  await page.getByTestId("ask-hold").check();
  await page.getByTestId("save-setup").click();
  await expect(page.getByTestId("setup-save-bar")).toHaveCount(0);

  // the authority's numbers: a wrong one is said before anything is sent
  const numbers = page.getByTestId("numbers-listing");
  await numbers.locator("summary").click();
  await numbers.getByTestId("number-nif").fill("123456780");
  await numbers.getByTestId("number-unit").fill("0");
  await numbers.getByTestId("number-phone").fill("220000000");
  await numbers.getByTestId("number-contact").fill("Rita Sousa");
  await numbers.getByTestId("number-email").fill("rita@example.com");
  await numbers.getByTestId("save-numbers").click();
  await expect(numbers.getByTestId("number-nif")).toHaveAttribute("aria-invalid", "true");
  await numbers.getByTestId("number-nif").fill("999999990");
  await numbers.getByTestId("save-numbers").click();
  await expect(numbers.locator("summary")).toContainText("Entered");

  // the door code exists, and waits; the team sees why
  await page.goto(`/reservations/${jonas}`);
  await page.getByTestId("issue-code").click();
  await expect(page.getByTestId("stay-check-in")).toHaveAttribute("data-held", "true");
  const opened = page.context().waitForEvent("page");
  await page.getByTestId("open-portal").click();
  const guest = await opened;
  await expect(guest.getByTestId("guest-access")).toHaveAttribute("data-state", "held");
  await expect(guest.getByTestId("door-code")).toHaveCount(0);

  // the guest's own form: arrival, one page for each guest, the rules
  await guest.getByTestId("open-check-in").click();
  await guest.locator("#arrivalTime").fill("18:30");
  await guest.getByTestId("save-precheckin").click();
  await expect(guest).toHaveURL(/step=guests/);
  const f = (name: string) => guest.locator(`[name=${name}]`);
  const person = guest.getByTestId("person-form");
  await guest.getByTestId("next-guest").click();
  await expect(person).toHaveAttribute("data-guest", "1");
  await expect(f("surname")).toHaveValue("Weber");
  await f("nationality").first().selectOption("DE");
  await f("birthDay").fill("9");
  await f("birthMonth").selectOption("03");
  await f("birthYear").fill("1984");
  await guest.locator("label", { hasText: "Passport" }).first().click();
  await guest.getByTestId("save-person").click();
  // what is missing is listed, nothing typed is lost
  await expect(guest.getByTestId("person-problems").locator("li")).toHaveCount(1);
  await expect(f("birthYear")).toHaveValue("1984");
  await f("documentNumber").fill("C01X0006H");
  await guest.getByTestId("save-person").click();
  // a Portuguese guest gives a name, and is not reported
  await expect(person).toHaveAttribute("data-guest", "2");
  await f("nationality").first().selectOption("PT");
  await expect(f("documentNumber")).toHaveCount(0);
  await f("firstName").fill("Rui");
  await f("surname").fill("Reis");
  await guest.getByTestId("save-person").click();
  await expect(guest).toHaveURL(/step=rules/);
  await expect(guest.getByText("Jonas Weber has booked Harbour Loft")).toBeVisible();
  await guest.getByTestId("sign-rules").click();
  await expect(guest.locator("#agree")).toBeFocused();
  await guest.locator("#agree").check();
  await guest.getByTestId("sign-rules").click();
  await expect(guest.getByTestId("check-in-done")).toBeVisible();
  await guest.goto("/guest");
  await expect(guest.getByTestId("check-in-card")).toHaveAttribute("data-done", "true");
  await expect(guest.getByTestId("guest-access")).not.toHaveAttribute("data-state", "held");

  // one file: whoever is not Portuguese, in the authority's own format
  await page.goto("/reservations/check-in");
  const unit = page.getByTestId("report-unit");
  await expect(unit).toHaveAttribute("data-authority", "siba");
  await expect(unit.getByTestId("report-ready")).toContainText("1 stay ready, 1 guest");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    unit.getByTestId("download-file").click(),
  ]);
  const file = readFileSync(await download.path(), "latin1");
  expect(file).toContain("WEBER");
  expect(file).toContain("C01X0006H");
  expect(file).not.toContain("REIS");
  await unit.getByTestId("mark-sent").click();
  await expect(unit.getByTestId("report-ready")).toHaveCount(0);
  await expect(unit.getByTestId("report-sent")).toBeVisible();

  // the guest corrects a number afterwards: the stay comes back by itself
  await guest.goto("/guest/check-in?step=guests&list=1");
  await guest.getByTestId("guest-row").first().click();
  await f("documentNumber").fill("C01X0007K");
  await guest.getByTestId("save-person").click();
  await expect(guest).not.toHaveURL(/guest=/);
  await page.reload();
  await expect(unit.locator('[data-testid="report-row"][data-state="changed"]')).toHaveCount(1);
  await page.goto(`/reservations/${jonas}`);
  await expect(page.getByTestId("stay-registration")).toHaveAttribute("data-state", "changed");

  // the next guest is asked in one click, with the words they will get in front of the team
  await page.goto("/reservations/check-in");
  const next = page.getByTestId("arrival-row").filter({ hasText: "Marta Lima" });
  await expect(next).toHaveAttribute("data-form", "open");
  await next.getByTestId("ask-guest").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Hello Marta");
  await dialog.getByTestId("ask-guest-confirm").click();
  await expect(next.getByTestId("link-sent")).toBeVisible();

  // the same for the host's assistant: names and questions, never an answer
  const due = await page.request.get("/api/v1/registrations");
  expect(due.status(), await due.text()).toBe(200);
  expect(await due.text()).not.toContain("C01X000");
  const { units } = (await due.json()) as {
    units: { file: string | null; stays: { guest: string; state: string; version: string }[] }[];
  };
  const changed = units[0]!.stays.find((s) => s.state === "changed_since_sent")!;
  expect(changed.guest).toBe("Jonas Weber");
  const sent = await page.request.post(`/api/v1/reservations/${jonas}/registration`, {
    data: { propertyId: home!.id, version: changed.version },
  });
  expect(((await sent.json()) as { state: string }).state).toBe("sent");
  const open = (await (
    await page.request.get(`/api/v1/reservations/${marta}/check-in`)
  ).json()) as { done: boolean; wayInWaits: boolean; linkSentAt: string | null };
  expect(open).toMatchObject({ done: false, wayInWaits: true });
  expect(open.linkSentAt).not.toBeNull();
});
