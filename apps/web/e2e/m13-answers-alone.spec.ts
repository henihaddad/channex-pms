import { expect, test, type Page } from "@playwright/test";
import {
  answersAlone,
  bookAlfama,
  idOfAlfama,
  lisbonDay,
  main,
  openThread,
  samplePlaces,
  signUp,
  writes,
} from "./sample";

/**
 * Answers that go out by themselves (spec 09 §9.2b): seen before they leave, held back with one
 * press, left to a person with the reason, and never again in a conversation where one was wrong.
 */
const line = (page: Page) => main(page).getByTestId("auto-line");
const toast = (page: Page) => page.getByTestId("toast");
const answers = (page: Page) =>
  main(page)
    .locator('[data-testid="message"]')
    .filter({ hasText: "Automatic answer from your guide" });

test("an automatic answer is seen before it goes, held back, and trusted no more where it was wrong", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now().toString(36);
  const orgId = await signUp(page, "Vera", `ahead-${stamp}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const ana = await bookAlfama(page, "Ana Weber", lisbonDay(10), lisbonDay(12));
  const bruno = await bookAlfama(page, "Bruno Costa", lisbonDay(14), lisbonDay(16));
  const propertyId = await idOfAlfama(page);
  await answersAlone(page, "Alfama Loft");
  const parking = "Is there parking near the flat?";
  const fromAna = { propertyId, localBookingId: ana, guestName: "Ana Weber" };
  const fromBruno = { propertyId, localBookingId: bruno, guestName: "Bruno Costa" };

  // somebody who has waited long enough: it has left, and says what it was made of
  await writes(request, orgId, { ...fromBruno, body: parking, minutesAgo: 8, answering: true });
  await openThread(page, "Bruno Costa");
  await expect(answers(page)).toHaveCount(1);
  await expect(line(page)).toHaveCount(0);

  // "That was wrong": from then on people answer here, until somebody allows it again
  const mark = main(page).getByTestId("wrong-answer");
  await mark.getByRole("button", { name: "That was wrong" }).click();
  await expect(toast(page)).toContainText("From now on, people answer in this conversation.");
  await expect(mark).toHaveAttribute("data-wrong", "true");
  await writes(request, orgId, { ...fromBruno, body: "What is the Wi-Fi password?" });
  await openThread(page, "Bruno Costa");
  await expect(line(page)).toHaveAttribute("data-state", "left");
  await expect(line(page)).toContainText("Left to you. People answer in this conversation.");
  await main(page).getByTestId("auto-by_itself").click();
  await expect(line(page)).toHaveCount(0);

  // what nobody has written down is named
  await writes(request, orgId, { ...fromBruno, body: "Is there a high chair?" });
  await openThread(page, "Bruno Costa");
  await expect(line(page)).toContainText("Left to you. It is written nowhere: high chair.");
  await expect(answers(page)).toHaveCount(1);

  // five minutes are left: the list names the hour, and what stands in the box is what goes out
  await writes(request, orgId, { ...fromAna, body: parking });
  await page.goto("/inbox");
  const row = page.getByTestId("thread-row").filter({ hasText: "Ana" });
  await expect(row.getByTestId("thread-marks")).toContainText(/Automatic answer: \d{2}:\d{2}/);
  await openThread(page, "Ana Weber");
  await expect(line(page)).toHaveAttribute("data-state", "goes");
  await expect(line(page)).toContainText(/Goes out by itself at \d{2}:\d{2}, as it stands here\./);

  // somebody types, and it waits for them
  const reply = main(page).getByTestId("guest-body");
  const written = await reply.inputValue();
  await reply.fill(`${written} One moment.`);
  await expect(line(page)).toContainText("waits while somebody is writing");
  await reply.fill("");

  // held back, let go, held back again: nothing leaves, whatever its hour was
  await main(page).getByTestId("auto-stop").click();
  await expect(line(page)).toHaveAttribute("data-state", "stopped");
  await expect(line(page)).toContainText("Vera held the automatic answer back.");
  await main(page).getByTestId("auto-resume").click();
  await expect(line(page)).toHaveAttribute("data-state", "goes");
  await main(page).getByTestId("auto-stop").click();
  await expect(line(page)).toHaveAttribute("data-state", "stopped");
  await writes(request, orgId, { ...fromAna, body: "And how much is it?" });
  await openThread(page, "Ana Weber");
  await expect(line(page)).toHaveAttribute("data-state", "stopped");
  await expect(answers(page)).toHaveCount(0);
});
