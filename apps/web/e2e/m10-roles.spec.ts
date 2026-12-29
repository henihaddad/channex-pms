import { expect, test, type BrowserContext } from "@playwright/test";
import { evaluate, type Permission, type SystemRole } from "@pms/authz";
import handlers from "../handlers.manifest.json";
import { OWN_PAGES, PAGE_NEEDS } from "../src/app/(console)/nav";
import { hydrated, invite, join, linkOf, main, pathOf, samplePlaces, signUp } from "./sample";
import { fillDate, pickOption } from "./ui";

/**
 * Who sees what (spec 02 §2.2, §2.4, RBAC-10, RBAC-11). The owner of a company invites one person
 * for every role; each lands on the page their work is on, opens what their role opens and is
 * turned away everywhere else, on the pages and on the addresses behind them.
 */
const ORG = "org";
/** Whether a role may, and whether it is asked for its password first ("!" in the matrix). */
const may =
  (role: SystemRole, own = false) =>
  (permission: Permission): "yes" | "password" | "no" => {
    const d = evaluate({
      grants: [{ role, scope: { kind: "organization", id: ORG } }],
      permission,
      target: { kind: "organization", id: ORG },
      graph: { orgId: ORG, groupProperties: new Map() },
    });
    if (!d.allow || (d.rowFilter && !own)) return "no";
    return d.stepUp ? "password" : "yes";
  };

interface Handler {
  file: string;
  export: string;
  kind: "route" | "action";
  permission?: Permission;
  scope?: string;
  ownRows?: true;
}
/** Every address that is read without naming something: the reservations, the guests, the messages. */
const READS = (handlers as Handler[]).filter(
  (h): h is Handler & { permission: Permission } =>
    h.kind === "route" && h.export === "GET" && !!h.permission && !h.file.includes("["),
);
const addressOf = (h: Handler) => h.file.replace(/^src\/app/, "").replace(/\/route\.ts$/, "");

/** What the server answers first. The rest is left unread: one address never ends, the calendar's news. */
async function ask(
  ctx: BrowserContext,
  base: string,
  path: string,
): Promise<{ status: number; to: string }> {
  const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const answer = await fetch(new URL(path, base), {
    headers: { cookie },
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  });
  await answer.body?.cancel();
  return { status: answer.status, to: answer.headers.get("location") ?? "" };
}
/** At most `n` at a time: the development server builds each page the first time it is asked for. */
async function each<T>(items: readonly T[], n: number, run: (item: T) => Promise<void>) {
  const left = [...items];
  await Promise.all(
    Array.from({ length: n }, async () => {
      for (let x = left.shift(); x !== undefined; x = left.shift()) await run(x);
    }),
  );
}

const TEAM: ReadonlyArray<{ role: SystemRole; home: string; byLink?: true }> = [
  { role: "org_admin", home: "/" },
  { role: "property_manager", home: "/" },
  { role: "revenue_manager", home: "/" },
  { role: "reservations_agent", home: "/" },
  { role: "ops_coordinator", home: "/" },
  { role: "guest_relations", home: "/" },
  { role: "finance", home: "/" },
  { role: "viewer", home: "/" },
  { role: "cleaner", home: "/cleaner", byLink: true },
  { role: "maintenance_tech", home: "/cleaner", byLink: true },
];

test("everybody lands on their work, and nothing else opens for them", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(600_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Maya", `roles-${stamp}`);
  const hooks = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(hooks.status() === 404, "test hooks disabled");

  for (const { role, home, byLink } of TEAM) {
    const email = `${role}-${stamp}@example.com`;
    await invite(page, email, role);
    const { ctx, page: theirs } = await join(
      browser,
      await linkOf(request, email),
      "Ana Silva",
      byLink ? null : "another strong password!",
    );
    await expect.poll(() => [role, pathOf(theirs)]).toEqual([role, home]);
    // later the same day: the password they joined with counted for five minutes (spec 02 §2.6)
    await theirs.request.post("/api/v1/test/forget-password");

    const base = new URL(theirs.url()).origin;
    // the menu: every page it leads to opens
    if (home === "/") {
      const menu = theirs.getByRole("navigation", { name: "Main" }).getByRole("link");
      const hrefs = await menu.evaluateAll((all) => all.map((a) => a.getAttribute("href")!));
      expect(hrefs.length, role).toBeGreaterThan(2);
      for (const href of hrefs)
        expect([role, href, (await ask(ctx, base, href)).status]).toEqual([role, href, 200]);
    }
    // the pages, asked for by hand
    const wrong: string[] = [];
    await each(Object.entries(PAGE_NEEDS), 4, async ([href, needs]) => {
      const { status, to } = await ask(ctx, base, href);
      const own = may(role)(needs);
      // the first page takes whoever has their own to it
      const right = href === "/" && home !== "/" ? 307 : { yes: 200, password: 307, no: 403 }[own];
      if (status !== right) wrong.push(`${href} ${String(status)} not ${String(right)}`);
      // the password page knows what to open afterwards
      if (own === "password" && !to.endsWith(`/step-up?next=${encodeURIComponent(href)}`))
        wrong.push(`${href} leads to ${to}`);
    });
    // what reaches them on their own devices is theirs to choose, on the page their work is on
    await each(Object.entries(OWN_PAGES), 1, async ([href, needs]) => {
      const { status, to } = await ask(ctx, base, href);
      expect([role, href, may(role, true)(needs)]).toEqual([role, href, "yes"]);
      const phone = home === "/cleaner";
      if (status !== (phone ? 307 : 200)) wrong.push(`${href} ${String(status)}`);
      if (phone && !to.endsWith("/cleaner/settings")) wrong.push(`${href} leads to ${to}`);
    });
    const works = (["turnover:read_own", "maintenance:read"] as const).some(
      (p) => may(role, true)(p) === "yes",
    );
    const phonePage = (await ask(ctx, base, "/cleaner/settings")).status;
    if (phonePage !== (works ? 200 : 307)) wrong.push(`/cleaner/settings ${String(phonePage)}`);
    // and what the pages read, asked for without a page
    await each(READS, 4, async (h) => {
      const { status } = await ask(ctx, base, addressOf(h));
      // it wants to know something first, and has read nothing for anybody
      if (status === 400 || status === 422) return;
      const open = may(role, h.ownRows)(h.permission) === "yes";
      if ((status !== 403) !== open) wrong.push(`${addressOf(h)} ${String(status)}`);
    });
    expect([role, wrong]).toEqual([role, []]);
    await ctx.close();
  }
});

