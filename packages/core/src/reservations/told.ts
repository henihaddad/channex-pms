import { maskCardNumbers } from "../shared/card-number.js";
import { LocalDate } from "../shared/local-date.js";
import { Money } from "../shared/money.js";
import { byText } from "../shared/order.js";
import type { BookingRevisionPayload } from "../connectivity/port.js";

type Fields = Record<string, unknown>;
type Customer = BookingRevisionPayload["customer"];
type RoomTerms = NonNullable<BookingRevisionPayload["rooms"][number]["meta"]>;

const fields = (v: unknown): Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Fields) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Text that says something: channels fill an empty field with "." or "-". */
function said(v: unknown): string {
  const text = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/** "HH:MM" of a day, or null: an arrival time comes from channels, guests and staff. */
export function timeOfDay(v: unknown): string | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::\d\d)?$/.exec(typeof v === "string" ? v.trim() : "");
  return m ? `${m[1]!.padStart(2, "0")}:${m[2]!}` : null;
}

/**
 * An hour before five ends the day somebody comes on, it does not begin it: "half past midnight" is
 * the night after. Whoever does come at dawn has asked for it, and that is agreed with them.
 */
export const afterMidnight = (hour: string): boolean => hour < "05:00";

/** Whether they come before the hour from which they may. */
export const comesEarly = (hour: string, checkIn: string): boolean =>
  !afterMidnight(hour) && hour < checkIn;

/**
 * What a guest asked for, a wish per line, once each. Airbnb writes its own accounts into the same
 * field ("Listing Base Price: 300.00"): those are figures we have elsewhere and nobody's wish.
 */
