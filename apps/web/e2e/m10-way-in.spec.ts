import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  hydrated,
  invite,
  join,
  linkOf,
  lisbonDay,
  main,
  openThread,
  samplePlaces,
  signUp,
} from "./sample";
import { fillDate, pickOption, readLog } from "./ui";

/**
 * How guests get in (spec 08 §8.4a, OPS-15 to OPS-17): said once for each place, and no guest is
 * told a code the door does not know. What the office types into a lock's app and what a cleaner
 * sets on a key box, with no signal either, ends in the same places: the reservation, the guest's
 * own page and the answer in the inbox.
 */
const place = (page: Page, title: string) =>
  main(page).getByTestId("way-place").filter({ hasText: title });
const doorsOf = (page: Page) => page.getByTestId("stay-doors");

/** Opens the panel of one place and picks a new code for each guest there. */
async function newCodeForEach(page: Page, title: string) {
  await page.goto("/properties/getting-in");
  await hydrated(place(page, title).getByTestId("way-open"));
  await place(page, title).getByTestId("way-open").click();
  const editor = page.getByTestId("way-editor");
  await editor.getByRole("radio", { name: "A new code for each guest" }).check();
  await editor.getByTestId("digits").selectOption("4");
  return editor;
}

async function bookedOnChannel(
  request: APIRequestContext,
  stay: { orgId: string; propertyId: string; guest: string; nights: string[] },
): Promise<string> {
  const { nights, ...who } = stay;
  const r = await request.post("/api/v1/test/booking", {
    data: { ...who, nights: Object.fromEntries(nights.map((n) => [n, 12_000])) },
  });
  expect(r.status()).toBe(201);
  return ((await r.json()) as { bookingId: string }).bookingId;
}

