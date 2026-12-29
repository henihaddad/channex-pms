import { expect, test, type APIResponse, type Page } from "@playwright/test";
import {
  bookAlfama,
  idOfAlfama,
  lisbonDay,
  main,
  openThread,
  samplePlaces,
  signUp,
  writes,
} from "./sample";
import { pickOption, readLog } from "./ui";

/**
 * Automatic answers for the host's assistant (spec 09 §9.2c, spec 04 §4.7a): what waits and why, a
 * line in the guide, new rules played on last month before they are saved, an answer held back.
 */
interface Settings {
  answersByItself: boolean;
  onlyBetween: { from: string; to: string } | null;
  leftToPeople: string[];
  standingAnswers: Record<string, string>;
}
interface Month {
  questions: number;
  withoutAPerson: number;
  examples: { guestAsked: string; answer: string }[];
}
interface Overview {
  places: Settings[];
  record: { questions: number; leftToPeople: number; because: { why: string }[] } | null;
  lastMonth: Month | null;
  writtenNowhere: { what: string; guideSection?: string; writeItAt: string; timesAsked: number }[];
  questions: { conversationId: string; became: string; because?: string[]; by?: string }[];
}
interface Change extends Settings {
  saved: boolean;
  before: Settings;
  lastMonth?: Month;
}
interface Tried {
  becomes: string;
  because: string[];
  answer: { text: string } | null;
  writtenNowhere: { what: string; guideSection?: string }[];
}
interface Line {
  saved: boolean;
  now: { text: string };
  then: { text: string };
  published: boolean;
}
interface Read {
  open: { automatic: { becomes: string; at?: string; by?: string } | null };
}

/** A key as the host makes it for an assistant, sent with every call. */
async function keyFor(page: Page, name: string, access: "full" | "messages"): Promise<string> {
  await page.goto("/settings/api");
  await page.getByLabel("Key name").fill(name);
  await pickOption(page, { label: "Access" }, { value: access });
  await page.getByRole("button", { name: "Create key" }).click();
  const secret = page.getByTestId("api-key-secret");
  await expect(secret).toBeVisible();
  return `Bearer ${(await secret.textContent())!.trim()}`;
}
const said = async <T>(res: APIResponse): Promise<T> => {
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as T;
};

