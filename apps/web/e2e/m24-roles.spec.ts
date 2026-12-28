import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SYSTEM_ROLE_TABLE, type Permission, type RoleKey } from "@pms/authz";
import { hire, invite, newHost, oneHome } from "./team";
import { pickOption } from "./ui";

/** Each role has its own part of the console, and nothing in it ends at a refusal (spec 02 §2.4a). */

const STARTS: Array<[RoleKey, string]> = [
  ["cleaner", "/cleaner"],
  ["maintenance_tech", "/maintenance"],
  ["reservations_agent", "/"],
  ["ops_coordinator", "/"],
  ["guest_relations", "/"],
  ["revenue_manager", "/"],
  ["finance", "/"],
  ["viewer", "/"],
];

interface Handler {
  file: string;
  export: string;
  permission?: Permission;
}
const json = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

/** What each form of this build sends, and the right that it takes. Null for a build elsewhere. */
function rightsOfForms(): Map<string, Permission> | null {
  const web = join(__dirname, "..");
  const refs = join(web, ".next/server/server-reference-manifest.json");
  if (!existsSync(refs)) return null;
  const needs = new Map(
    json<Handler[]>(join(web, "handlers.manifest.json")).map((h) => [
      `apps/web/${h.file}#${h.export}`,
      h.permission,
    ]),
  );
  const { node } = json<{ node: Record<string, { filename: string; exportedName: string }> }>(refs);
  return new Map(
    Object.entries(node).flatMap(([id, a]) => {
      const right = needs.get(`${a.filename}#${a.exportedName}`);
      return right ? [[id, right] as const] : [];
    }),
  );
}

/** The links of a page, and the actions of its forms that can be sent, as they are without a script. */
function read(html: string) {
  const d = new DOMParser().parseFromString(html, "text/html");
  const id = /\$ACTION_ID_([0-9a-f]{42})|"id":"([0-9a-f]{42})"/g;
  return {
    links: [...d.querySelectorAll("a[href^='/']")].map((a) => a.getAttribute("href")!),
    actions: [...d.querySelectorAll("form")].flatMap((f) => {
      // a form inside of a closed fieldset is there to be read
      const sends = [...f.querySelectorAll("button:not([type=button]), input[type=submit]")];
      if (!sends.some((b) => !b.matches(":disabled"))) return [];
      return [...f.querySelectorAll("[name]")].flatMap((x) =>
        [...`${x.getAttribute("name")} ${x.getAttribute("value")}`.matchAll(id)].map(
          (m) => m[1] ?? m[2]!,
        ),
      );
    }),
  };
}

/** Every link that somebody finds, followed: what refuses, and which form their role may not send. */
async function walk(
  context: BrowserContext,
  blank: Page,
  role: RoleKey,
  rights: Map<string, Permission> | null,
): Promise<{ pages: number; theirs: string[]; wrong: string[] }> {
  const may = SYSTEM_ROLE_TABLE[role].allow;
  // one reservation stands for all of them
  const kind = (href: string) => href.split("?")[0]!.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "*");
  const seen = new Set(["/"]);
  const queue = [{ href: "/", from: "the start" }];
  const wrong: string[] = [];
  const theirs = new Set<Permission>();
  let pages = 0;
  while (queue.length > 0) {
    await Promise.all(
      queue.splice(0, 4).map(async ({ href, from }) => {
        const r = await context.request.get(href);
        pages++;
        if (r.status() !== 200) wrong.push(`${r.status()} at ${href}, linked from ${from}`);
        if (!r.headers()["content-type"]?.includes("text/html")) return;
        const { links, actions } = await blank.evaluate(read, await r.text());
        for (const action of actions) {
          const right = rights?.get(action);
          if (!right) continue;
          if (may.has(right)) theirs.add(right);
          else wrong.push(`a form that takes ${right} on ${kind(href)}`);
        }
        for (const link of links) {
          // files, and the pages of guests and cleaners, which open without an account
          if (/^\/(api|book|guest|pay|offer|clean)\b/.test(link) || seen.has(kind(link))) continue;
          seen.add(kind(link));
          queue.push({ href: link, from: kind(href) });
        }
      }),
    );
  }
  return { pages, theirs: [...theirs], wrong: [...new Set(wrong)] };
}

