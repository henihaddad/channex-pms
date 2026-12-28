import { z } from "zod";
import { BOOKING_RULE_LIMITS as MAX, type BookingRules } from "@pms/core";
import type { RulePlace } from "@/components/rules/types";
import { rulePlaces, saveRules, tryRules } from "../booking-rules";
import { HttpProblem, notFound } from "../errors";
import { op } from "./op";

/**
 * Booking rules for the host's assistant (spec 04 §4.7a, spec 06 §6.4): "no bookings for tomorrow
 * after six in the evening, and keep a day free between guests at the lofts" is one call a place,
 * asked first and saved once the host has heard what it closes.
 */

const id = z.string().min(1).max(64);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const upTo = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const read = (p: RulePlace) => ({
  propertyId: p.propertyId,
  property: p.name,
  rules: p.rules,
  firstNight: p.first,
  lastNight: p.last,
  roomsOfLargestType: p.rooms,
});

export const getBookingRules = op({
  name: "get_booking_rules",
  title: "Booking rules",
  description:
    "How late and how far ahead guests may book each property, the nights that stay free between two stays, and the rooms kept for guests who book directly. noticeDays: whole days between booking and arrival (0 is the same day); noticeUntil: the hour at the property from which today no longer counts (18 is until 18:00, null until midnight); windowMonths: how many months ahead a night can be booked, null without a limit; gapNights: nights kept free after every stay; keepRooms: rooms of each type that no channel gets, until releaseDays before the night (null: always). firstNight and lastNight are what a guest can book right now. The host can always book any free room. Shortest stays and days without check-in are set on the nights themselves: see get_calendar and set_min_stay.",
  permission: "yield_rule:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ propertyId: id.optional().describe("One property; omit for all") }),
  rest: { method: "GET", path: "/api/v1/ari/booking-rules" },
  run: async (ctx, i) => ({
    places: (await rulePlaces(ctx, i.propertyId ? [i.propertyId] : undefined)).map(read),
  }),
});

export const setBookingRules = op({
  name: "set_booking_rules",
  title: "Set booking rules",
  description:
    "Change how late and how far ahead guests may book one property, the nights kept free between stays, and the rooms kept for direct guests. Only the rules given change; null takes a limit away. First call it without confirm: it changes nothing and answers with what the rules would do to the calendar as it is, in room nights closed, opened again or taken off the channels, and what the nights between stays are priced at. After the host agrees, call it again with confirm true: every connected channel and the booking site follow at once. Reservations already made are not touched. The answer has the rules `before`, to put them back.",
  permission: "yield_rule:update",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    noticeDays: upTo(0, MAX.noticeDays)
      .optional()
      .describe("Whole days between booking and arrival: 0 the same day, 1 the day before"),
    noticeUntil: upTo(1, 23)
      .nullable()
      .optional()
      .describe("The hour on the property's clock from which today no longer counts; null: never"),
    windowMonths: upTo(1, MAX.windowMonths)
      .nullable()
      .optional()
      .describe("How many months ahead a night can be booked; null: no limit"),
    gapNights: upTo(0, MAX.gapNights)
      .optional()
      .describe("Nights kept free between two stays, for cleaning or rest; 0: none"),
    keepRooms: upTo(0, MAX.keepRooms)
      .optional()
      .describe("Rooms of each type kept off the channels; each type always leaves them one"),
    releaseDays: upTo(0, MAX.releaseDays)
      .nullable()
      .optional()
      .describe("This many days before the night the channels get the kept rooms too; null: never"),
    confirm: z.boolean().default(false).describe("false: only say what changes. true: save it"),
  }),
  rest: { method: "PUT", path: "/api/v1/ari/booking-rules" },
  run: async (ctx, i) => {
    const [had] = await rulePlaces(ctx, [i.propertyId]);
    if (!had) throw notFound();
    const keep = <K extends keyof BookingRules>(key: K): BookingRules[K] =>
      i[key] === undefined ? had.rules[key] : (i[key] as BookingRules[K]);
    const rules: BookingRules = {
      noticeDays: keep("noticeDays"),
      noticeUntil: keep("noticeUntil"),
      windowMonths: keep("windowMonths"),
      gapNights: keep("gapNights"),
      keepRooms: keep("keepRooms"),
      releaseDays: keep("releaseDays"),
    };
    if (i.keepRooms && had.rooms < 2)
      throw new HttpProblem(
        422,
        "keep_rooms",
        "Nothing to keep back here",
        "Every room type of this property has one room, and a type always leaves one to the channels",
      );
    const change = { propertyId: i.propertyId, rules };
    const { closes, preparationMinor, opens, direct, first, last } = await tryRules(ctx, change);
    if (i.confirm) await saveRules(ctx, [change]);
    return {
      saved: i.confirm,
      ...read({ ...had, rules, first, last }),
      before: had.rules,
      effect: {
        nightsClosed: {
          tooLate: closes.notice,
          tooFarAhead: closes.window,
          betweenStays: closes.preparation,
        },
        betweenStaysPricedAtMinor: preparationMinor,
        currency: had.currency,
        nightsOpened: opens,
        nightsOffTheChannels: direct,
      },
    };
  },
});

export const RULE_OPS = [getBookingRules, setBookingRules] as const;