test("an assistant says why an answer waited, writes the line, and tries the rules first", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const orgId = await signUp(page, "Olga", `assistant-${Date.now().toString(36)}`);
  test.skip(!(await samplePlaces(request, orgId)), "test hooks disabled");
  const ana = await bookAlfama(page, "Ana Weber", lisbonDay(10), lisbonDay(12));
  const bruno = await bookAlfama(page, "Bruno Costa", lisbonDay(14), lisbonDay(16));
  const propertyId = await idOfAlfama(page);
  const fromAna = { propertyId, localBookingId: ana, guestName: "Ana Weber" };
  const fromBruno = { propertyId, localBookingId: bruno, guestName: "Bruno Costa" };
  const safe = "Is there a safe in the flat?";
  await writes(request, orgId, { ...fromAna, body: "Is there parking nearby?", minutesAgo: 8 });
  await writes(request, orgId, { ...fromBruno, body: safe, minutesAgo: 7 });

  const authorization = await keyFor(page, "Claude", "full");
  const inbox = await keyFor(page, "Inbox helper", "messages");
  const get = <T>(path: string, params: Record<string, string> = {}) =>
    request.get(`/api/v1/${path}`, { headers: { authorization }, params }).then(said<T>);
  const put = <T>(path: string, data: object) =>
    request.put(`/api/v1/${path}`, { headers: { authorization }, data }).then(said<T>);
  const overview = () => get<Overview>("answers", { propertyId });
  const ask = (text: string) => get<Tried>("answers/try", { propertyId, text });

  // nothing answers by itself yet: what it would have been like, and what is written nowhere
  const first = await overview();
  expect(first.places).toMatchObject([{ answersByItself: false, guidePublished: true }]);
  expect(first.record).toBeNull();
  expect(first.lastMonth).toMatchObject({ questions: 2, withoutAPerson: 1 });
  expect(first.writtenNowhere).toMatchObject([
    { what: "safe", guideSection: "amenities", timesAsked: 1, lastAskedAs: safe },
  ]);
  expect(first.writtenNowhere[0]!.writeItAt).toContain(`/properties/${propertyId}/guide`);
  expect(await ask(safe)).toMatchObject({
    ...{ becomes: "left to a person", because: ["It is written nowhere: safe."] },
    writtenNowhere: [{ what: "safe", guideSection: "amenities" }],
  });

  // "There is one, in the wardrobe": shown first, saved after a yes, and the next guest has it
  const line = "There is a safe in the bedroom wardrobe.";
  const write = { section: "amenities", text: line };
  const guide = (data: object) => put<Line>(`properties/${propertyId}/guide`, data);
  const read = { now: { text: "" }, then: { text: line }, published: true };
  expect(await guide(write)).toMatchObject({ ...read, saved: false });
  expect((await ask(safe)).becomes).toBe("left to a person");
  expect(await guide({ ...write, confirm: true })).toMatchObject({ ...read, saved: true });
  expect(await guide(write)).toMatchObject({ now: { text: line }, then: { text: line } });
  const code = "Choose your own code for it.";
  expect((await guide({ ...write, text: code })).then.text).toBe(`${line}\n${code}`);
  const told = await ask(safe);
  expect(told).toMatchObject({ becomes: "answered by itself", because: [], writtenNowhere: [] });
  expect(told.answer!.text).toContain(line);

  // the rules are played on last month, and nothing is saved until the host says yes
  const rules = {
    ...{ propertyId, on: true, leaveToPeople: ["parking"] },
    standingAnswers: { pets: "no" },
  };
  const played = await put<Change>("answers", rules);
  expect(played).toMatchObject({
    ...{ saved: false, answersByItself: true, before: { answersByItself: false } },
    lastMonth: { questions: 2, withoutAPerson: 1, examples: [{ guestAsked: safe }] },
  });
  expect((await overview()).places[0]).toMatchObject({ answersByItself: false });
  const now = await put<Change>("answers", { ...rules, leaveToPeople: [], confirm: true });
  expect(now).toMatchObject({ saved: true, answersByItself: true, leftToPeople: [] });
  expect((await overview()).places[0]).toMatchObject({
    ...{ answersByItself: true, afterMinutes: 5, onlyBetween: null, leftToPeople: [] },
    standingAnswers: { pets: "no" },
  });
  // a key that answers guests may not decide what goes out without anybody
  const refused = await request.put("/api/v1/answers", {
    ...{ headers: { authorization: inbox }, data: rules },
  });
  expect(refused.status()).toBe(403);

  // an answer on its way is seen, and kept back by the helper, whose name the team reads
  await writes(request, orgId, { ...fromAna, body: "Where exactly can we park?" });
  const list = await get<{ conversations: { id: string; automaticAnswerAt: string | null }[] }>(
    "conversations",
    { filter: "all" },
  );
  const { id, automaticAnswerAt } = list.conversations.find((c) => c.automaticAnswerAt !== null)!;
  const automatic = async () => (await get<Read>(`conversations/${id}`)).open.automatic;
  expect(await automatic()).toEqual({ becomes: "goes out by itself", at: automaticAnswerAt });
  const press = (what: string) =>
    request.post(`/api/v1/conversations/${id}/automatic-answer`, {
      ...{ headers: { authorization: inbox }, data: { propertyId, what } },
    });
  expect(await said(await press("stop"))).toEqual({ conversationId: id, done: "stop" });
  expect(await automatic()).toEqual({ becomes: "held back", by: "Inbox helper" });
  await openThread(page, "Ana Weber");
  await expect(main(page).getByTestId("auto-line")).toContainText(
    "Inbox helper held the automatic answer back.",
  );
  const kept = (await overview()).questions[0];
  expect(kept).toMatchObject({ conversationId: id, became: "held back", by: "Inbox helper" });

  // the same by the assistant's own way in, and nothing to let go where somebody has answered
  const tool = await request.post("/api/mcp", {
    headers: {
      ...{ authorization, accept: "application/json, text/event-stream" },
      "mcp-protocol-version": "2025-06-18",
    },
    data: {
      ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
      params: { name: "send_message", arguments: { propertyId, conversationId: id, text: "Yes." } },
    },
  });
  expect(((await tool.json()) as { result: { isError?: boolean } }).result.isError).not.toBe(true);
  expect((await press("resume")).status()).toBe(409);
  await openThread(page, "Ana Weber");
  await expect(main(page).getByTestId("message").last()).toContainText("Claude");

  // what was only asked is not on record; what was done is, in words of its own
  await readLog(page, "automation:manage", "property:publish_content", "message:send");
  const log = (action: string) => page.locator(`[data-testid="activity"][data-action="${action}"]`);
  await expect(log("automation:manage")).toHaveCount(1);
  await expect(log("property:publish_content")).toHaveCount(1);
  await expect(log("message:send").last()).toContainText(
    "Automatic answer held back, let go or marked as wrong",
  );
});