test("every role starts on a page of its own, and no link or form in its console refuses it", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const host = await newHost(page, "Roles Co");
  const home = await oneHome(page, host, "Harbour Flat");
  // somebody who stays there next week, and somebody who asks a question
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const room = home.roomTypes[0]!;
  const booked = await page.request.post("/api/v1/reservations", {
    data: {
      propertyId: home.id,
      roomTypeId: room.id,
      ratePlanId: room.ratePlans[0]!.id,
      arrivalDate: day(7),
      departureDate: day(10),
      adults: 2,
      guestName: "Nora Holm",
    },
  });
  expect(booked.status(), await booked.text()).toBe(201);
  const asked = await page.request.post("/api/v1/test/message", {
    data: { propertyId: home.id, guestName: "Clara Holm", body: "Is there a lift?" },
  });
  expect(asked.status()).toBe(201);
  await host.drain();
  const rights = rightsOfForms();
  // where the markup is taken apart: a page that belongs to nobody
  const blank = await (await browser.newContext()).newPage();
  for (const [role, start] of STARTS)
    await test.step(role, async () => {
      const { context, page: theirs } = await hire(page, browser, role);
      await expect(theirs).toHaveURL(new RegExp(`${start}$`));
      const walked = await walk(context, blank, role, rights);
      expect(walked.wrong).toEqual([]);
      expect(walked.pages).toBeGreaterThan(2);
      // the forms are really read: what the desk does is among them
      if (role === "reservations_agent" && rights)
        expect(walked.theirs).toEqual(
          expect.arrayContaining(["booking:cancel", "booking:check_in_out"]),
        );
      if (role === "cleaner") {
        // what is not theirs says so, to whoever types the address
        const refused = await theirs.goto("/reservations");
        expect(refused?.status()).toBe(403);
        await expect(theirs.locator("main")).toHaveCount(1);
        await expect(theirs.locator("main")).toContainText("Your role doesn't include");
      }
      if (role === "viewer") {
        // to be read, not to be changed: it says so, and has no button
        await theirs.goto("/settings/organization");
        await expect(theirs.getByTestId("read-only")).toBeAttached();
        await expect(theirs.getByRole("main")).toContainText("Your role can read this");
        await expect(theirs.getByRole("main").getByRole("button")).toHaveCount(0);
      }
      await context.close();
    });
});

test("an address that leads nowhere says so, inside of the console where there is one", async ({
  page,
}) => {
  await newHost(page, "Nowhere Co");
  for (const [href, inside] of [
    [`/reservations/${randomUUID()}`, 1],
    ["/no-such-page", 0],
  ] as const) {
    const gone = await page.goto(href);
    expect(gone?.status()).toBe(404);
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("main")).toContainText("This page doesn't exist");
    await expect(page.getByTestId("account-menu")).toHaveCount(inside);
  }
});

test("a repair is given to a technician, who finds only their own and says what it cost", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await newHost(page, "Repairs Co");
  await oneHome(page, host, "Harbour Flat");
  const tech = await hire(page, browser, "maintenance_tech", "Tiago Moura");

  const report = async (what: string, who: string) => {
    await page.goto("/maintenance");
    const form = page.getByTestId("report-form");
    await form.getByLabel("What is wrong?").fill(what);
    await pickOption(page, { locator: form.getByLabel("Who does it") }, { label: who });
    await form.getByTestId("report-repair").click();
    await expect(form.getByRole("status")).toHaveText("Reported.");
  };
  await report("The boiler makes a loud noise.", "Tiago Moura");
  await report("The gate squeaks.", "Nobody yet");
  await expect(page.getByTestId("repair")).toHaveCount(2);

  // told by mail, and only theirs is there
  await host.drain();
  const mail = await page.request.get(
    `/api/v1/test/last-mail?to=${encodeURIComponent(tech.email)}&template=staff_notice`,
  );
  expect(mail.status()).toBe(200);
  expect(await mail.text()).toContain("The boiler makes a loud noise.");
  await tech.page.goto("/");
  await expect(tech.page).toHaveURL(/\/maintenance$/);
  const mine = tech.page.getByTestId("repair");
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText("The boiler makes a loud noise.");
  await expect(mine.getByTestId("when-empty")).toBeVisible();
  await mine.getByTestId("start-repair").click();
  await expect(mine).toHaveAttribute("data-state", "in_progress");
  await mine.getByTestId("repair-cost").fill("85.50");
  await mine.getByTestId("finish-repair").click();
  await expect(tech.page.getByTestId("repairs-said")).toContainText("Done: Harbour Flat");
  await expect(mine).toHaveCount(0);

  await page.goto("/maintenance?view=done");
  const done = page.getByTestId("repair");
  await expect(done).toHaveCount(1);
  await expect(done).toContainText("€85.50");
  await tech.context.close();
});

test("somebody who works for two hosts changes between them", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const first = await newHost(page, "Harbour Rentals");
  const agent = await hire(page, browser, "reservations_agent", "Rita Sol");
  const other = await browser.newContext();
  const theirs = await other.newPage();
  const second = await newHost(theirs, "Mountain Rentals");
  const link = await invite(theirs, agent.email, "cleaner");

  // they are signed in already: one press, and they are in the house they joined, as what they are there
  await agent.page.goto(link);
  await expect(agent.page.getByTestId("invitation")).toContainText("Cleaner");
  await expect(agent.page.getByLabel(/password/i)).toHaveCount(0);
  await agent.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(agent.page).toHaveURL(/\/cleaner$/);
  await agent.page.getByTestId("other-hosts").getByRole("button", { name: first.org }).click();
  await expect(agent.page.getByTestId("org-name")).toHaveText(first.org);
  await expect(agent.page).toHaveURL(/\/$/);
  await agent.page.getByTestId("account-menu").click();
  await agent.page.getByTestId("switch-org").getByRole("button", { name: second.org }).click();
  await expect(agent.page).toHaveURL(/\/cleaner$/);

  // the link has done its work
  await agent.page.goto(link);
  await expect(agent.page.getByRole("heading")).toContainText("no longer valid");
  await other.close();
  await agent.context.close();
});
