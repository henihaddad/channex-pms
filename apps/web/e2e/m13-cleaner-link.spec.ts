import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { bookAlfama, hydrated, idOfAlfama, lisbonDay, samplePlaces, signUp } from "./sample";
import { aPhoto, pickOption, readLog } from "./ui";

/**
 * People who clean or repair and have no account: a link is all they need (spec 08 §8.7a, OPS-8,
 * OPS-20, spec 02 RBAC-13). Personas: the cleaner, the technician, and the host who sends the link.
 */
interface Office {
  page: Page;
  drain: () => Promise<unknown>;
  /** Bearer, for the host's assistant. */
  headers: { authorization: string };
}

/** A host with ten places, and a key for their assistant. */
async function office(page: Page, request: APIRequestContext, name: string): Promise<Office> {
  const orgId = await signUp(page, name, `${name.toLowerCase()}-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  await page.goto("/settings/api");
  await page.getByLabel("Key name").fill("Claude");
  await pickOption(page, { label: "Access" }, { value: "full" });
  await page.getByRole("button", { name: "Create key" }).click();
  const key = (await page.getByTestId("api-key-secret").textContent())!.trim();
  return {
    page,
    drain: () => request.post("/api/v1/test/drain", { data: { orgId }, timeout: 180_000 }),
    headers: { authorization: `Bearer ${key}` },
  };
}

interface Somebody {
  name: string;
  phone: string;
  language: string;
  repairs?: true;
  /** Whose new cleans are theirs: all of them, or those of one place. */
  cleans?: "all" | string;
}

/** Added by name on the page of the crews. Returns the words that are sent, and the link in them. */
async function add({ page }: Office, who: Somebody): Promise<{ words: string; link: string }> {
  await page.goto("/operations/crews");
  const open = page.getByTestId("add-person").first();
  await hydrated(open);
  await open.click();
  const form = page.getByTestId("person-form");
  await form.getByLabel("Name", { exact: true }).fill(who.name);
  if (who.repairs) await form.getByRole("radio", { name: "Repairs" }).check();
  await form.getByTestId("person-language").selectOption(who.language);
  if (who.cleans === "all") await form.getByText("All are theirs").click();
  else if (who.cleans) {
    await form.getByText("Theirs at some places").click();
    await form.getByRole("checkbox", { name: who.cleans }).check();
  }
  // a number no chat could find is said so, and nothing that was chosen is lost
  await form.getByLabel("Phone").fill("912 34");
  await form.getByTestId("person-save").click();
  await expect(form).toContainText("Write the number with the code of the country");
  await form.getByLabel("Phone").fill(who.phone);
  await form.getByTestId("person-save").click();
  return sent(page);
}

/** What stands in the window with the ways to send a link; closes it. */
async function sent(page: Page): Promise<{ words: string; link: string }> {
  const dialog = page.getByTestId("link-send");
  const words = await dialog.getByTestId("link-words").innerText();
  const chat = new URL((await dialog.getByTestId("send-whatsapp").getAttribute("href"))!);
  expect(chat.searchParams.get("text")).toBe(words);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  return { words, link: /\/cleaner\/\w{32}(\?\S+)?/.exec(words)![0] };
}

/** Somebody's phone, which knows nothing of us but the link. */
async function phoneOf(browser: Browser, link: string): Promise<Page> {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  await page.goto(link);
  await expect(page.getByTestId("cleaner-app")).toBeVisible();
  await hydrated(page.getByTestId("cleaner-app").locator('input[type="date"]'));
  return page;
}

const offline = (phone: Page, off: boolean) => phone.context().setOffline(off);
/** Everything that was done without a signal has reached the office. */
const allSent = (phone: Page) =>
  expect(phone.getByTestId("cleaner-app")).toHaveAttribute("data-queued", "0", {
    timeout: 20_000,
  });
/** The picture itself arrives, not only its frame. */
const shows = (photo: Locator) =>
  expect
    .poll(() => photo.locator("img").evaluate((x: HTMLImageElement) => x.naturalWidth))
    .toBeGreaterThan(0);

test("a clean from the first look to the last photo, by a link alone", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  const host = await office(page, request, "Lena");
  const alfama = await idOfAlfama(page);

  await page.goto("/operations/crews");
  const list = page.locator('[data-list="changeover"]');
  const write = list.getByRole("button", { name: "Write a list: After a stay" });
  await hydrated(write);
  await write.click();
  await page.keyboard.type("Beds made");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Bins emptied");
  await list.getByRole("button", { name: "Needs a photo: Beds made" }).click();
  await list.getByTestId("list-save").click();
  await expect(page.getByTestId("toast")).toContainText("The list is saved", { timeout: 20_000 });

  const rosa = await add(host, {
    ...{ name: "Rosa Lima", phone: "+351 912 345 678", language: "pt" },
    cleans: "Alfama Loft",
  });
  expect(rosa.words).toContain("Rosa");
  const row = page.locator('[data-person="Rosa Lima"]');
  await expect(row).toHaveAttribute("data-opened", "false");
  await expect(row.getByTestId("cleans-at")).toContainText("Alfama Loft");
  await expect(row).toContainText("+351 912 345 678");

  // nobody gives anything out: the clean after a booking is hers, and so is one the assistant adds
  await bookAlfama(page, "Nora Holm", lisbonDay(0), lisbonDay(2));
  await host.drain();
  const made = await request.post("/api/v1/cleans", {
    headers: host.headers,
    data: { propertyId: alfama, date: lisbonDay(0), kind: "deep" },
  });
  expect(made.status(), await made.text()).toBe(201);
  const { cleanId, cleaner } = (await made.json()) as {
    cleanId: string;
    cleaner: { name: string } | null;
  };
  expect(cleaner?.name).toBe("Rosa Lima");

  const phone = await phoneOf(browser, rosa.link);
  await expect(phone.locator("html")).toHaveAttribute("lang", "pt");
  const today = phone.getByTestId("cleaner-task");
  await expect(today).toHaveCount(1);
  await expect(today).toContainText("Alfama Loft");
  await expect(phone.locator("body")).not.toContainText("Nora");
  const next = phone.getByTestId("coming");
  await expect(next).toHaveCount(1);
  await next.locator("summary").click();
  await next.getByTestId("accept").click();
  await expect(next).toHaveAttribute("data-state", "accepted");

  await test.step("the office sees how far she is, while she is at it", async () => {
    await today.getByTestId("on-site").click();
    await today.getByTestId("item-bins_emptied").check();
    await expect(async () => {
      await page.goto(`/operations?date=${lisbonDay(0)}`);
      await expect(page.getByTestId("so-far")).toHaveText("1 of 2 done", { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("in a cellar, without a signal, she goes on", async () => {
    await offline(phone, true);
    await today.getByRole("button", { name: "Comunicar um problema" }).click();
    await today.locator("textarea[name=description]").fill("O chuveiro pinga.");
    await today.getByTestId("photos-problem").setInputFiles(aPhoto("shower"));
    await expect(today.getByTestId("photo")).toHaveCount(1);
    await today.getByTestId("report-issue").click();
    await expect(today.getByTestId("reported")).toContainText("O chuveiro pinga.");
    await today.getByTestId("photo-beds_made").setInputFiles(aPhoto("bed"));
    await expect(today.getByTestId("item-beds_made")).toBeChecked();
    await today.getByTestId("photos-home").setInputFiles([aPhoto("hall"), aPhoto("kitchen")]);
    await expect(today.getByTestId("photo")).toHaveCount(4);
    await expect(today.locator('[data-waiting="1"]')).toHaveCount(4);
    await today.getByTestId("done").click();
    await expect(today).toHaveAttribute("data-state", "done");
    await expect(phone.getByTestId("pending-sync")).toBeVisible();
    await offline(phone, false);
    await allSent(phone);
    await phone.reload();
    await expect(today).toHaveAttribute("data-state", "done");
    await expect(today.locator('[data-testid="photo"][data-waiting="0"]')).toHaveCount(4);
    await shows(today.getByTestId("photo").first());
    await expect(phone.getByTestId("refused")).toHaveCount(0);
  });

  await test.step("and the office has all of it on one page", async () => {
    await page.goto(`/operations?date=${lisbonDay(0)}`);
    await page.locator(`[data-task="${cleanId}"]`).getByRole("link").first().click();
    const clean = page.getByTestId("clean-page");
    await expect(clean).toHaveAttribute("data-state", "done");
    await expect(clean.locator('[data-testid="clean-list"] li[data-done="true"]')).toHaveCount(2);
    const home = clean.getByTestId("photos-of-home").getByTestId("photo");
    await expect(home).toHaveCount(2);
    await shows(home.first());
    await expect(clean.getByTestId("problem")).toContainText("O chuveiro pinga.");
    await shows(clean.getByTestId("problem").getByTestId("photo"));

    // somebody is in one of them: it goes for good, after a question
    await hydrated(home.first());
    await home.first().click();
    const large = page.getByTestId("photo-large");
    await large.getByTestId("photo-remove").click();
    await large.getByTestId("photo-remove-sure").click();
    await expect(page.getByTestId("toast")).toContainText("Photo deleted.");
    await expect(home).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
    await clean.getByTestId("inspect-clean").click();
    await expect(clean).toHaveAttribute("data-state", "inspected");
  });

  await test.step("the assistant answers whether the place is ready", async () => {
    const r = await request.get(`/api/v1/cleans/${cleanId}`, { headers: host.headers });
    expect(r.status(), await r.text()).toBe(200);
    const said = await r.text();
    expect(JSON.parse(said)).toMatchObject({
      state: "inspected",
      cleaner: { name: "Rosa Lima" },
      steps: [
        { step: "Beds made", done: true, needsPhoto: true },
        { step: "Bins emptied", done: true },
      ],
      foundBroken: [{ description: "O chuveiro pinga." }],
    });
    expect(said).not.toContain("/cleaner/");
  });

  await test.step("whoever repairs has a link too, and sees what is broken", async () => {
    const marek = await add(host, {
      ...{ name: "Marek", phone: "+48 512 345 678", language: "en" },
      repairs: true,
    });
    await page.goto("/maintenance");
    const who = page.getByTestId("repair-who").first();
    await hydrated(who);
    await who.selectOption({ label: "Marek" });
    await expect(page.getByTestId("toast")).toBeVisible();
    const his = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const tools = await his.newPage();
    await tools.goto(marek.link);
    const repair = tools.getByTestId("my-repair");
    await expect(repair).toContainText("O chuveiro pinga.");
    await shows(repair.getByTestId("photo"));
    await repair.getByTestId("repair-start").click();
    await expect(tools.getByTestId("cleaner-app")).toHaveAttribute("data-queued", "0");
    await his.close();
    // the log opens with a repair in it, and says who had a link
    await readLog(page, "maintenance:assign", "turnover:assign");
  });
  await phone.context().close();
});

test("whoever cannot come says so, and a link ends when the office says so", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  const host = await office(page, request, "Ivo");
  const first = await add(host, {
    ...{ name: "Rosa Lima", phone: "+351 912 345 678", language: "ar" },
    cleans: "all",
  });
  await bookAlfama(page, "Nora Holm", lisbonDay(1), lisbonDay(3));
  await bookAlfama(page, "Marek Dvořák", lisbonDay(5), lisbonDay(8));
  await host.drain();
  const phone = await phoneOf(browser, first.link);
  await expect(phone.locator("html")).toHaveAttribute("dir", "rtl");
  const coming = phone.getByTestId("coming");
  await expect(coming).toHaveCount(2);

  await test.step("yes to both, on the metro", async () => {
    await offline(phone, true);
    await phone.getByTestId("yes-to-all").click();
    await expect(phone.locator('[data-testid="coming"][data-state="accepted"]')).toHaveCount(2);
    await offline(phone, false);
    await allSent(phone);
    await phone.reload();
    await expect(phone.locator('[data-testid="coming"][data-state="accepted"]')).toHaveCount(2);
    await expect(phone.getByTestId("yes-to-all")).toHaveCount(0);
  });

  const lane = page.locator(`[data-lane="${lisbonDay(3)}"]`);
  await test.step("then she falls ill", async () => {
    await coming.first().locator("summary").click();
    await coming.first().getByTestId("cannot").click();
    await coming.first().locator("textarea[name=why]").fill("Tenho febre.");
    await coming.first().getByTestId("cannot-send").click();
    await expect(phone.getByTestId("said-no")).toBeVisible();
    await allSent(phone);
    await page.goto(`/operations?date=${lisbonDay(3)}`);
    await expect(lane).toContainText("Rosa Lima can’t: Tenho febre.");
    const ask = async (path: string): Promise<unknown> =>
      (await request.get(`/api/v1/cleans${path}`, { headers: host.headers })).json();
    const { cleans } = (await ask(
      `?firstDay=${lisbonDay(3)}&lastDay=${lisbonDay(3)}&filter=open`,
    )) as { cleans: Array<{ cleanId: string; cannot?: Array<{ name: string }> }> };
    expect(cleans.map((c) => c.cannot?.map((x) => x.name))).toEqual([["Rosa Lima"]]);
    expect(await ask(`/${cleans[0]!.cleanId}`)).toMatchObject({
      cannot: [{ name: "Rosa Lima", because: "Tenho febre." }],
    });
    // asked again in person, she does it after all
    await hydrated(lane.getByTestId("assignee"));
    await lane.getByTestId("assignee").selectOption({ label: "Rosa Lima (can’t)" });
    await expect(lane.locator('[data-state="assigned"]')).toHaveCount(1);
  });

  await test.step("her day as a message, for a phone that shows no notifications", async () => {
    await page.goto(`/operations?date=${lisbonDay(3)}&view=cleaner`);
    const send = page.locator('[data-person="Rosa Lima"]').getByTestId("send-day").first();
    await hydrated(send);
    await send.click();
    const day = await sent(page);
    expect(day.words).toContain("Alfama Loft");
    expect(day.link).toBe(`${first.link}?date=${lisbonDay(3)}`);
    await phone.goto(day.link);
    await expect(phone.getByTestId("cleaner-task")).toHaveAttribute("data-state", "assigned");
  });

  await test.step("what the office could not take stays on her page until she has read it", async () => {
    await offline(phone, true);
    await phone.getByTestId("accept").click();
    await lane.page().goto(`/operations?date=${lisbonDay(3)}`);
    await hydrated(lane.getByTestId("assignee"));
    await lane.getByTestId("assignee").selectOption({ label: "Ivo (you)" });
    await expect(page.getByTestId("toast")).toBeVisible();
    await offline(phone, false);
    const refused = phone.getByTestId("refused");
    await expect(refused).toBeVisible({ timeout: 20_000 });
    await expect(phone.getByTestId("cleaner-task")).toHaveCount(0);
    await refused.getByRole("button").click();
    await expect(refused).toHaveCount(0);
  });

  await test.step("in another language, and in the calendar of her phone", async () => {
    await phone.getByTestId("my-settings").click();
    await phone.getByRole("button", { name: "français" }).click();
    await expect(phone.getByRole("heading", { name: "Paramètres" })).toBeVisible();
    await expect(phone.locator('[data-topic="my_work"]')).toContainText("Votre travail");
    await expect(phone.getByTestId("calendar-open")).toHaveAttribute("href", /^webcal:/);
    const feed = await request.get(`${first.link}/calendar.ics`);
    expect(feed.headers()["content-type"]).toContain("text/calendar");
    const text = (await feed.text()).replaceAll("\r\n ", "");
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(text).toContain("SUMMARY:Alfama Loft");
    expect(text).not.toContain("Marek");
  });

  await test.step("a lost phone: another link, and the old one opens nothing", async () => {
    await page.goto("/operations/crews");
    const row = page.locator('[data-person="Rosa Lima"]');
    await expect(row).toHaveAttribute("data-opened", "true");
    await hydrated(row.getByTestId("person-change"));
    await row.getByTestId("person-change").click();
    await page.getByTestId("link-renew").click();
    await page.getByTestId("link-answer").click();
    const second = await sent(page);
    expect(second.link).not.toBe(first.link);
    await phone.goto(first.link);
    await expect(phone.getByTestId("link-gone")).toBeVisible();
    // a calendar is told that there is nothing, not asked for a password
    expect((await request.get(`${first.link}/calendar.ics`)).status()).toBe(404);
    await phone.goto(second.link);
    await expect(phone.getByTestId("coming")).toHaveCount(1);
    // the link opens her work and nothing else
    await phone.goto("/reservations");
    await expect(phone).toHaveURL(/\/login/);

    await hydrated(row.getByTestId("person-change"));
    await row.getByTestId("person-change").click();
    await page.getByTestId("person-remove").click();
    await page.getByTestId("link-answer").click();
    await expect(page.getByTestId("toast")).toContainText("Rosa Lima is off the team.");
    await expect(row).toHaveCount(0);
    await phone.goto(second.link);
    await expect(phone.getByTestId("link-gone")).toBeVisible();
    await page.goto(`/operations?date=${lisbonDay(8)}`);
    await expect(
      page.locator(`[data-lane="${lisbonDay(8)}"]`).locator('[data-state="planned"]'),
    ).toHaveCount(1);
  });
  await phone.context().close();
});
