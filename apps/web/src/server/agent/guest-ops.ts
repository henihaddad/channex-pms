import { z } from "zod";
import { DrizzleOperationsRepository, saveArrivalHour } from "@pms/db";
import { assertInProperty } from "../booking-scope";
import { byProperty, hour, id, op } from "./op";

/**
 * What a guest said, for the people who prepare for them (spec 04 §4.7a, spec 05 BK-12, spec 08
 * OPS-19): when they are expected, and what the cleaners have to know.
 */

const reservation = {
  propertyId: id.describe("The property the reservation is in"),
  reservationId: id,
};
const about = (kind: string) => (i: { reservationId: string }) => ({ kind, id: i.reservationId });

export const setArrivalTime = op({
  name: "set_arrival_time",
  title: "Note when a guest arrives",
  description:
    "Note the time a guest is expected on the day of arrival, as they told the host. The check-in board, the arrivals report and the cleaners show it. It agrees nothing: an early check-in is agreed with agree_hours. A later word from the guest or the channel replaces it. Send null when nobody knows any more.",
  permission: "note:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: about("arrival_hour"),
  schema: z.object({
    ...reservation,
    expectedAt: hour.nullable().describe("HH:MM on the property's clock, or null"),
  }),
  rest: { method: "PUT", path: "/api/v1/reservations/{id}/arrival-time", idKey: "reservationId" },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    await saveArrivalHour(ctx.tx, i.reservationId, i.expectedAt);
    return { reservationId: i.reservationId, expectedAt: i.expectedAt };
  },
});

export const tellCleaners = op({
  name: "tell_cleaners",
  title: "Tell the cleaners something about a stay",
  description:
    "Leave a note the cleaners see on their task before these guests arrive and after they leave, for example that a cot is needed. Write only what the cleaner has to know, never a phone number or an e-mail address. The guest does not see it.",
  permission: "note:create",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: about("booking"),
  redact: ["text"],
  schema: z.object({ ...reservation, text: z.string().trim().min(1).max(2000) }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/cleaner-notes",
    idKey: "reservationId",
    status: 201,
  },
  run: async (ctx, i) => {
    await assertInProperty(ctx, i.reservationId, i.propertyId);
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).addNote({
      subjectType: "booking",
      subjectId: i.reservationId,
      body: i.text,
      authorId: ctx.userId,
      readers: "cleaners",
    });
    return { reservationId: i.reservationId, status: "told" };
  },
});

export const GUEST_OPS = [setArrivalTime, tellCleaners] as const;