test("a team: invited, promoted, and gone without leaving work behind", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Maya", `team-${stamp}`);
  const drained = await request.post("/api/v1/test/drain", { data: { orgId } });
  test.skip(drained.status() === 404, "test hooks disabled");

  // an admin runs the team, but nobody hands out more than they hold themselves (RBAC-11)
  const adminMail = `admin-${stamp}@example.com`;
  await invite(page, adminMail, "org_admin");
  const admin = await join(
    browser,
    await linkOf(request, adminMail),
    "Ada",
    "another strong password!",
  );
  await admin.page.goto("/settings/members");
  const offered = admin.page.getByTestId("invite-form").locator('select[name="roleKey"] option');
  await expect(offered.filter({ hasText: "Admin" })).toHaveCount(1);
  await expect(offered.filter({ hasText: "Organization owner" })).toHaveCount(0);
  const mayaThere = admin.page.locator(`[data-member="team-${stamp}@example.com"]`);
  await expect(mayaThere).toContainText("Organization owner");
  await expect(mayaThere.getByRole("combobox")).toHaveCount(0);
  await expect(mayaThere.getByTestId("member-remove")).toHaveCount(0);
  await admin.ctx.close();

  // sent again: the first link stops working, the second one works
  const ruiMail = `rui-${stamp}@example.com`;
  await invite(page, ruiMail, "cleaner");
  const first = await linkOf(request, ruiMail);
  const waiting = page.locator(`[data-invitation="${ruiMail}"]`);
  await expect(waiting).toContainText("Cleaner");
  await waiting.getByTestId("invite-again").click();
  await expect(page.getByTestId("toast")).toContainText(ruiMail);
  const second = await linkOf(request, ruiMail);
  expect(second).not.toBe(first);
  const visitor = await browser.newContext();
  const door = await visitor.newPage();
  await door.goto(first);
  await expect(door.getByLabel("Your name")).toHaveCount(0);
  // a cleaner needs no password: the link in their mail is how they come back
  const rui = await join(browser, second, "Rui Tavares", null);
  await expect.poll(() => pathOf(rui.page)).toBe("/cleaner");

  // taken back: nobody gets in with it
  const wrongMail = `wrong-${stamp}@example.com`;
  await invite(page, wrongMail, "viewer");
  const dead = await linkOf(request, wrongMail);
  await page.locator(`[data-invitation="${wrongMail}"]`).getByTestId("invite-withdraw").click();
  await expect(page.locator(`[data-invitation="${wrongMail}"]`)).toHaveCount(0);
  await door.goto(dead);
  await expect(door.getByLabel("Your name")).toHaveCount(0);
  await visitor.close();

  // another role: what it can do is said first, and it counts from the next page on
  await page.reload();
  const row = page.locator(`[data-member="${ruiMail}"]`);
  await hydrated(row.getByRole("combobox"));
  await pickOption(page, { locator: row }, { value: "ops_coordinator" });
  await expect(page.getByTestId("member-question")).toBeVisible();
  await page.getByTestId("member-answer").click();
  await expect(page.getByTestId("toast")).toContainText("Rui Tavares");
  await expect(row.getByRole("combobox")).toHaveValue("ops_coordinator");
  await rui.page.goto("/");
  await expect(rui.page.getByRole("navigation", { name: "Main" })).toContainText("Operations");

  // gone: the page is closed to them at once
  await row.getByTestId("member-remove").click();
  await page.getByTestId("member-answer").click();
  await expect(row).toHaveCount(0);
  expect((await rui.page.goto("/operations"))?.status()).toBe(403);
  await expect(rui.page.getByRole("heading", { name: /nothing here for you/ })).toBeVisible();
  await rui.ctx.close();
});