export function wishLines(...texts: unknown[]): string[] {
  const lines = texts
    .flatMap((t) => (typeof t === "string" ? t.split(/\r?\n/) : []))
    .map((line) => maskCardNumbers(said(line)))
    .filter((line) => line !== "" && !isAccount(line));
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = line.toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

const ACCOUNT_OF = ["Price", "Amount", "Payout", "Fee"];
function isAccount(line: string): boolean {
  const at = line.lastIndexOf(":");
  return (
    at > 0 &&
    /^-?\d+\.\d\d$/.test(line.slice(at + 1).trim()) &&
    line
      .slice(0, at)
      .split(" ")
      .some((word) => ACCOUNT_OF.includes(word))
  );
}

export interface GuestTold {
  arrivalHour?: string;
  wishes?: string[];
}

/**
 * What the guest told the channel besides their name and dates (docs: Bookings Collection › notes,
 * arrival_hour; Booking.com's remarks and Expedia's bed and smoking preferences stand on the room).
 */
export function toldWhenBooking(booking: Fields): GuestTold {
  const arrivalHour = timeOfDay(booking.arrival_hour);
  const rooms = list(booking.rooms).map((r) => fields(fields(r).meta));
  const wishes = wishLines(
    booking.notes,
    ...rooms.flatMap((meta) => [
      ...list(meta.room_remarks),
      meta.free_text,
      [said(meta.bed_preferences), said(meta.smoking_preferences)].filter(Boolean).join(" · "),
    ]),
  );
  return { ...(arrivalHour ? { arrivalHour } : {}), ...(wishes.length > 0 ? { wishes } : {}) };
}

/** Who booked, as the channel says it (docs: Bookings Collection › customer). */
export function whoBooked(customer: Fields): Customer {
  const { name, surname, mail, phone, country, language } = customer;
  const text = (v: unknown): string =>
    typeof v === "string" || typeof v === "number" ? String(v) : "";
  return {
    name: text(name),
    surname: text(surname),
    ...(text(mail) ? { email: text(mail) } : {}),
    ...(text(phone) ? { phone: text(phone) } : {}),
    ...(text(country) ? { country: text(country) } : {}),
    ...(text(language) ? { language: text(language) } : {}),
    ...whereFrom(customer),
  };
}

/** Where the guest lives and for which company they travel. */
export function whereFrom(customer: Fields): Pick<Customer, "address" | "company"> {
  const { address, zip, city, company } = customer;
  const at = {
    ...(said(address) ? { line: said(address) } : {}),
    ...(said(zip) ? { postcode: said(zip) } : {}),
    ...(said(city) ? { city: said(city) } : {}),
  };
  const { title, number, number_type: kind } = fields(company);
  return {
    ...(Object.keys(at).length > 0 ? { address: at } : {}),
    ...(said(title)
      ? {
          company: {
            name: said(title),
            ...(said(number) ? { number: said(number) } : {}),
            ...(said(number) && said(kind) ? { numberKind: said(kind) } : {}),
          },
        }
      : {}),
  };
}

/**
 * On which terms the channel sold a room (docs: Bookings Collection › Booking Room, and the examples
 * of Booking.com, Expedia and Goibibo): what it calls the room and the rate, what the rate includes,
 * the promotions that made it cheaper than our calendar, what cancelling costs from when on, and
 * what the channel tells the property about the money.
 */
export function roomTerms(meta: unknown, currency: string): RoomTerms {
  const m = fields(meta);
  const terms = {
    parentRatePlanId: code(m.parent_rate_plan_id),
    paymentInstruction: said(m.payment_instruction),
    roomTypeCode: code(m.room_type_code),
    ratePlanCode: code(m.rate_plan_code),
    mealPlan: said(m.meal_plan),
  };
  const promotions = [
    ...new Set(
      [
        ...list(m.promotion).map((p) => said(fields(p).from_name)),
        ...list(m.days_breakdown).map((d) => said(fields(fields(d).promotion).title)),
      ].filter(Boolean),
    ),
  ];
  const cancelling = list(m.cancel_penalties)
    .flatMap((p) => {
      const { from, amount, currency: paidIn } = fields(p);
      const day = /^\d{4}-\d\d-\d\d/.exec(typeof from === "string" ? from : "")?.[0];
      const minor = minorOf(amount, currency);
      return day && minor !== null && (paidIn === undefined || paidIn === currency)
        ? [{ from: day, amountMinor: minor }]
        : [];
    })
    .sort((a, b) => byText(a.from, b.from));
  return {
    ...Object.fromEntries(Object.entries(terms).filter(([, v]) => v !== "")),
    ...(promotions.length > 0 ? { promotions } : {}),
    ...(cancelling.length > 0 ? { cancelling } : {}),
  };
}

/** A code comes as text or as a number, and an empty one is none. */
const code = (v: unknown): string => (typeof v === "number" ? String(v) : said(v));

function minorOf(amount: unknown, currency: string): number | null {
  if (typeof amount !== "string" || !/^\d+(?:\.\d+)?$/.test(amount)) return null;
  return Money.fromUnits(Number(amount), currency).minor;
}

/** What cancelling the whole booking costs the guest: from a day on, until the next step begins. */
export interface CancellingStep {
  from: string;
  /** The last day at this price; null when it stays like that. */
  until: string | null;
  amountMinor: number;
}

/**
 * The terms of every room together. Nothing when the channel left them out for one of the rooms:
 * a sum without it would be too low.
 */
export function cancellingSteps(
  rooms: ReadonlyArray<{ meta?: Pick<RoomTerms, "cancelling"> }>,
): CancellingStep[] {
  const terms = rooms.map((r) => r.meta?.cancelling ?? []);
  if (terms.length === 0 || terms.some((t) => t.length === 0)) return [];
  const days = [...new Set(terms.flatMap((t) => t.map((step) => step.from)))].sort(byText);
  const costs = days
    .map((from) => ({
      from,
      amountMinor: terms.reduce(
        (sum, steps) => sum + (steps.findLast((step) => step.from <= from)?.amountMinor ?? 0),
        0,
      ),
    }))
    .filter((step, i, all) => step.amountMinor !== all[i - 1]?.amountMinor);
  return costs.map((step, i) => {
    const next = costs[i + 1];
    return {
      ...step,
      until: next ? LocalDate.parse(next.from).minusDays(1).toString() : null,
    };
  });
}

/** On which terms the whole booking was sold: what each room says, once. */
export interface BookingTerms {
  meals: string[];
  /** The discounts that made it cheaper than the calendar. */
  promotions: string[];
  /** What the channel tells the property about getting its money. */
  paymentInstructions: string[];
  cancelling: CancellingStep[];
}

export function bookingTerms(rooms: ReadonlyArray<{ meta?: RoomTerms }>): BookingTerms {
  const once = (of: (terms: RoomTerms) => string[]): string[] => [
    ...new Set(rooms.flatMap(({ meta }) => (meta ? of(meta) : []))),
  ];
  return {
    meals: once(({ mealPlan }) => (mealPlan ? [mealPlan] : [])),
    promotions: once(({ promotions }) => promotions ?? []),
    paymentInstructions: once((t) => (t.paymentInstruction ? [t.paymentInstruction] : [])),
    cancelling: cancellingSteps(rooms),
  };
}
