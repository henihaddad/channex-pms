import { expect, test } from "@playwright/test";
import {
  bookAlfama,
  hydrated,
  idOfAlfama,
  lisbonDay,
  main,
  openThread,
  samplePlaces,
  signUp,
} from "./sample";

/**
 * Automatic messages (spec 09 §9.5): the usual six are added switched off and read as a guest
 * before anybody gets them; whoever switches one on says whether guests past its moment get it too;
 * what is missing holds a message back and is said, with the way to fill it in; a place can be
 * stopped; a message is tried on the stays there were, a save is taken back without losing what
 * was typed since, and a deleted message is brought back.
 */
test("the usual messages are read as a guest, go out, and say what they wait for", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Sol", `automatic-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const propertyId = await idOfAlfama(page);
  const drain = () => request.post("/api/v1/test/drain", { data: { orgId } });
  const booked = await request.post("/api/v1/test/booking", {
    data: {
      orgId,
      propertyId,
      guest: "Clara Weiss",
      nights: { [lisbonDay(20)]: 12000, [lisbonDay(21)]: 12000 },
    },
  });
  expect(booked.status()).toBe(201);

  // nothing yet: the page offers the six most hosts send, and adds them switched off
  await page.goto("/inbox/automation");
  const usual = main(page).getByTestId("add-usual");
  await hydrated(usual);
  await usual.click();
  const rows = main(page).getByTestId("message-row");
  await expect(rows).toHaveCount(6);
  await expect(main(page).getByTestId("all-off")).toBeVisible();
  const thanks = rows.filter({ hasText: "Thank you for booking" });
  await expect(thanks).toHaveAttribute("data-on", "0");

  // from 22:00 a thank-you waits for the morning; without its quiet hours it goes at any hour,
  // whenever this test is run
  await thanks.getByRole("link").first().click();
  const quiet = main(page).getByTestId("message-quiet");
  await hydrated(quiet);
  await quiet.uncheck({ force: true });
  await main(page).getByTestId("message-save").click();
  await expect(page.getByTestId("toast-action")).toBeVisible();
  await page.goto("/inbox/automation");

  // Clara's whole conversation, before she gets a word of it
  const guest = main(page).getByTestId("as-a-guest");
  await expect(guest.getByTestId("guest-picker").locator("option:checked")).toContainText(
    "Clara Weiss",
  );
  const first = guest.getByTestId("guest-message").first();
  await expect(first).toContainText("Clara");
  await expect(first).toHaveAttribute("data-tone", "off");

  // she booked a minute ago, so she is asked about, and gets it
  await thanks.getByRole("switch").check({ force: true });
  await expect(page.getByTestId("late-guests")).toContainText("Clara Weiss");
  await page.getByTestId("late-too").click();
  await expect(thanks).toHaveAttribute("data-on", "1");
  await expect(main(page).getByTestId("all-off")).toHaveCount(0);
  expect((await drain()).ok()).toBe(true);
  await page.reload();
  await expect(first).toHaveAttribute("data-tone", "sent");
  await expect(main(page).getByTestId("run-row")).toHaveAttribute("data-state", "sent");
  await openThread(page, "Clara Weiss");
  await expect(main(page).getByTestId("messages")).toContainText("Thank you for booking v");

  // a direct guest without an address: the message waits, and says for what
  const bruno = await bookAlfama(page, "Bruno Costa", lisbonDay(30), lisbonDay(32));
  expect((await drain()).ok()).toBe(true);
  await page.goto("/inbox/automation");
  const waiting = main(page).getByTestId("messages-waiting");
  await expect(waiting).toContainText("Bruno Costa");
  await expect(waiting.getByRole("link")).toHaveAttribute("href", `/reservations/${bruno}`);
  await expect(main(page).getByTestId("run-row").first()).toHaveAttribute("data-state", "held");

  // the place sends nothing by itself until somebody lets it again
  const stops = main(page).getByTestId("kill-switches");
  await hydrated(stops.locator("summary"));
  await stops.locator("summary").click();
  const alfama = stops.getByTestId("kill-switch").filter({ hasText: "Alfama Loft" });
  await alfama.getByRole("switch").uncheck({ force: true });
  await expect(alfama).toHaveAttribute("data-on", "1");
  await page.reload();
  await expect(alfama).toHaveAttribute("data-on", "1");

  // one message: written again for one language, tried on the stays there were, deleted, back
  await rows.filter({ hasText: "Thank you and goodbye" }).getByRole("link").first().click();
  const editor = main(page).getByTestId("message-editor");
  const text = editor.getByTestId("message-text");
  await expect(text).toHaveValue(/\[First name\]/);
  await hydrated(text);
  const asItWas = await text.inputValue();
  await text.fill("Hi [First name], come back soon. [Parking lot]");
  await expect(editor.getByTestId("old-languages")).toBeVisible();
  await expect(editor.getByTestId("unknown-words")).toContainText("Parking lot");
  await text.fill("Hi [First name], come back soon.");
  await expect(editor.getByTestId("unknown-words")).toHaveCount(0);
  await editor.getByTestId("trial-run").click();
  await expect(editor.getByTestId("trial-result")).toBeVisible();
  const save = editor.getByTestId("message-save");
  const undo = page.getByTestId("toast-action");
  await save.click();
  await undo.click();
  await expect(page.getByTestId("toast")).toContainText("Back to how it was");
  await expect(text).toHaveValue(asItWas);
  await page.reload();
  await expect(text).toHaveValue(asItWas);
  await hydrated(text);
  // what is typed after a save is still there when the save is taken back
  await text.fill("Hi [First name], come back soon.");
  await save.click();
  await expect(undo).toBeVisible();
  await text.fill("Hi [First name], come back soon. And thank you.");
  await undo.click();
  await expect(page.getByTestId("toast")).toContainText("Back to how it was");
  await expect(text).toHaveValue("Hi [First name], come back soon. And thank you.");
  await save.click();
  await expect(save).toBeDisabled();
  await editor.getByTestId("message-delete").click();
  await main(page).getByTestId("bring-back").click();
  await expect(text).toHaveValue("Hi [First name], come back soon. And thank you.");
  await page.goto("/inbox/automation");
  await expect(rows).toHaveCount(6);
});
