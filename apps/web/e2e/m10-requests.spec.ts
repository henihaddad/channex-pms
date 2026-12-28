import { expect, test } from "@playwright/test";
import { hydrated, idOfAlfama, lisbonDay, main, samplePlaces, signUp } from "./sample";
import { pickOption, readLog } from "./ui";

/**
 * Airbnb guests who ask before they book (spec 09 §9.12): on top of Today while the time runs,
 * each with what it is worth and whether its nights are free, and every answer Airbnb takes for
 * it, given on the page, in a dialog or by the host's assistant.
 */
test("an Airbnb guest who asks first gets an answer with the facts beside it", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Vera", `req-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks are off");
  const propertyId = await idOfAlfama(page);
  const drain = async () => {
    const r = await request.post("/api/v1/test/drain", { data: { orgId } });
    expect(r.ok()).toBe(true);
  };
  const asks = async (what: {
    kind: "inquiry" | "reservation_request";
    guestName: string;
    from: number;
    to: number;
    payoutText?: string;
  }) => {
    const { from, to, ...rest } = what;
    const r = await request.post("/api/v1/test/request", {
      data: { propertyId, guests: 2, checkIn: lisbonDay(from), checkOut: lisbonDay(to), ...rest },
    });
    expect(r.status()).toBe(201);
    asked = ((await r.json()) as { eventId: string }).eventId;
    await drain();
  };
  let asked = "";
  /** What Airbnb was told about the last request; it is shared with the other tests of the run. */
  const told = async () =>
    (
      (await (await request.get("/api/v1/test/message")).json()) as {
        requestResolutions: Array<{ eventId: string; resolution: Record<string, unknown> }>;
      }
    ).requestResolutions.find((x) => x.eventId === asked)?.resolution;
  const card = (guest: string) =>
    main(page).getByTestId("request-card").filter({ hasText: guest }).first();
  const settled = (guest: string) =>
    main(page).locator('li[data-testid="request-row"]').filter({ hasText: guest });

  await test.step("it stands on top of Today and leads to the request", async () => {
    await asks({
      kind: "reservation_request",
      guestName: "Priya",
      from: 60,
      to: 64,
      payoutText: "€612.00",
    });
    await page.goto("/");
    const need = main(page).getByTestId("need").first();
    await expect(need).toHaveAttribute("data-need", "requests");
    await expect(need).toContainText("Priya wants to book Alfama Loft");
    await expect(need).toContainText("€612.00");
    await need.getByRole("link").click();
    await page.waitForURL(/\/reservations\/requests/);
  });

  await test.step("free nights are accepted with one press", async () => {
    const c = card("Priya");
    await expect(c).toContainText("€153.00 a night");
    await expect(c).toContainText("for the same nights");
    await expect(c.locator('[data-free="true"]')).toHaveText("Free");
    await hydrated(c.getByTestId("request-accept"));
    await c.getByTestId("request-accept").click();
    await expect(c).toHaveAttribute("data-state", "deciding");
    await drain();
    await expect(settled("Priya")).toHaveAttribute("data-state", "accepted");
    await expect(settled("Priya")).toContainText("Vera");
    expect(await told()).toEqual({ kind: "reservation_request", accept: true });
  });

  await test.step("nights somebody has are named, and a guest is turned down with a reason", async () => {
    const nights = Object.fromEntries([70, 71, 72].map((d) => [lisbonDay(d), 12000]));
    const booked = await request.post("/api/v1/test/booking", {
      data: { orgId, propertyId, guest: "Marek Novak", nights },
    });
    expect(booked.status()).toBe(201);
    await asks({ kind: "reservation_request", guestName: "Omar", from: 71, to: 74 });
    await page.goto("/reservations/requests");
    const c = card("Omar");
    await expect(c.locator('[data-free="false"]')).toHaveText("Taken by Marek Novak");
    await hydrated(c.getByTestId("request-accept"));
    await c.getByTestId("request-accept").click();
    const twice = page.getByTestId("request-twice");
    await expect(twice).toContainText("Marek Novak is there on some of them");
    await twice.getByRole("button", { name: "Cancel" }).click();
    await c.getByTestId("request-decline").click();
    const no = page.getByTestId("request-no");
    // the calendar already says why
    await expect(no.getByTestId("request-reason")).toHaveValue("dates_not_available");
    await expect(no).toContainText("Airbnb keeps the nights closed");
    await pickOption(page, { testId: "request-reason" }, { value: "not_a_good_fit" });
    await no.locator('textarea[name="message"]').fill("Sorry, somebody is there already.");
    await no.getByTestId("request-decline-do").click();
    await expect(c).toHaveAttribute("data-state", "deciding");
    await drain();
    await expect(settled("Omar")).toHaveAttribute("data-state", "declined");
    expect(await told()).toEqual({
      kind: "reservation_request",
      accept: false,
      reason: "not_a_good_fit",
      messageToGuest: "Sorry, somebody is there already.",
    });
  });

  await test.step("a question gets an offer", async () => {
    await asks({ kind: "inquiry", guestName: "Lena", from: 80, to: 84, payoutText: "€400.00" });
    await page.goto("/reservations/requests");
    await expect(card("Lena")).toContainText("You get");
    await card("Lena").getByRole("link", { name: "Open the conversation" }).click();
    await page.waitForURL(/thread=/);
    // above the messages, where it cannot scroll away
    const bar = page.getByTestId("request-bar");
    await expect(bar).toContainText("Asks about these nights");
    await hydrated(bar.getByTestId("request-look"));
    await bar.getByTestId("request-look").click();
    const c = bar.getByTestId("request-card");
    await c.getByTestId("request-offer").click();
    const make = page.getByTestId("request-make");
    await expect(make.locator("#offer-total")).toHaveValue("400");
    await make.locator("#offer-total").fill("380");
    await expect(make).toContainText("€95.00 a night");
    await make.getByTestId("request-offer-do").click();
    await expect(bar).toHaveAttribute("data-state", "deciding");
    await drain();
    // the conversation looks again by itself until the answer has arrived
    await expect(bar).toHaveAttribute("data-state", "special_offer");
    await page.goto("/reservations/requests");
    await expect(settled("Lena")).toHaveAttribute("data-state", "special_offer");
    await expect(settled("Lena").getByTestId("request-state")).toHaveText("Offer of €380.00 sent");
    expect(await told()).toEqual({ kind: "inquiry", type: "special_offer", totalPrice: 380 });
  });

  await test.step("the assistant reads the facts, is told what an answer means, and sends it only then", async () => {
    await asks({ kind: "inquiry", guestName: "Tomas", from: 90, to: 92 });
    await page.goto("/settings/api");
    await page.getByLabel("Key name").fill("Claude");
    await pickOption(page, { label: "Access" }, { value: "full" });
    await page.getByRole("button", { name: "Create key" }).click();
    const key = (await page.getByTestId("api-key-secret").textContent())!.trim();
    const headers = { authorization: `Bearer ${key}` };
    interface Listed {
      total: number;
      requests: Array<{
        requestId: string;
        propertyId: string;
        guest: string;
        nightsFree: boolean;
      }>;
    }
    const waiting = (await (await request.get("/api/v1/requests", { headers })).json()) as Listed;
    expect(waiting.requests).toHaveLength(1);
    const r = waiting.requests[0]!;
    expect(r).toMatchObject({ guest: "Tomas", nightsFree: true });
    const answer = (data: Record<string, unknown>) =>
      request.post(`/api/v1/requests/${r.requestId}/answer`, {
        headers,
        data: { propertyId: r.propertyId, ...data },
      });
    expect(await (await answer({ answer: "decline" })).json()).toMatchObject({
      sent: false,
      possible: false,
    });
    const refused = await answer({ answer: "decline", confirm: true });
    expect(refused.status()).toBe(422);
    expect(JSON.stringify(await refused.json())).toContain("write to the guest");
    expect(await (await answer({ answer: "preapprove", hold: true })).json()).toMatchObject({
      sent: false,
      possible: true,
    });
    expect(
      await (await answer({ answer: "preapprove", hold: true, confirm: true })).json(),
    ).toMatchObject({ sent: true, request: { state: "deciding" } });
    // the second of two people is told, not obeyed
    expect((await answer({ answer: "preapprove", confirm: true })).status()).toBe(409);
    await drain();
    expect(await told()).toEqual({
      kind: "inquiry",
      type: "preapproval",
      blockInstantBooking: true,
    });
    await page.goto("/reservations/requests");
    await expect(settled("Tomas")).toHaveAttribute("data-state", "preapproved");
    await expect(settled("Tomas")).toContainText("over the API");
    await expect(main(page)).toContainText("No request is waiting");
  });

  await readLog(page, "booking:modify");
});
