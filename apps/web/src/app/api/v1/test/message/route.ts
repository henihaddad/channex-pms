import { asSystem, rawRows, sql, withoutTenant } from "@pms/db";
import { container } from "@/server/container";
import { notFound } from "@/server/errors";
import { publicRoute } from "@/server/public";
import { testHooksEnabled } from "@/server/test-hooks";

/** The smallest picture there is. */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * PMS_TEST_HOOKS=1 only: a guest writes on the FakeProvider. POST emits the
 * message (and its webhook); GET reports what the provider has received from
 * us, the MSG-6 oracle for end-to-end tests.
 */
export const POST = publicRoute("test_hook", async (req) => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  if (!c.fake) throw notFound();
  const body = (await req.json()) as {
    propertyId: string;
    bookingId?: string;
    localBookingId?: string;
    threadId?: string;
    body: string;
    guestName?: string;
    guestLanguage?: string;
    provider?: string;
    inquiry?: boolean;
    /** With a picture. */
    photo?: boolean;
    /** Written a while ago, for whatever depends on how long the guest has waited. */
    minutesAgo?: number;
    /** The place has answered by itself since yesterday, not only since the switch was pressed (ANS-1). */
    answering?: boolean;
  };
  const [p] = await withoutTenant(c.db.db, (tx) =>
    rawRows<{ remote: string | null; org: string }>(
      tx,
      sql`select channex_property_id as remote, org_id as org from property where id = ${body.propertyId}`,
    ),
  );
  if (!p?.remote) throw notFound();
  if (body.localBookingId) {
    const [b] = await withoutTenant(c.db.db, (tx) =>
      rawRows<{ cid: string }>(
        tx,
        sql`select channex_booking_id as cid from booking where id = ${body.localBookingId}`,
      ),
    );
    if (b) body.bookingId = b.cid;
  }
  if (body.answering)
    await asSystem(c.db.db, p.org, (tx) =>
      tx.execute(sql`
        update property set settings = jsonb_set(settings, '{auto_answer,since}', to_jsonb(now() - interval '1 day'))
        where id = ${body.propertyId}`),
    );
  const at = Date.now() - (body.minutesAgo ?? 0) * 60_000;
  c.fake.nowSource = () => new Date(at).toISOString();
  const r = c.fake.emitGuestMessage({
    propertyId: p.remote,
    body: body.body,
    ...(body.bookingId ? { bookingId: body.bookingId } : {}),
    ...(body.threadId ? { threadId: body.threadId } : {}),
    ...(body.guestName ? { guestName: body.guestName } : {}),
    ...(body.guestLanguage ? { guestLanguage: body.guestLanguage } : {}),
    ...(body.provider ? { provider: body.provider } : {}),
    ...(body.inquiry ? { kind: "inquiry" as const, authorType: "system" as const } : {}),
    ...(body.photo
      ? { files: [{ filename: "boiler.png", contentType: "image/png", bytes: PHOTO }] }
      : {}),
  });
  return Response.json(r, { status: 201 });
});

export const GET = publicRoute("test_hook", async () => {
  if (!testHooksEnabled()) throw notFound();
  const c = await container();
  if (!c.fake) throw notFound();
  return Response.json({
    sent: c.fake.ledger.messagesSent.map((m) => ({ threadId: m.threadId, body: m.body })),
    reviewResponses: c.fake.ledger.reviewResponses,
    requestResolutions: c.fake.ledger.requestResolutions,
    guestReviews: c.fake.ledger.guestReviews,
  });
});