test("a guest is told their code once the door knows it, on their page and in the inbox", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `door-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Vera", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = async () =>
    expect((await request.post("/api/v1/test/drain", { data: { orgId } })).ok()).toBe(true);

  // said once: a new code for each guest, which the office types into the lock's app
  await page.goto("/properties/getting-in");
  await expect(main(page).getByTestId("way-place")).toHaveCount(10);
  await expect(main(page).getByTestId("teller")).toHaveCount(0);
  const editor = await newCodeForEach(page, "Alfama Loft");
  await editor.getByTestId("way-notes").fill("The keypad is to the right of the blue door.");
  await editor.getByTestId("save-way").click();
  await expect(place(page, "Alfama Loft")).toHaveAttribute("data-way", "per_guest");
  await expect(main(page).getByTestId("teller")).toHaveAttribute("data-state", "none");

  // a guest who arrives today, with a link to a page of their own
  await page.goto("/reservations/new");
  await pickOption(
    page,
    { locator: page.locator('select[name="propertyId"]') },
    { label: "Alfama Loft" },
  );
  await expect(page.locator('select[name="ratePlanId"] option:not([value=""])')).not.toHaveCount(0);
  await fillDate(page, "arrivalDate", lisbonDay(0));
  await fillDate(page, "departureDate", lisbonDay(3));
  await page.getByLabel("Full name").fill("Clara Vidal");
  await page.getByLabel("Email", { exact: true }).fill(`clara-${slug}@example.com`);
  await page.getByTestId("send-confirmation").check();
  await page.getByTestId("create-booking").click();
  await expect(page.getByTestId("reservation-detail")).toBeVisible();
  const reservation = new URL(page.url()).pathname;
  await drain();

  // it is time, but the door does not know the code: the guest reads that, and so does the host
  const { mail } = (await (
    await request.get(
      `/api/v1/test/last-mail?template=booking_confirmation&to=clara-${slug}@example.com`,
    )
  ).json()) as { mail: { params: { portalUrl: string } } };
  const link = new URL(mail.params.portalUrl);
  const guest = await (await browser.newContext({ locale: "en-GB" })).newPage();
  await guest.goto(link.pathname + link.search);
  const access = guest.getByTestId("guest-access");
  await expect(access).toHaveAttribute("data-state", "waiting");
  await expect(access.getByTestId("door-code")).toHaveCount(0);
  await guest
    .getByPlaceholder("Ask anything about your stay")
    .fill("Hello, how do we get into the flat?");
  await guest.getByTestId("send-guest-message").click();
  await expect(
    guest.locator('[data-testid="guest-messages"] li[data-direction="inbound"]'),
  ).toHaveCount(1);
  await openThread(page, "Clara Vidal");
  const card = main(page).locator('[data-testid="answer-card"][data-ask="arrival"]');
  await expect(card).toHaveAttribute("data-fact", "code_not_set");
  await page.goto(reservation);
  await expect(doorsOf(page)).toHaveAttribute("data-state", "not_set");

  // the code is on the list of the doors; pressed by mistake it is taken back
  await page.goto("/properties/getting-in");
  const toDo = main(page).getByTestId("code-to-do").filter({ hasText: "Clara Vidal" });
  const said = page.getByTestId("toast");
  await hydrated(toDo.getByTestId("set-code-open"));
  await toDo.getByTestId("set-code-open").click();
  const dialog = page.getByTestId("set-code");
  await expect(dialog.getByTestId("code-to-set")).toHaveText(/^\d{4}$/);
  const code = (await dialog.getByTestId("code-to-set").textContent())!;
  await dialog.getByTestId("code-is-on").click();
  await expect(said).toContainText("The door knows the code of Clara Vidal now");
  await expect(toDo).toHaveCount(0);
  await page.getByTestId("toast-action").click();
  await expect(toDo).toHaveCount(1);
  await guest.reload();
  await expect(access).toHaveAttribute("data-state", "waiting");
  await toDo.getByTestId("set-code-open").click();
  await expect(dialog.getByTestId("code-to-set")).toHaveText(code);
  await dialog.getByTestId("code-is-on").click();
  await expect(toDo).toHaveCount(0);

  // from now on everybody who asks hears it: the host before the guest has looked, and the guest
  await page.goto(reservation);
  await expect(doorsOf(page)).toHaveAttribute("data-state", "ready");
  await openThread(page, "Clara Vidal");
  await expect(card).toHaveAttribute("data-fact", "door_code");
  await expect(card).toContainText(code);
  await expect(main(page).getByTestId("guest-body")).toHaveValue(
    new RegExp(`${code}[\\s\\S]*to the right of the blue door`),
  );
  await guest.reload();
  await expect(access).toHaveAttribute("data-state", "revealed");
  await expect(access.getByTestId("door-code")).toHaveText(code);
  await expect(access).toContainText("to the right of the blue door");
  await page.goto(reservation);
  await expect(doorsOf(page)).toHaveAttribute("data-state", "told");

  // the keypad does not take it: another one for this guest, and the old one has to go
  await hydrated(doorsOf(page).getByTestId("stay-doors-open"));
  await doorsOf(page).getByTestId("stay-doors-open").click();
  await page.getByTestId("another-code").click();
  await page.getByLabel("A code for this guest only").fill("73.92");
  await expect(page.getByTestId("typed-code")).toContainText("letters, digits");
  await page.getByLabel("A code for this guest only").fill("7392");
  await page.getByRole("checkbox", { name: /The door knows it already/ }).check();
  await page.getByTestId("typed-code-save").click();
  await expect(said).toContainText("Clara: there is another code now");
  await guest.reload();
  await expect(access.getByTestId("door-code")).toHaveText("7392");
  await page.goto("/properties/getting-in");
  const old = main(page).getByTestId("code-to-take-off");
  await expect(old).toContainText("no longer needed by Clara Vidal");
  await hydrated(old.getByTestId("code-is-off"));
  await old.getByTestId("code-is-off").click();
  await expect(old).toHaveCount(0);

  await readLog(page, "access_credential:issue", "access_credential:revoke");
});

test("the cleaner sets the next guest's code on the key box, without a signal too", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const slug = `keybox-${Date.now().toString(36)}`;
  const orgId = await signUp(page, "Vera", slug);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const drain = async () =>
    expect((await request.post("/api/v1/test/drain", { data: { orgId } })).ok()).toBe(true);
  const email = `rosa-${slug}@example.com`;
  await invite(page, email, "cleaner");
  const rosa = await join(
    browser,
    await linkOf(request, email),
    "Rosa Lima",
    "correct horse battery staple",
  );
  const phone = rosa.page;
  await expect(phone.getByTestId("cleaner-app")).toBeVisible();

  // a key box knows one code at a time: whoever cleans before the guest sets it
  const editor = await newCodeForEach(page, "Cascais Sea View");
  await editor
    .getByTestId("opens")
    .getByRole("radio", { name: "A key box" })
    .check({ force: true });
  await editor.getByRole("radio", { name: "Whoever cleans before the guest" }).check();
  await editor.getByTestId("way-notes").fill("The key box hangs behind the plant pot.");
  await editor.getByTestId("staff-note").fill("The spare key is with the café next door.");
  await editor.getByTestId("save-way").click();
  await expect(place(page, "Cascais Sea View")).toHaveAttribute("data-way", "per_guest");
  const propertyId = (await place(page, "Cascais Sea View").getAttribute("data-place"))!;

  // one guest leaves tomorrow, the next one comes: the clean between them is Rosa's
  const [today, tomorrow] = [lisbonDay(0), lisbonDay(1)];
  await bookedOnChannel(request, { orgId, propertyId, guest: "Bruno Costa", nights: [today] });
  const next = await bookedOnChannel(request, {
    orgId,
    propertyId,
    guest: "Greta Holm",
    nights: [tomorrow, lisbonDay(2)],
  });
  await drain();
  await page.goto(`/reservations/${next}`);
  await expect(doorsOf(page)).toHaveAttribute("data-state", "not_set");
  // Bruno comes before anybody cleans: his code is for the office, hers is not
  await page.goto("/properties/getting-in");
  await expect(main(page).getByTestId("code-to-do")).toHaveCount(1);
  await expect(main(page).getByTestId("code-to-do")).toContainText("Bruno Costa");
  await expect(main(page).getByTestId("doors-to-do")).toContainText(
    "1 more is put on the door with the clean",
  );
  await page.goto(`/operations?date=${tomorrow}`);
  const who = page.locator(`[data-lane="${tomorrow}"]`).getByTestId("assignee");
  await hydrated(who);
  await who.selectOption({ label: "Rosa Lima" });
  await expect(
    page.locator(`[data-lane="${tomorrow}"]`).locator('[data-state="assigned"]'),
  ).toHaveCount(1);

  // on the phone: how she gets in, and the code to set; the clean is not done without it
  await phone.goto("/cleaner");
  await phone.locator('input[type="date"]').fill(tomorrow);
  await expect(phone.getByTestId("cleaner-task")).toHaveCount(1);
  await expect(phone.getByTestId("get-in")).toContainText("The spare key is with the café");
  await phone.getByTestId("accept").click();
  await phone.getByTestId("on-site").click();
  await expect(phone.getByTestId("cleaner-app")).toHaveAttribute("data-queued", "0");
  const box = phone.getByTestId("next-code");
  await expect(box).toHaveAttribute("data-state", "open");
  const code = (await box.getByTestId("next-code-digits").textContent())!;
  expect(code).toMatch(/^\d{4}$/);
  await expect(phone.getByTestId("done")).toBeDisabled();
  await rosa.ctx.setOffline(true);
  await expect(phone.getByTestId("online-state")).toHaveText("Offline");
  await box.getByTestId("code-set").check();
  await expect(box).toHaveAttribute("data-state", "set");
  await phone.getByTestId("done").click();
  await expect(phone.getByTestId("pending-sync")).toContainText("waiting to sync");
  await rosa.ctx.setOffline(false);
  await expect(phone.getByTestId("pending-sync")).toHaveCount(0, { timeout: 20_000 });
  await expect(phone.getByTestId("cleaner-task")).toHaveAttribute("data-state", "done");

  // and the office knows: the same code, on the key box
  await page.goto(`/reservations/${next}`);
  await expect(doorsOf(page)).toHaveAttribute("data-state", "ready");
  await hydrated(doorsOf(page).getByTestId("show-code"));
  await doorsOf(page).getByTestId("show-code").click();
  await expect(doorsOf(page).getByTestId("covered-code")).toContainText(code);
  await rosa.ctx.close();
});
