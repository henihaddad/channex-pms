import { Id, localToInstant, type LocalDate } from "@pms/core";
import { DrizzleGuestRepository, schema, sql, type Tx } from "@pms/db";
import type { WebContainer } from "../container";
import type { SeededStay } from "./history";
import { UNWELCOME, type ShowcaseGuest } from "./people";

/** So many pairs of guests nobody has looked at yet: one came through Airbnb, which lends its guests address and number. */
const UNDECIDED = 4;
/** So many of five who book with the host want to hear of news. */
const WANT_NEWS = 3;

/** What the host wrote down about people who come again, pinned to them. */
const REGULARS = [
  "Asks for the quiet room at the back every time. A kettle in the room makes them happy.",
  "Allergic to feathers: synthetic pillows and duvets, please.",
  "Comes with a small dog and leaves the place spotless.",
];
const NOT_AGAIN =
  "Party with about twenty people on the second night. The neighbours called the police, and two chairs were broken.";

/**
 * What the host knows of their guests (spec 08 §8.12): who has been here before under another
 * address, who wants to hear of news, what to remember of three of them, and one nobody wants back.
 */
export async function seedKnown(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  stays: readonly SeededStay[],
  { orgId, userId, today }: { orgId: string; userId: string; today: LocalDate },
): Promise<void> {
  const theirs = new Map<ShowcaseGuest, SeededStay[]>();
  // every booking has a guest row of its own, the first of a person stands for them
  for (const s of [...stays].sort((a, b) => b.booked - a.booked))
    theirs.set(s.guest, [...(theirs.get(s.guest) ?? []), s]);
  const again = [...theirs.values()].filter((own) => own.length > 1);
  const open = new Set(
    again
      .filter((own) => own.length === 2 && own.some((s) => s.soldBy === "AirBNB"))
      .sort((a, b) => a.at(-1)!.booked - b.at(-1)!.booked)
      .slice(0, UNDECIDED),
  );
  const same = again
    .filter((own) => !open.has(own))
    .flatMap(([first, ...more]) => more.map((s) => ({ id: s.guestId, person: first!.guestId })));
  await tx.execute(
    sql`update guest g set same_as = x.person from jsonb_to_recordset(${JSON.stringify(same)}::jsonb) as x(id uuid, person uuid) where g.id = x.id`,
  );

  const news = stays
    .filter((s) => s.soldBy === "direct")
    .flatMap((s, i) => (i % 5 < WANT_NEWS ? [{ id: s.guestId }] : []));
  await tx.execute(
    sql`update guest g set news_at = g.created_at from jsonb_to_recordset(${JSON.stringify(news)}::jsonb) as x(id uuid) where g.id = x.id`,
  );

  const at = (day: number, time: string) =>
    new Date(localToInstant(today.plusDays(day).toString(), time, "Europe/Lisbon")).toISOString();
  const regulars = again
    .filter((own) => !open.has(own))
    .map((own) => own.filter((s) => s.cancelled === null))
    .filter((own) => own.some((s) => s.from >= 0) && own.some((s) => s.from + s.nights < 0))
    .sort((a, b) => b.length - a.length)
    .slice(0, REGULARS.length);
  if (regulars.length > 0)
    await tx.insert(schema.note).values(
      regulars.map((own, i) => {
        const last = own.findLast((s) => s.from + s.nights < 0)!;
        const [first] = theirs.get(last.guest)!;
        return {
          ...{ id: Id.next(), orgId, subjectType: "guest", subjectId: first!.guestId },
          ...{ body: REGULARS[i]!, authorId: userId, pinned: true },
          createdAt: at(last.from + last.nights, "12:15"),
        };
      }),
    );

  const [was] = theirs.get(UNWELCOME) ?? [];
  if (was)
    await new DrizzleGuestRepository(tx, orgId, c.crypto).bar(was.guestId, {
      ...{ why: NOT_AGAIN, by: userId, at: at(was.from + was.nights + 1, "09:30") },
    });
}
