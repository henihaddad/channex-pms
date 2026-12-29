import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { pickOption, readLog, TOOLS } from "./ui";

/**
 * The AI layer (spec 04 §4.7a/b): a host creates API keys on Settings → Connect Claude & API, calls the
 * public API with one, then drives the MCP server as Claude would: initialize, list the tools,
 * read and write. A read-only key is refused on a write, by REST and by MCP; a revoked key is a
 * 401; and the activity log reads "via API key ‘Claude’".
 */
const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function createKey(page: Page, name: string, access: string): Promise<string> {
  await page.goto("/settings/api");
  await page.getByLabel("Key name").fill(name);
  await pickOption(page, { label: "Access" }, { value: access });
  await page.getByRole("button", { name: "Create key" }).click();
  const secret = page.getByTestId("api-key-secret");
  await expect(secret).toBeVisible();
  const value = (await secret.textContent())!.trim();
  expect(value).toMatch(/^otab_[A-Za-z0-9_-]{32,}$/);
  // the connect snippets are filled with the new key
  await expect(page.getByTestId("connect-claude-code")).toContainText(
    `--header "Authorization: Bearer ${value}"`,
  );
  await expect(page.getByTestId("connect-claude-ai")).toContainText(`/api/mcp/${value}`);
  return value;
}

interface RpcReply {
  result: {
    serverInfo?: { name: string };
    tools?: Array<{ name: string }>;
    isError?: boolean;
    content: Array<{ text: string }>;
  };
}
let rpcId = 0;
async function mcp(
  request: APIRequestContext,
  key: string | null,
  method: string,
  params: Record<string, unknown> = {},
  path = "/api/mcp",
) {
  const res = await request.post(path, {
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    data: { jsonrpc: "2.0", id: ++rpcId, method, params },
  });
  return { status: res.status(), body: (await res.json()) as RpcReply };
}
const callTool = async (
  request: APIRequestContext,
  key: string,
  name: string,
  args: Record<string, unknown>,
  path?: string,
) => {
  const r = await mcp(request, key, "tools/call", { name, arguments: args }, path);
  expect(r.status).toBe(200);
  const result = r.body.result;
  return { isError: result.isError === true, text: result.content[0]!.text };
};

