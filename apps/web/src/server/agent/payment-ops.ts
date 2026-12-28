import { z } from "zod";
import { DrizzlePaymentRequestRepository } from "@pms/db";
import { PaymentLinkError } from "@pms/jobs";
import { container } from "../container";
import { HttpProblem, notFound } from "../errors";
import { makeLink, paymentPanel, type PaymentRow } from "../payment-links";
import { op } from "./op";

/**
 * Payment links for the host's assistant and scripts (spec 10 §10.4c, spec 04 §4.7a): who was
 * asked for money and has not paid, and asking a guest for what is open or for something new.
 */

const id = z.string().min(1).max(64);

const STATE: Record<PaymentRow["state"], string> = {
  open: "asked for, not paid yet",
  planned: "a payment rule asks for it by itself on dueOn",
  failed: "could not be collected by itself",
  paid: "paid",
  settled: "nothing is open any more",
};

export const listPaymentRequests = op({
  name: "list_payment_requests",
  title: "See which payments guests were asked for",
  description:
    "Payments that guests were asked for by a link and have not made yet, the longest waiting first: what for, how much is still open, when the link was sent, opened and reminded. With a reservationId, everything about the money of that stay: links, paid ones too, and the instalments that a payment rule will ask for by itself and when. Use it for 'who still has to pay?' and 'did they open the payment link?'.",
  permission: "folio:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ reservationId: id.optional() }),
  rest: { method: "GET", path: "/api/v1/payment-requests" },
  run: async (ctx, i) => {
    const c = await container();
    const repo = new DrizzlePaymentRequestRepository(ctx.tx, ctx.orgId, c.crypto);
    if (i.reservationId) {
      const stay = await repo.stay(i.reservationId);
      if (!stay) throw notFound();
      const p = await paymentPanel(ctx, {
        propertyId: stay.propertyId,
        bookingId: i.reservationId,
      });
      return {
        reservationId: i.reservationId,
        propertyId: stay.propertyId,
        currency: p.currency,
        openMinor: p.openMinor,
        payments: p.rows.map((r) => ({
          id: r.id,
          for: r.what ?? "everything that is open",
          amountMinor: r.amountMinor,
          state: STATE[r.state],
          dueOn: r.dueOn,
          sentOn: r.sentOn,
          openedOn: r.openedOn,
          remindedOn: r.remindedOn,
          remindsOn: r.remindsOn,
          paidOn: r.paidOn,
        })),
      };
    }
    return {
      payments: (await repo.waiting()).map((r) => ({
        id: r.id,
        reservationId: r.bookingId,
        reference: r.reference,
        propertyId: r.propertyId,
        property: r.property,
        for: r.label ?? "everything that is open",
        amountMinor: Math.min(r.amountMinor ?? r.openMinor, r.openMinor),
        currency: r.currency,
        sentAt: r.sentAt,
        openedAt: r.seenAt,
        remindedAt: r.remindedAt,
      })),
    };
  },
});

export const requestPayment = op({
  name: "request_payment",
  title: "Ask a guest for a payment",
  description:
    "Makes a payment link for a reservation. Without an amount it asks for everything that is open on the bill, and follows the bill: whatever is open when the guest pays is what they pay. With amountMinor it asks for a part of what is open, or for something new when addToBill is true (then label is needed, and it is added to the bill). send: true writes to the guest in their language in the conversation of the booking; otherwise you get the link to pass on. Not for Airbnb guests: Airbnb wants that asked for in its Resolution Center.",
  permission: "charge:create",
  scope: "property",
  write: true,
  destructive: true,
  redact: ["note"],
  resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  subject: (i) => ({ kind: "booking", id: i.reservationId }),
  schema: z.object({
    reservationId: id,
    propertyId: id.describe("Property id of the reservation"),
    amountMinor: z.number().int().positive().optional().describe("Leave out for all that is open"),
    label: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("What it is for; the guest reads it"),
    addToBill: z.boolean().default(false).describe("It is not on the bill yet: add it as a charge"),
    remind: z.boolean().default(true).describe("Remind the guest once after 3 days"),
    send: z.boolean().default(false).describe("Write to the guest now"),
    note: z
      .string()
      .trim()
      .max(600)
      .optional()
      .describe("A line of the host's own for the message"),
  }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/payment-requests",
    idKey: "reservationId",
    status: 201,
  },
  run: async (ctx, i) => {
    try {
      const link = await makeLink(
        ctx,
        {
          propertyId: i.propertyId,
          bookingId: i.reservationId,
          kind: i.amountMinor === undefined ? "balance" : "part",
          amountMinor: i.amountMinor ?? null,
          label: i.label ?? null,
          addToBill: i.addToBill,
          remind: i.remind,
        },
        i.send ? { ...(i.note ? { note: i.note } : {}) } : null,
      );
      return { ...link, reservationId: i.reservationId, sent: i.send };
    } catch (e) {
      if (!(e instanceof PaymentLinkError)) throw e;
      throw new HttpProblem(e.code === "not_found" ? 404 : 409, e.code, WHY[e.code] ?? e.message);
    }
  },
});

const WHY: Partial<Record<PaymentLinkError["code"], string>> = {
  airbnb: "Airbnb wants money for a stay asked for in its Resolution Center",
  no_payments: "No payment service is connected (Settings, Integrations)",
  nothing_due: "Nothing is open on this bill. Use addToBill for something new",
  too_much: "That is more than is open. Use addToBill for something new",
  label: "Say what it is for: label is needed with addToBill",
  no_address: "This booking has no email address. Use send: false and pass the link on",
};
