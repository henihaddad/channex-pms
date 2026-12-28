import { describe, expect, it } from "vitest";
import { readNotice, webhookKind } from "./webhook.js";

const read = (body: unknown) => {
  const text = JSON.stringify(body);
  return readNotice(text, text.length);
};
const TIME = "2021-12-24T00:00:00.0000Z";

describe("a webhook is a reason to look, not a place to keep things (HOOK-3, spec 13 §13.4)", () => {
  // docs: Webhook Collection › Message
  it("keeps which message it was, not what the guest wrote", () => {
    const n = read({
      event: "message",
      payload: {
        id: "m-1",
        message: "Hello, this is Ana Silva, +351 912 345 678",
        meta: null,
        sender: "guest",
        booking_id: "b-1",
        message_thread_id: "t-1",
        attachments: ["https://example.com/passport.jpg"],
        have_attachment: true,
      },
      property_id: "p-1",
      user_id: null,
      timestamp: TIME,
    })!;
    expect(n).toMatchObject({ event: "message", kind: "message", subject: "m-1", timestamp: TIME });
    expect(n.kept).toEqual({
      event: "message",
      timestamp: TIME,
      payload: { id: "m-1", booking_id: "b-1", message_thread_id: "t-1" },
    });
  });

  // docs: Webhook Collection › Non Acked Booking, Inquiry, Review
  it("keeps no name from the other notices either", () => {
    const bodies = [
      {
        event: "non_acked_booking",
        payload: { booking_id: "b", booking_revision_id: "r", customer_name: "Ana Silva" },
      },
      {
        event: "inquiry",
        payload: { message_thread_id: "t", booking_details: { guest_name: "Ana Silva" } },
      },
      {
        event: "reservation_request",
        payload: { bms: { guest_name: "Ana Silva", message: "May we?" }, resolved: false },
      },
      { event: "review", payload: { id: "v", content: "Lovely", reviewer_name: "Ana Silva" } },
      { event: "something_new", payload: { id: "x", guest: "Ana Silva" } },
    ];
    for (const body of bodies)
      expect(JSON.stringify(read({ ...body, timestamp: TIME })!.kept)).not.toMatch(
        /Ana|Lovely|May we/,
      );
  });

  // docs: Webhook Collection › Sync Error, Channel Removal Warning
  it("keeps the news of a connection, which is only in the notice", () => {
    expect(
      read({
        event: "sync_error",
        payload: { channel_id: "c", channel_name: "Agoda", error_type: "general_error" },
        timestamp: TIME,
      })!.kept.payload,
    ).toEqual({ channel_id: "c", channel_name: "Agoda", error_type: "general_error" });
    expect(
      read({
        event: "channel_removal_warning",
        payload: {
          channel_id: "c",
          channel: "BookingCom",
          days_left: 7,
          removal_date: "2026-08-12",
        },
        timestamp: TIME,
      })!.kept.payload,
    ).toEqual({
      channel_id: "c",
      channel: "BookingCom",
      days_left: 7,
      removal_date: "2026-08-12",
    });
  });

  // docs: Webhook Collection › ARI
  it("tells two lists of nights with one time apart, and keeps them until they are compared", () => {
    const ari = (date: string) =>
      read({ event: "ari", payload: [{ date, availability: 1 }], timestamp: TIME })!;
    expect(ari("2026-08-12").subject).not.toBe(ari("2026-08-13").subject);
    expect(ari("2026-08-12").subject).toBe(ari("2026-08-12").subject);
    expect(ari("2026-08-12").kept.payload).toEqual([{ date: "2026-08-12", availability: 1 }]);
  });

  it("tells two requests apart although neither carries an id where the others do", () => {
    const request = (code: string) =>
      read({ event: "reservation_request", payload: { bms: { code } }, timestamp: TIME })!;
    expect(request("A").subject).not.toBe(request("B").subject);
  });

  it("reads only the name of the event from a body that is too large, and still tells two apart", () => {
    const large = (date: string) =>
      readNotice(`{"event":"ari","payload":[{"date":"${date}"}]}`, 300 * 1024)!;
    expect(large("2026-08-12")).toMatchObject({
      event: "ari",
      kind: "ari",
      kept: { event: "ari", truncated: true, bytes: 300 * 1024 },
    });
    expect(large("2026-08-12").subject).not.toBe(large("2026-08-13").subject);
    expect(readNotice("x".repeat(20), 300 * 1024)).toMatchObject({ event: "unknown" });
  });

  it("knows a notice from something else", () => {
    expect(readNotice("not json", 8)).toBeNull();
    expect(read(["event"])).toBeNull();
    expect(read({})).toMatchObject({ event: "unknown", kind: "other", subject: "null" });
    // docs: Webhook Collection › Booking New comes without a payload
    expect(read({ event: "booking_new", timestamp: TIME })).toMatchObject({
      kind: "booking",
      kept: { event: "booking_new", payload: {} },
    });
  });

  it("sorts every documented event, and leaves an unknown one for the poll (HOOK-4)", () => {
    expect(webhookKind("booking_unmapped_rate")).toBe("booking");
    expect(webhookKind("alteration_request")).toBe("request");
    expect(webhookKind("message_thread_booking_assigned")).toBe("message");
    expect(webhookKind("updated_review")).toBe("review");
    expect(webhookKind("disconnect_listing")).toBe("channel");
    expect(webhookKind("rate_error")).toBe("sync");
    expect(webhookKind("property_removal_warning")).toBe("removal");
    expect(webhookKind("constructor")).toBe("other");
  });
});