test("a repair: given, fixed on the phone without a signal, and on the owner's bill", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(420_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Maya", `fix-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");

  await page.goto("/properties");
  const loft = await page.getByRole("link", { name: "Alfama Loft" }).first().getAttribute("href");

  // the owner of Alfama Loft pays for repairs there, as the agreement says
  await page.goto("/owners");
  await page.getByLabel("Name").fill("João Pinheiro");
  await page.getByTestId("create-owner").click();
  await page.getByTestId("owner-row").getByRole("link", { name: "João Pinheiro" }).click();
  await expect(page.getByTestId("owner-detail")).toBeVisible();
  await pickOption(
    page,
    { locator: main(page).locator('select[name="propertyId"]').first() },
    { label: /^Alfama Loft/ },
  );
  await fillDate(page, "effectiveFrom", "2026-01-01");
  await page.getByTestId("save-agreement").click();
  await expect(page.getByTestId("agreement-row")).toContainText("Alfama Loft");

  const tiagoMail = `tiago-${stamp}@example.com`;
  await invite(page, tiagoMail, "maintenance_tech");
  const { ctx, page: phone } = await join(
    browser,
    await linkOf(request, tiagoMail),
    "Tiago Nunes",
    null,
  );
  await expect(phone.getByText("No repairs for you right now.")).toBeVisible();
  // the pages of the place are the office's, and each of them says so
  for (const tab of ["", "/guide", "/pricing", "/booking-engine"])
    expect([tab, (await phone.request.get(`${loft}${tab}`)).status()]).toEqual([tab, 403]);

  // the office writes it down and gives it to Tiago
  await page.goto("/maintenance");
  await hydrated(page.getByTestId("report"));
  await page.getByTestId("report").click();
  const dialog = page.getByTestId("report-dialog");
  await pickOption(
    page,
    { locator: dialog.locator('select[name="place"]') },
    { label: "Alfama Loft" },
  );
  const words = dialog.locator('textarea[name="description"]');
  await words.fill("The boiler shows E9");
  // text selected with the mouse and let go beside the box: the dialog and what was typed stay
  const [field, box] = [(await words.boundingBox())!, (await dialog.boundingBox())!];
  await page.mouse.move(field.x + 90, field.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x - 40, field.y + 15, { steps: 3 });
  await page.mouse.up();
  await expect(words).toHaveValue("The boiler shows E9");
  await pickOption(
    page,
    { locator: dialog.locator('select[name="assigneeId"]') },
    { label: "Tiago Nunes" },
  );
  await dialog.getByRole("button", { name: "Report a problem" }).click();
  const row = page.getByTestId("issues").locator("[data-repair]");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-state", "assigned");

  // on the phone, in a cellar without a signal
  await phone.reload();
  const mine = phone.getByTestId("my-repair");
  await expect(mine).toContainText("The boiler shows E9");
  await expect(mine.getByTestId("repair-guests")).toHaveAttribute("data-inside", "0");
  await ctx.setOffline(true);
  await expect(phone.getByTestId("online-state")).toHaveText("Offline");
  await mine.getByTestId("repair-start").click();
  await expect(mine).toHaveAttribute("data-state", "in_progress");
  await mine.getByTestId("repair-finish").click();
  await mine.getByLabel("What did you do?").fill("New ignition electrode");
  await mine.getByTestId("repair-cost").fill("a lot");
  await mine.getByTestId("repair-send").click();
  await expect(mine.getByText(/Write an amount/)).toBeVisible();
  await mine.getByTestId("repair-cost").fill("80.50");
  await mine.getByTestId("repair-send").click();
  await expect(mine).toHaveAttribute("data-state", "closed");
  await expect(phone.getByTestId("pending-sync")).toContainText("2 updates");
  await ctx.setOffline(false);
  await expect(phone.getByTestId("pending-sync")).toHaveCount(0, { timeout: 20_000 });
  await phone.reload();
  await expect(phone.getByTestId("my-repair")).toHaveAttribute("data-state", "closed");
  await ctx.close();

  // the office reads what was done, and the owner's bill waits for a yes
  await page.goto("/maintenance");
  const done = page.getByTestId("repairs-done").locator("[data-repair]");
  await expect(done).toContainText("€80.50");
  await done.getByTestId("repair-open").click();
  const sheet = page.getByTestId("repair-sheet");
  await expect(sheet.locator('textarea[name="outcome"]')).toHaveValue("New ignition electrode");
  await expect(sheet.getByTestId("repair-expense")).toBeVisible();
  // a press that begins and ends beside it does close it
  await page.mouse.click(300, 400);
  await expect(sheet).toBeHidden();
  await page.goto("/owners/expenses");
  const expense = page.getByTestId("expense-row");
  await expect(expense).toHaveCount(1);
  await expect(expense).toHaveAttribute("data-state", "submitted");
  await expect(expense).toContainText("New ignition electrode");
});
