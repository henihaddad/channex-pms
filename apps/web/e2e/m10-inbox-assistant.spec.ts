import { expect, test, type Page } from "@playwright/test";
import {
  bookAlfama,
  hydrated,
  idOfAlfama,
  lisbonDay,
  main,
  openThread,
  samplePlaces,
  signUp,
  writes,
} from "./sample";

/**
 * Help with the words (spec 09 §9.3a): an organization connects a model with its own key and agrees
 * to what leaves; in the reply box it translates, polishes and writes, always with a way back; a
 * guest's message is translated under the original; a browser that can translate needs no model.
 */
const box = (page: Page) => main(page).getByTestId("guest-body");
async function ask(page: Page, how: string): Promise<void> {
  await main(page).getByTestId("ai-open").click();
  await page.getByTestId(`ai-${how}`).click();
}

test("a team connects its own model, and it helps without ever sending", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Marta", `words-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const bookingId = await bookAlfama(page, "Claire Dubois", lisbonDay(5), lisbonDay(8));
  const from = {
    propertyId: await idOfAlfama(page),
    localBookingId: bookingId,
    guestName: "Claire Dubois",
  };
  await writes(request, orgId, {
    ...from,
    body: "Bonjour ! Avez-vous un bon restaurant à nous conseiller ?",
  });

  // nothing is connected: the menu says what would help, one click away
  await openThread(page, "Claire Dubois");
  await main(page).getByTestId("ai-open").click();
  await expect(page.getByTestId("ai-draft")).toHaveCount(0);
  await page.getByTestId("ai-connect").click();
  await page.waitForURL(/settings\/assistant/);

  // a key that does not work is said at once; one that does shows its models
  const settings = main(page);
  await hydrated(settings.getByTestId("assistant-key"));
  await settings.getByTestId("assistant-key").fill("demo-wrong");
  await settings.getByTestId("assistant-check").click();
  await expect(settings.getByTestId("assistant-error")).toContainText("refused");
  await settings.getByTestId("assistant-key").fill(`demo-${stamp}`);
  await settings.getByTestId("assistant-check").click();
  await expect(settings.getByTestId("assistant-model")).toBeVisible();
  // nothing is saved before somebody has agreed to what leaves
  await settings.getByTestId("assistant-connect").click();
  await expect(settings.getByTestId("assistant-error")).toContainText("Tick the box");
  await settings.getByTestId("assistant-accept").check({ force: true });
  await settings.getByTestId("assistant-connect").click();
  await expect(settings.getByTestId("assistant-connected")).toContainText("Demo large");
  await expect(settings.getByTestId("assistant-connected")).toContainText("Marta");
  await settings.getByTestId("assistant-try").click();
  await expect(settings.getByTestId("assistant-sample")).toContainText("11:00");

  // somebody's own words into French, with the way back, and both kept with the message
  await openThread(page, "Claire Dubois");
  await box(page).fill("Try the Taverna on the corner, open until 23:00.");
  await ask(page, "translate");
  await expect(box(page)).toHaveValue("[French] Try the Taverna on the corner, open until 23:00.");
  await expect(main(page).getByTestId("ai-original")).toContainText("Try the Taverna");
  await main(page).getByTestId("ai-back").click();
  await expect(box(page)).toHaveValue("Try the Taverna on the corner, open until 23:00.");
  await ask(page, "translate");
  await expect(box(page)).toHaveValue(/^\[French\]/);
  await main(page).getByTestId("send-guest").click();
  await expect(box(page)).toHaveValue("");
  const written = main(page).getByTestId("what-was-written");
  await written.locator("summary").click();
  await expect(written).toContainText("Try the Taverna on the corner");

  // a guest's message in the reader's language, kept for the next colleague
  await main(page).getByTestId("translate-message").first().click();
  await expect(main(page).getByTestId("translation").first()).toContainText("[English] Bonjour");
  await page.reload();
  await expect(main(page).getByTestId("translation").first()).toContainText("[English] Bonjour");

  // it writes from notes, and says what nobody has settled when there are none
  await hydrated(main(page).getByTestId("ai-open"));
  await box(page).fill("late checkout ok, 13:00");
  await ask(page, "draft");
  await expect(box(page)).toHaveValue(/^Hello,[\s\S]*13:00/);
  await main(page).getByTestId("ai-back").click();
  await expect(box(page)).toHaveValue("late checkout ok, 13:00");
  await box(page).fill("");
  await ask(page, "draft");
  await expect(main(page).getByTestId("ai-open-points")).toBeVisible();

  // gone again: the key is deleted, the reply box is as it was before
  await page.goto("/settings/assistant");
  await hydrated(settings.getByTestId("assistant-try"));
  await settings.getByRole("button", { name: "Disconnect" }).click();
  await page.getByTestId("assistant-disconnect").click();
  await expect(settings.getByTestId("assistant-key")).toBeVisible();
  await openThread(page, "Claire Dubois");
  await main(page).getByTestId("ai-open").click();
  await expect(page.getByTestId("ai-connect")).toBeVisible();

  // only what somebody pressed "send" for has left
  const sent = (await (await request.get("/api/v1/test/message")).json()) as {
    sent: Array<{ body: string }>;
  };
  expect(sent.sent.filter((m) => m.body.includes("13:00"))).toHaveLength(0);
});

test("a browser that can translate needs no key at all", async ({ page, request }) => {
  test.setTimeout(300_000);
  // Chrome and Edge on a computer have this built in; the test browser answers in its place
  await page.addInitScript(() => {
    Object.assign(window, {
      Translator: {
        availability: () => Promise.resolve("available"),
        create: (p: { targetLanguage: string }) =>
          Promise.resolve({
            translate: (s: string) => Promise.resolve(`<${p.targetLanguage}> ${s}`),
          }),
      },
    });
  });
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Tomás", `device-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const bookingId = await bookAlfama(page, "Luca Bianchi", lisbonDay(6), lisbonDay(9));
  const from = {
    propertyId: await idOfAlfama(page),
    localBookingId: bookingId,
    guestName: "Luca Bianchi",
  };
  await writes(request, orgId, { ...from, body: "Buongiorno, c’è un supermercato vicino a casa?" });

  await openThread(page, "Luca Bianchi");
  await main(page).getByTestId("translate-message").click();
  await expect(main(page).getByTestId("translation")).toContainText("<en> Buongiorno");
  await main(page).getByTestId("translate-always").check({ force: true });

  await box(page).fill("Yes, two streets away.");
  await ask(page, "translate");
  await expect(box(page)).toHaveValue("<it> Yes, two streets away.");
  await expect(main(page).getByTestId("ai-note")).toContainText("Nothing was sent anywhere");
  await main(page).getByTestId("send-guest").click();
  await expect(box(page)).toHaveValue("");

  // from now on this computer translates what comes in by itself
  await writes(request, orgId, { ...from, body: "Grazie mille! E la chiave dove la troviamo?" });
  await openThread(page, "Luca Bianchi");
  await expect(main(page).getByTestId("translation")).toHaveCount(2);
  await expect(main(page).getByTestId("translation").last()).toContainText("<en> Grazie");
});