test("API keys, the public API and the MCP server, permission-checked and audited", async ({
  page,
  request,
}) => {
  const stamp = Date.now().toString(36);
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Ana");
  await page.getByLabel("Email").fill(`ana-ai-${stamp}@example.com`);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByLabel("Organization name").fill("Claude Stays");
  await page.getByLabel("Web address").fill(`claude-${stamp}`);
  await page.getByLabel("Country", { exact: true }).selectOption("PT");
  await page.getByLabel("Currency", { exact: true }).selectOption("EUR");
  await page.getByRole("button", { name: "Start free" }).click();
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();

  // Settings → Connect Claude & API is in the settings nav, and warns that the URL form is a secret
  await page.goto("/settings/organization");
  await page.getByRole("link", { name: "Connect Claude & API" }).click();
  await expect(page).toHaveURL(/\/settings\/api$/);
  await expect(page.getByText(/contains your key/)).toBeVisible();

  const full = await createKey(page, "Claude", "full");
  const reader = await createKey(page, "Reader", "read_only");
  const keys = page.getByTestId("api-keys");
  await expect(keys).toContainText("Claude");
  await expect(keys).toContainText("Read only");
  await expect(keys).toContainText(full.slice(0, 12));
  await expect(keys).not.toContainText(full);

  // ---- REST with the full key: no cookie, no org header -------------------------------
  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const created = await request.post("/api/v1/properties", {
    headers: auth(full),
    data: {
      title: "Alfama Loft",
      kind: "single_unit",
      currency: "EUR",
      timezone: "Europe/Lisbon",
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const propertyId = ((await created.json()) as { id: string }).id;
  const orgId = (await page.context().cookies()).find((c) => c.name === "pms_org")!.value;
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });
  await drain(); // provisions the property on the fake channel manager
  const inventory = (await (
    await request.get("/api/v1/properties/inventory", { headers: auth(full) })
  ).json()) as Array<{
    id: string;
    roomTypes: Array<{ id: string; ratePlans: Array<{ id: string }> }>;
  }>;
  const roomTypeId = inventory.find((p) => p.id === propertyId)!.roomTypes[0]!.id;
  const ratePlanId = inventory.find((p) => p.id === propertyId)!.roomTypes[0]!.ratePlans[0]!.id;
  const today = await request.get("/api/v1/today", { headers: auth(full) });
  expect(today.status()).toBe(200);
  expect(await today.json()).toHaveProperty("needsYou");
  const convos = await request.get("/api/v1/conversations?filter=all", { headers: auth(full) });
  expect(convos.status()).toBe(200);

  // ---- MCP: initialize, list, write, read ---------------------------------------------
  const init = await mcp(request, full, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "e2e", version: "1" },
  });
  expect(init.status).toBe(200);
  expect(init.body.result.serverInfo?.name).toBe("otabridge");
  const listed = await mcp(request, full, "tools/list");
  const names = (listed.body.result.tools ?? []).map((t) => t.name);
  for (const n of ["get_today", "set_prices", "get_calendar", "send_message", "cancel_reservation"])
    expect(names).toContain(n);
  expect(names).toHaveLength(TOOLS);

  const firstNight = isoIn(40);
  const lastNight = isoIn(42);
  const set = await callTool(request, full, "set_prices", {
    propertyId,
    firstNight,
    lastNight,
    priceMinor: 15500,
  });
  expect(set.isError, set.text).toBe(false);
  expect(JSON.parse(set.text)).toMatchObject({
    applied: true,
    cells: 3,
    ratePlanIds: [ratePlanId],
  });
  const cal = await callTool(request, full, "get_calendar", { propertyId, firstNight, lastNight });
  expect(cal.isError, cal.text).toBe(false);
  const nights = (
    JSON.parse(cal.text) as {
      properties: Array<{
        roomTypes: Array<{
          ratePlans: Array<{ nights: Array<{ date: string; priceMinor: number }> }>;
        }>;
      }>;
    }
  ).properties[0]!.roomTypes[0]!.ratePlans[0]!.nights;
  expect(nights.map((n) => n.date)).toEqual([firstNight, isoIn(41), lastNight]);
  for (const n of nights) expect(n.priceMinor).toBe(15500);
  const closed = await callTool(request, full, "set_availability", {
    propertyId,
    firstNight: lastNight,
    lastNight,
    open: false,
  });
  expect(closed.isError, closed.text).toBe(false);

  // what is worth doing: the night closed a moment ago, opened with one call and closed again
  const worth = await callTool(request, full, "list_opportunities", { propertyId, kind: "closed" });
  expect(worth.isError, worth.text).toBe(false);
  const { opportunities, about } = JSON.parse(worth.text) as {
    opportunities: Array<{ opportunityId: string; nights: string[]; doneWith: string }>;
    about: Record<string, string>;
  };
  expect(about.closed).toContain("by hand");
  expect(opportunities.map((o) => [o.nights, o.doneWith])).toEqual([
    [[lastNight], "take_opportunity"],
  ]);
  const seen = { propertyId, opportunityId: opportunities[0]!.opportunityId };
  const mayNot = await callTool(request, reader, "take_opportunity", seen);
  expect(mayNot.isError).toBe(true);
  const taken = await callTool(request, full, "take_opportunity", seen);
  expect(taken.isError, taken.text).toBe(false);
  // the same thing again: it is gone, and the answer says what to do next
  const gone = await callTool(request, full, "take_opportunity", seen);
  expect(gone.isError).toBe(true);
  expect(gone.text).toContain("list_opportunities");
  const { undoId } = JSON.parse(taken.text) as { undoId: string };
  const reclosed = await callTool(request, full, "undo_change", { propertyId, undoId });
  expect(reclosed.isError, reclosed.text).toBe(false);
  const comesBack = await callTool(request, full, "list_opportunities", { kind: "closed" });
  expect(comesBack.text).toContain(lastNight);

  // what a direct stay pays on top: set once, quoted with it, refused by name when it makes no sense
  const charged = await callTool(request, full, "set_fees", {
    propertyId,
    fees: [
      { kind: "cleaning", amountMinor: 6000, minNights: 3 },
      { kind: "cleaning", amountMinor: 3500, maxNights: 2 },
    ],
    discounts: { weeklyPercent: 7.5 },
    taxes: { cityTaxPerAdultNightMinor: 200 },
  });
  expect(charged.isError, charged.text).toBe(false);
  expect(JSON.parse(charged.text)).toMatchObject({
    fees: [{ id: "cleaning", per: "stay" }, { id: "cleaning_2" }],
    discounts: { weeklyPercent: 7.5, monthlyPercent: null },
    airbnb: null,
    before: { fees: [] },
  });
  const short = await callTool(request, full, "quote_stay", {
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: isoIn(2),
    departureDate: isoIn(4),
    adults: 2,
  });
  expect(short.isError, short.text).toBe(false);
  expect(short.text).toContain("3500");
  expect(short.text).not.toContain("6000");
  const nonsense = await callTool(request, full, "set_fees", {
    propertyId,
    fees: [{ kind: "cleaning", amountMinor: 6000, minNights: 5, maxNights: 2 }],
  });
  expect(nonsense.isError).toBe(true);
  expect(nonsense.text).toContain("Fee 1: minNights is larger than maxNights");
  const theirs = await callTool(request, reader, "get_fees", { propertyId });
  expect((JSON.parse(theirs.text) as { places: unknown[] }).places).toHaveLength(1);
  const undone = await callTool(request, full, "set_fees", {
    propertyId,
    fees: [],
    taxes: { cityTaxPerAdultNightMinor: null },
  });
  expect(undone.isError, undone.text).toBe(false);

  // ---- a direct booking, the guest writes, Claude answers -----------------------------
  const booked = await callTool(request, full, "create_reservation", {
    propertyId,
    roomTypeId,
    ratePlanId,
    arrivalDate: isoIn(2),
    departureDate: isoIn(4),
    adults: 2,
    guestName: "Rui Costa",
    email: `rui-${stamp}@example.com`,
  });
  expect(booked.isError, booked.text).toBe(false);
  const { reservationId } = JSON.parse(booked.text) as { reservationId: string };
  const found = await callTool(request, full, "list_reservations", { q: "Rui Costa" });
  expect(JSON.parse(found.text).reservations[0]).toMatchObject({
    id: reservationId,
    guest: "Rui Costa",
    nights: 2,
  });

  // nothing of it is due yet; asked all the same, they get one letter about all that is open
  const { balanceMinor: owed } = JSON.parse(found.text).reservations[0] as { balanceMinor: number };
  const dueNow = async () =>
    JSON.parse((await callTool(request, reader, "list_money_due", { propertyId })).text) as {
      guestsOwe: Array<Record<string, unknown>>;
      inAll: { guestsOwe: { guests: number; amounts: unknown[] } };
    };
  expect(await dueNow()).toMatchObject({ guestsOwe: [], inAll: { guestsOwe: { guests: 0 } } });
  const whom = { propertyId, reservationId };
  expect((await callTool(request, reader, "ask_guest_to_pay", whom)).isError).toBe(true);
  const askedFor = await callTool(request, full, "ask_guest_to_pay", whom);
  expect(askedFor.isError, askedFor.text).toBe(false);
  const { payLink, ...asked } = JSON.parse(askedFor.text) as { payLink: string };
  expect(asked).toEqual({ reservationId, currency: "EUR", amountMinor: owed, timesAsked: 1 });
  const letter = await request.get(
    `/api/v1/test/last-mail?template=payment_due&to=rui-${stamp}@example.com`,
  );
  expect(await letter.text()).toContain(payLink);
  // the link carries the address this installation says it has, which is not always the one tested
  expect((await page.context().request.get(new URL(payLink).pathname)).status()).toBe(200);
  const twice = await callTool(request, full, "ask_guest_to_pay", whom);
  expect([twice.isError, twice.text.includes("already asked")]).toEqual([true, true]);
  // whoever booked for them did not say that they may be reminded by itself
  expect(await dueNow()).toMatchObject({
    guestsOwe: [
      {
        ...{ reservationId, guest: "Rui Costa", amountMinor: owed, timesAsked: 1 },
        ...{ whoseTurn: "host", why: "not_asked", canAsk: true },
      },
    ],
    reasons: { not_asked: expect.stringContaining("by itself") as unknown },
    inAll: { guestsOwe: { guests: 1, amounts: [{ currency: "EUR", amountMinor: owed }] } },
  });
  const paying = await callTool(request, reader, "get_reservation", { reservationId });
  expect(JSON.parse(paying.text)).toMatchObject({
    payments: { receivedMinor: 0, toCome: [{ amountMinor: owed, timesAsked: 1 }], deposit: null },
  });

  // a night free around every stay: said first, saved on a yes, seen in the calendar, taken back
  const wish = { propertyId, gapNights: 1 };
  const would = await callTool(request, full, "set_booking_rules", wish);
  expect(would.isError, would.text).toBe(false);
  const said = JSON.parse(would.text) as { before: Record<string, unknown> };
  expect(said).toMatchObject({
    saved: false,
    rules: { gapNights: 1, noticeDays: 0 },
    before: { gapNights: 0 },
    effect: { nightsClosed: { tooLate: 0, betweenStays: 2 }, nightsOpened: 0 },
  });
  const around = { propertyId, firstNight: isoIn(1), lastNight: isoIn(4) };
  const roomsOf = async () =>
    (
      JSON.parse((await callTool(request, full, "get_calendar", around)).text) as {
        properties: Array<{ roomTypes: Array<Record<string, unknown>> }>;
      }
    ).properties[0]!.roomTypes[0]!;
  expect(await roomsOf()).not.toHaveProperty("heldBack");
  const kept = await callTool(request, full, "set_booking_rules", { ...wish, confirm: true });
  expect(JSON.parse(kept.text)).toMatchObject({ saved: true });
  expect(await roomsOf()).toMatchObject({
    available: { [isoIn(1)]: 0, [isoIn(2)]: 0, [isoIn(3)]: 0, [isoIn(4)]: 0 },
    heldBack: {
      [isoIn(1)]: { rooms: 1, why: "between_stays" },
      [isoIn(4)]: { rooms: 1, why: "between_stays" },
    },
  });
  const backAgain = { propertyId, ...said.before, confirm: true };
  expect((await callTool(request, full, "set_booking_rules", backAgain)).isError).toBe(false);
  expect(await roomsOf()).toMatchObject({ available: { [isoIn(1)]: 1, [isoIn(4)]: 1 } });
  const single = await callTool(request, full, "set_booking_rules", { propertyId, keepRooms: 1 });
  expect(single.isError).toBe(true);
  expect(single.text).toContain("has one room");
  const looked = await callTool(request, reader, "get_booking_rules", { propertyId });
  expect(JSON.parse(looked.text)).toMatchObject({ places: [{ rules: { gapNights: 0 } }] });
  await drain();
  const emitted = await request.post("/api/v1/test/message", {
    data: {
      propertyId,
      localBookingId: reservationId,
      body: "Is there parking?",
      guestName: "Rui Costa",
      provider: "direct",
    },
  });
  expect(emitted.status()).toBe(201);
  await drain();
  const waiting = await callTool(request, full, "list_conversations", { filter: "needs_reply" });
  const convo = (
    JSON.parse(waiting.text) as {
      conversations: Array<{ id: string; guest: string; propertyId: string; asks: string[] }>;
    }
  ).conversations.find((c) => c.guest === "Rui Costa")!;
  expect(convo.propertyId).toBe(propertyId);
  expect(convo.asks).toEqual(["parking"]);
  const thread = await callTool(request, full, "read_conversation", { conversationId: convo.id });
  expect(thread.text).toContain("Is there parking?");
  // no guide yet: the model is told so, and nobody invents a car park
  const { open } = JSON.parse(thread.text) as {
    open: { asks: Array<{ kind: string; fact: string; hostDecides: boolean }> };
  };
  expect(open.asks).toMatchObject([{ kind: "parking", fact: "not_in_guide" }]);
  const sent = await callTool(request, full, "send_message", {
    conversationId: convo.id,
    propertyId,
    text: "Yes: free parking in front of the building.",
  });
  expect(sent.isError, sent.text).toBe(false);
  const note = await callTool(request, full, "add_note", {
    conversationId: convo.id,
    propertyId,
    text: "Asked about parking (via Claude).",
  });
  expect(note.isError, note.text).toBe(false);

  // a reply that waits, taken back before it leaves; an hour agreed; a repair opened
  const waits = await callTool(request, full, "send_message", {
    conversationId: convo.id,
    propertyId,
    text: "This one never leaves.",
    sendAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const waiting1 = JSON.parse(waits.text) as { messageId: string; delivery: string };
  expect(waiting1.delivery).toBe("scheduled");
  const past = await callTool(request, full, "send_message", {
    conversationId: convo.id,
    propertyId,
    text: "Too late.",
    sendAt: new Date(Date.now() - 86_400_000).toISOString(),
  });
  expect(past.isError).toBe(true);
  expect(past.text).toContain("in the past");
  const stopped = await callTool(request, full, "cancel_message", {
    messageId: waiting1.messageId,
    conversationId: convo.id,
    propertyId,
  });
  expect(JSON.parse(stopped.text)).toMatchObject({
    cancelled: true,
    text: "This one never leaves.",
  });
  const again = await callTool(request, full, "cancel_message", {
    messageId: waiting1.messageId,
    conversationId: convo.id,
    propertyId,
  });
  expect(again.isError).toBe(true);
  const hours = await callTool(request, full, "agree_hours", {
    reservationId,
    propertyId,
    checkIn: "12:30",
  });
  expect(JSON.parse(hours.text)).toMatchObject({ checkIn: "12:30", before: { checkIn: null } });
  const repair = await callTool(request, full, "report_problem", {
    conversationId: convo.id,
    propertyId,
    category: "lock",
    severity: "high",
    description: "The front door does not close.",
  });
  expect(JSON.parse(repair.text)).toMatchObject({ severity: "high", state: "open" });
  const reread = await callTool(request, full, "read_conversation", { conversationId: convo.id });
  expect(JSON.parse(reread.text)).toMatchObject({ open: { hours: { checkIn: "12:30" } } });
  await drain();
  // a guest who booked directly is answered by email; the note stays between colleagues
  const answered = await request.get(
    `/api/v1/test/last-mail?template=guest_message&to=rui-${stamp}@example.com`,
  );
  expect(await answered.text()).toContain("Yes: free parking in front of the building.");
  const cancelled = await callTool(request, full, "cancel_reservation", {
    reservationId,
    propertyId,
  });
  expect(cancelled.isError, cancelled.text).toBe(false);
  const detail = await request.get(`/api/v1/reservations/${reservationId}`, {
    headers: auth(full),
  });
  expect(((await detail.json()) as { status: string }).status).toBe("cancelled");

  // ---- a read-only key reads, and is refused on every write ----------------------------
  const roCal = await callTool(request, reader, "get_calendar", {
    propertyId,
    firstNight,
    lastNight,
  });
  expect(roCal.isError, roCal.text).toBe(false);
  const refused = await callTool(request, reader, "set_prices", {
    propertyId,
    firstNight,
    lastNight,
    priceMinor: 1,
  });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("ari:update_rate");
  expect(refused.text).toContain("Read only");
  const rest403 = await request.put("/api/v1/ari/prices", {
    headers: auth(reader),
    data: { propertyId, firstNight, lastNight, priceMinor: 1 },
  });
  expect(rest403.status()).toBe(403);
  expect(((await rest403.json()) as { missing: string }).missing).toBe("ari:update_rate");
  // the price did not move
  const after = await request.get(
    `/api/v1/ari/calendar?propertyId=${propertyId}&firstNight=${firstNight}&lastNight=${firstNight}`,
    { headers: auth(reader) },
  );
  expect(JSON.stringify(await after.json())).toContain('"priceMinor":15500');

  // ---- the key in the path, for clients that cannot send a header --------------------
  const viaPath = await callTool(request, reader, "get_today", {}, `/api/mcp/${reader}`);
  expect(viaPath.isError, viaPath.text).toBe(false);

  // ---- unknown keys are 401 problems ---------------------------------------------------
  const bogus = `otab_${"x".repeat(40)}`;
  const r401 = await request.get("/api/v1/today", { headers: auth(bogus) });
  expect(r401.status()).toBe(401);
  expect(((await r401.json()) as { code: string }).code).toBe("invalid_api_key");
  expect((await mcp(request, bogus, "tools/list")).status).toBe(401);
  expect((await mcp(request, null, "tools/list")).status).toBe(401);

  // ---- revoke: the next request is a 401 -----------------------------------------------
  await page.goto("/settings/api");
  const readerRow = page.getByTestId("api-keys").locator("tr", { hasText: "Reader" });
  await readerRow.getByRole("button", { name: /^Revoke key/ }).click();
  await readerRow.getByTestId("revoke-key-confirm").click();
  await expect(
    page.getByTestId("api-keys").locator("tr", { hasText: "Reader" }).getByText("Revoked"),
  ).toBeVisible();
  expect((await request.get("/api/v1/today", { headers: auth(reader) })).status()).toBe(401);
  expect((await mcp(request, reader, "tools/list")).status).toBe(401);

  // ---- the activity log names the key, and the chain still verifies --------------------
  await readLog(page, "ari:update_rate");
  await expect(page.getByText("via API key ‘Claude’").first()).toBeVisible();
});
