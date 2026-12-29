import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  AuthError,
  ContractError,
  ThrottleError,
  TransientError,
  ValidationError,
  type PropertySpec,
} from "@pms/core";
import {
  ChannexProvider,
  classify,
  limitsOf,
  maskPan,
  parseReportedAri,
  parseRevision,
  parseTestResult,
  pushResult,
} from "./provider.js";
import { loadFixtures, ReplayTransport } from "../transport/fixtures.js";

const fixtures = loadFixtures(resolve(import.meta.dirname, "../../fixtures/channex"));
const meta = { dedupeKey: "t", requestId: "r" };
const PROPERTY = "716305c4-561a-4561-a187-7f5b8aeb5920";
const THREAD = "c1a2b3d4-0000-4000-8000-00000000c0de";

function provider() {
  const http = new ReplayTransport(fixtures);
  return { p: new ChannexProvider(http), http };
}

describe("ChannexProvider contract (fixtures)", () => {
  it("pushes availability with date ranges and reads task ids", async () => {
    const { p, http } = provider();
    const r = await p.pushAvailability(
      {
        propertyId: PROPERTY,
        entries: [
          { roomTypeId: "rt", dateFrom: "2026-10-01", dateTo: "2026-10-10", availability: 1 },
          // weekday filter: undocumented on /availability, honoured (verified on staging)
          {
            roomTypeId: "rt",
            dateFrom: "2026-10-01",
            dateTo: "2026-10-10",
            days: ["sa", "su"],
            availability: 0,
          },
        ],
      },
      meta,
    );
    expect(r).toMatchObject({
      accepted: 2,
      rejected: [],
      taskIds: ["eb31d631-4fcc-478a-80c3-bf7a2acf0699"],
    });
    expect(http.calls[0]?.body).toEqual({
      values: [
        {
          property_id: PROPERTY,
          room_type_id: "rt",
          date_from: "2026-10-01",
          date_to: "2026-10-10",
          availability: 1,
        },
        {
          property_id: PROPERTY,
          room_type_id: "rt",
          date_from: "2026-10-01",
          date_to: "2026-10-10",
          days: ["sa", "su"],
          availability: 0,
        },
      ],
    });
    expect(http.calls[0]?.headers).toMatchObject({ "idempotency-key": "t", "x-request-id": "r" });
  });

  it("matches 200-with-warnings back to the sent entry by its echoed keys, not its position, and sends rates as minor units", async () => {
    const { p, http } = provider();
    const RP = "7e6c22e9-2ad5-44f6-9b54-97cc9022f12e";
    const r = await p.pushRatesAndRestrictions(
      {
        propertyId: PROPERTY,
        entries: [
          {
            ratePlanId: RP,
            dateFrom: "2028-03-06",
            dateTo: "2028-03-07",
            minStay: 2,
            days: ["fr", "sa"],
          },
          {
            ratePlanId: RP,
            dateFrom: "2028-03-08",
            dateTo: "2028-03-09",
            rate: -5,
            stopSell: true,
          },
        ],
      },
      meta,
    );
    // Channex lists only the rejected entry (recorded on staging): the second one sent
    expect(r.accepted).toBe(1);
    expect(r.rejected).toEqual([
      { index: 1, reason: "rate: must be greater than 0", field: "rate" },
    ]);
    const body = http.calls[0]?.body as { values: Array<Record<string, unknown>> };
    expect(body.values[0]).toMatchObject({
      min_stay_arrival: 2,
      min_stay_through: 2,
      days: ["fr", "sa"],
    });
    expect(body.values[1]).toMatchObject({ rate: -5, stop_sell: true });
  });

  it("pushResult: a warning it cannot place is kept as text, a string warning too", () => {
    const sent = [{ rate_plan_id: "a", date_from: "2028-01-01", date_to: "2028-01-02", rate: 1 }];
    const r = pushResult(
      {
        data: [],
        meta: {
          warnings: [
            "Past date is not allowed. `date_from` was changed from 2026-09-15 to 2026-09-17",
            {
              warning: { rate: ["must be greater than 0"] },
              rate_plan_id: "zzz",
              date_from: "2028-01-01",
              date_to: "2028-01-02",
            },
          ],
        },
      },
      sent,
    );
    expect(r.rejected).toEqual([]);
    expect(r.accepted).toBe(1);
    expect(r.warnings[0]).toContain("Past date is not allowed");
    expect(r.warnings[1]).toContain("unmatched rejection rate: must be greater than 0");
  });

  it("reads ARI back into the snapshot shape with minor-unit rates in each plan's currency", async () => {
    const { p, http } = provider();
    const snap = await p.readAri(
      { propertyId: PROPERTY, dateFrom: "2026-10-01", dateTo: "2026-10-02" },
      meta,
    );
    // no currencies given: the rate plans are listed first so "150.00" is parsed in the plan's currency
    expect(http.calls[0]?.path).toBe("/api/v1/rate_plans");
    // currencies given: no lookup, and the exponent is the plan's (three decimals here)
    const { p: p2, http: http2 } = provider();
    const kwd = await p2.readAri(
      {
        propertyId: PROPERTY,
        dateFrom: "2026-10-01",
        dateTo: "2026-10-02",
        currencies: { "445835fb-7956-42ac-9efc-3e6f331f0808": "KWD" },
      },
      meta,
    );
    expect(http2.calls.map((c) => c.path)).toEqual([
      "/api/v1/availability",
      "/api/v1/restrictions",
    ]);
    expect(kwd.restrictions[1]?.rate).toBe(150000);
    expect(snap.availability).toEqual([
      { roomTypeId: "994d1375-dbbd-4072-8724-b2ab32ce781b", date: "2026-10-01", availability: 1 },
      { roomTypeId: "994d1375-dbbd-4072-8724-b2ab32ce781b", date: "2026-10-02", availability: 0 },
    ]);
    expect(snap.restrictions[1]).toMatchObject({
      ratePlanId: "445835fb-7956-42ac-9efc-3e6f331f0808",
      date: "2026-10-02",
      rate: 15000,
      minStay: 2,
      stopSell: true,
    });
  });

  it("parses the documented booking revision: money in minor units, masked card, nullable inventory refs", async () => {
    const { p, http } = provider();
    const page = await p.listBookingRevisions(PROPERTY, undefined, meta);
    expect(page.nextCursor).toBeUndefined();
    expect(http.calls[0]?.query).toMatchObject({ "pagination[limit]": "100" });
    const rev = page.revisions[0]!;
    expect(rev).toMatchObject({
      systemId: "12331233123",
      status: "new",
      currency: "GBP",
      amount: 22000,
      otaCommission: 1000,
      paymentCollect: "ota",
      paymentType: "bank_transfer",
      otaName: "Booking.com",
      otaReservationCode: "9996013801",
    });
    expect(rev.rooms[0]).toMatchObject({
      roomTypeId: "994d1375-dbbd-4072-8724-b2ab32ce781b",
      days: { "2019-04-26": 20000 },
      occupancy: { adults: 2, children: 0, infants: 0 },
    });
    // booking-level extras first, then each room's (docs: services at both levels)
    expect(rev.services).toEqual([
      { name: "Breakfast", amount: 2000, isInclusive: false, type: "Breakfast" },
      { name: "Parking", amount: 1500, isInclusive: false, type: "Parking" },
    ]);
    // taxes sit on the room; collected taxes are the OTA's and withheld (docs: Collected Taxes)
    expect(rev.taxes).toEqual([
      { name: "VAT (5%)", amount: 729, isInclusive: true, type: "tax" },
      {
        name: "CITY_TAX (Withheld Tax) (7.20%)",
        amount: 2304,
        isInclusive: false,
        withheldByOta: true,
        type: "City Tax",
      },
    ]);
    expect(rev.rooms[0]?.taxes).toHaveLength(2);
    expect(rev.guarantee).toEqual({
      cardType: "VI",
      maskedNumber: "411111******1111",
      expiry: "10/2020",
      isVirtual: true,
      // "6755" with two decimal places is 67.55: already minor units (docs: Guarantee › meta)
      virtualCard: {
        currency: "GBP",
        balanceMinor: 6755,
        effectiveDate: "2019-04-26",
        expirationDate: "2020-04-26",
      },
    });
    expect(JSON.stringify(rev.guarantee)).not.toMatch(/\d{13,}/);
    expect(rev.customer).toMatchObject({
      ...{ email: "user@channex.io", country: "NL" },
      address: { line: "JW Lucasweg 35", postcode: "2031 BE", city: "Haarlem" },
    });
    expect(rev.customer.company).toBeUndefined();
    // what they asked for, and when they come
    expect(rev).toMatchObject({ arrivalHour: "10:00", wishes: ["Free parking please"] });
    await p.ackBookingRevisions([rev.revisionId], meta);
    expect(http.calls.at(-1)?.path).toBe(
      "/api/v1/booking_revisions/03dd7198-c5b7-493c-a889-74d0c2211de7/ack",
    );
  });

  it("tells a tax inside the price from one that never was in it (docs: Collected Taxes)", () => {
    const taxes = (ota_name: string, room: Record<string, unknown>) =>
      parseRevision({
        id: "r1",
        attributes: {
          id: "r1",
          booking_id: "b1",
          property_id: PROPERTY,
          status: "new",
          currency: "EUR",
          amount: "200.00",
          ota_name,
          rooms: [
            {
              checkin_date: "2026-10-01",
              checkout_date: "2026-10-02",
              days: { "2026-10-01": "200.00" },
              occupancy: { adults: 2 },
              ...room,
            },
          ],
        },
      }).taxes?.map((t) => [t.name, t.amount, t.isInclusive, t.withheldByOta ?? false]);
    const line = (name: string, total_price: string, more: Record<string, unknown>) => ({
      name,
      total_price,
      type: "tax",
      ...more,
    });
    expect(
      taxes("Booking.com", {
        taxes: [line("VAT", "18.00", { is_inclusive: true })],
        collected_taxes: [line("City tax", "4.00", { is_inclusive: false, is_withheld: true })],
      }),
    ).toEqual([
      ["VAT", 1800, true, false],
      ["City tax", 400, false, true],
    ]);
    // Airbnb pays out what is left after it: nobody may take it off a second time
    expect(
      taxes("Airbnb", {
        taxes: [line("Withholding", "9.00", { is_inclusive: true, is_withheld: true })],
      }),
    ).toEqual([["Withholding", 900, false, true]]);
  });

  it("reads a Booking by id as its latest revision, and a revision by its own id (docs shapes)", async () => {
    const { p } = provider();
    // GET /bookings/:id answers a Booking: its id is the booking's, the revision under revision_id,
    // and there is no system_id, so the revision id stands in (never unique_id, shared by all revisions)
    const b = await p.getBooking({ id: "603e8e9e-cc67-4ca7-bd13-3c407c6c3bbd" }, meta);
    expect(b).toMatchObject({
      bookingId: "603e8e9e-cc67-4ca7-bd13-3c407c6c3bbd",
      revisionId: "03dd7198-c5b7-493c-a889-74d0c2211de7",
      systemId: "03dd7198-c5b7-493c-a889-74d0c2211de7",
      status: "new",
      amount: 22000,
    });
    const r = await p.getBookingRevision({ id: "03dd7198-c5b7-493c-a889-74d0c2211de7" }, meta);
    expect(r).toMatchObject({
      revisionId: "03dd7198-c5b7-493c-a889-74d0c2211de7",
      systemId: "12331233123",
      propertyId: PROPERTY,
    });
  });

  it("tells Booking.com about a no-show and a dead card the way the Reporting API describes", async () => {
    const { p, http } = provider();
    const ref = { id: "0e3a1c5f-6b1d-4a56-9d0e-6a1f4a0c7b11" };
    await p.reportBooking(ref, { kind: "no_show", waivedFees: true }, meta);
    await p.reportBooking(ref, { kind: "invalid_card" }, meta);
    await p.reportBooking(ref, { kind: "cancel_invalid_card" }, meta);
    expect(http.calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", `/api/v1/bookings/${ref.id}/no_show`, { no_show_report: { waived_fees: true } }],
      // "Payload should be empty."
      ["POST", `/api/v1/bookings/${ref.id}/invalid_card`, undefined],
      ["POST", `/api/v1/bookings/${ref.id}/cancel_due_invalid_card`, undefined],
    ]);
    // a booking of another channel is refused, which is no reason to try again
    await expect(
      p.reportBooking(
        { id: "7d0c2b9a-52f4-4f0e-8a53-0a8c1f0f7e22" },
        { kind: "no_show", waivedFees: false },
        meta,
      ),
    ).rejects.toThrow(ValidationError);
  });

  /** The documented feed with its one revision replaced by variations of it. */
  function feedOf(...rows: Array<{ id: string; attributes: Record<string, unknown> }>) {
    const key = [...fixtures.keys()].find((k) => k.includes("/booking_revisions/feed"))!;
    const fx = structuredClone(fixtures.get(key)!);
    const body = fx.response.body as { data: Array<{ id: string; attributes: object }> };
    const [row] = body.data;
    body.data = rows.map((r) => ({
      ...row,
      ...r,
      attributes: { ...row!.attributes, id: r.id, ...r.attributes },
    }));
    return new ChannexProvider(new ReplayTransport(new Map([[key, fx]])));
  }

  it("names a revision that does not read as one, and hands over the others (BK-10)", async () => {
    const p = feedOf(
      { id: "r-status", attributes: { status: "on_request" } },
      { id: "r-good", attributes: { system_id: "2" } },
      { id: "r-dates", attributes: { arrival_date: null, rooms: [], status: "modified" } },
      { id: "r-nobody", attributes: { booking_id: null } },
    );
    const page = await p.listBookingRevisions(PROPERTY, undefined, meta);
    expect(page.revisions.map((r) => r.revisionId)).toEqual(["r-good"]);
    const known = {
      otaName: "Booking.com",
      otaReservationCode: "9996013801",
      departureDate: "2019-04-27",
    };
    const bookingId = "cfa33f3b-bd32-4b90-8ef9-bde2bfe986cd";
    const arrivalDate = "2019-04-26";
    expect(page.unreadable).toEqual([
      {
        ...{ ...known, arrivalDate, bookingId, revisionId: "r-status", status: "on_request" },
        reason: "unknown booking status on_request",
      },
      {
        ...{ ...known, bookingId, revisionId: "r-dates", status: "modified" },
        reason: "revision without its dates",
      },
      {
        ...{ ...known, arrivalDate, revisionId: "r-nobody", status: "new" },
        reason: "revision without a booking",
      },
    ]);
  });

  it("reads an amount written with more decimals than its currency has, and dates from the rooms", async () => {
    const room = (days: Record<string, string>, checkin_date: string, checkout_date: string) => ({
      ...{ checkin_date, checkout_date, days, rate_plan_id: null, room_type_id: null },
      occupancy: { adults: 2, children: 0, infants: 0 },
    });
    const p = feedOf(
      {
        id: "yen",
        attributes: {
          ...{ currency: "JPY", amount: "20000.00", ota_commission: "", services: [] },
          rooms: [room({ "2019-04-26": "20000.00" }, "2019-04-26", "2019-04-27")],
        },
      },
      {
        id: "share",
        attributes: {
          ...{ currency: "EUR", amount: "37.515", services: [] },
          ...{ arrival_date: null, departure_date: null },
          rooms: [
            room({ "2019-04-27": "12.505" }, "2019-04-27", "2019-04-28"),
            room({ "2019-04-26": "25.01" }, "2019-04-26", "2019-04-27"),
          ],
        },
      },
    );
    const { revisions, unreadable } = await p.listBookingRevisions(PROPERTY, undefined, meta);
    expect(unreadable).toBeUndefined();
    expect(revisions[0]).toMatchObject({ amount: 20_000, otaCommission: 0 });
    expect(revisions[0]!.rooms[0]!.days).toEqual({ "2019-04-26": 20_000 });
    expect(revisions[1]).toMatchObject({
      ...{ arrivalDate: "2019-04-26", departureDate: "2019-04-28", amount: 3752 },
    });
    expect(revisions[1]!.rooms.map((r) => Object.values(r.days))).toEqual([[1251], [2501]]);
  });

  it("keeps what the channel calls each room and its rate, whether it writes text or a number", async () => {
    const said = [
      { room_type_code: "3636404", rate_plan_code: 117855, room_remarks: [] }, // Booking.com
      { room_type_code: "15200264119", rate_plan_code: "910020446642" }, // Goibibo
      { room_remarks: [], smoking_preferences: null },
    ];
    const rooms = said.map((m) => ({
      ...{ checkin_date: "2019-04-26", checkout_date: "2019-04-27", days: {} },
      ...{ rate_plan_id: null, room_type_id: null, meta: m },
    }));
    const p = feedOf({ id: "codes", attributes: { rooms } });
    const { revisions } = await p.listBookingRevisions(PROPERTY, undefined, meta);
    expect(revisions[0]!.rooms.map((r) => r.meta)).toEqual([
      { roomTypeCode: "3636404", ratePlanCode: "117855" },
      { roomTypeCode: "15200264119", ratePlanCode: "910020446642" },
      undefined,
    ]);
  });

  it("reads what the guest asked for, and on which terms each room was sold (BK-12)", async () => {
    // the documented Booking.com and Expedia examples (docs: Bookings Collection)
    const room = (more: object) => ({
      ...{ checkin_date: "2019-04-26", checkout_date: "2019-04-27", days: {} },
      ...{ rate_plan_id: null, room_type_id: null },
      ...more,
    });
    const p = feedOf(
      {
        id: "booking-com",
        attributes: {
          notes:
            "You have a booker that would like free parking. (based on availability)\nYou have a booker that would prefer a quiet room. (based on availability)",
          customer: { name: "John", surname: "Doe", city: ".", company: null, address: null },
          rooms: [
            room({
              meta: {
                ...{ meal_plan: "Breakfast is included in the room rate." },
                promotion: [{ from_name: "genius rate", promotion_id: "71591484" }],
                cancel_penalties: [
                  { amount: "0.00", currency: "GBP", from: "2019-04-20T17:32:51" },
                  { amount: "76.50", currency: "GBP", from: "2019-04-24T00:00:00" },
                ],
              },
            }),
          ],
        },
      },
      {
        id: "expedia",
        attributes: {
          ...{ notes: "Room with View please", arrival_hour: null },
          customer: {
            ...{ name: "Jane", surname: "Roe" },
            company: { title: "Company Name", number: "1123331", number_type: "VAT" },
          },
          rooms: [
            room({
              meta: {
                ...{ bed_preferences: "1 Double Bed", smoking_preferences: "Non-Smoking" },
                free_text: "Room with View please",
                payment_instruction:
                  "Expedia Collect Booking. Hotel Collects Payment From Expedia Virtual Card",
              },
            }),
          ],
        },
      },
    );
    const { revisions } = await p.listBookingRevisions(PROPERTY, undefined, meta);
    expect(revisions[0]).toMatchObject({
      wishes: [
        "You have a booker that would like free parking. (based on availability)",
        "You have a booker that would prefer a quiet room. (based on availability)",
      ],
      rooms: [
        {
          meta: {
            mealPlan: "Breakfast is included in the room rate.",
            promotions: ["genius rate"],
            cancelling: [
              { from: "2019-04-20", amountMinor: 0 },
              { from: "2019-04-24", amountMinor: 7_650 },
            ],
          },
        },
      ],
    });
    expect(revisions[0]!.customer).toEqual({ name: "John", surname: "Doe" });
    expect(revisions[1]).toMatchObject({
      wishes: ["Room with View please", "1 Double Bed · Non-Smoking"],
      customer: { company: { name: "Company Name", number: "1123331", numberKind: "VAT" } },
      rooms: [
        {
          meta: {
            paymentInstruction:
              "Expedia Collect Booking. Hotel Collects Payment From Expedia Virtual Card",
          },
        },
      ],
    });
    expect(revisions[1]).not.toHaveProperty("arrivalHour");
  });

  it("lists the bookings of one property that are not over yet, with their latest revision (BK-11)", async () => {
    const { p, http } = provider();
    const query = { propertyId: PROPERTY, departureFrom: "2019-04-20" };
    expect(await p.listBookings(query, undefined, meta)).toEqual({
      bookings: [
        {
          id: "603e8e9e-cc67-4ca7-bd13-3c407c6c3bbd",
          revisionId: "03dd7198-c5b7-493c-a889-74d0c2211de7",
          status: "new",
          arrivalDate: "2019-04-26",
          departureDate: "2019-04-27",
          // Channex writes instants in UTC without saying so
          bookedAt: "2019-04-23T10:03:29.335485Z",
        },
      ],
    });
    expect(http.calls).toEqual([
      expect.objectContaining({
        method: "GET",
        path: "/api/v1/bookings",
        query: {
          "filter[property_id]": PROPERTY,
          "filter[departure_date][gte]": "2019-04-20",
          "pagination[page]": "1",
          "pagination[limit]": "100",
        },
      }),
    ]);
  });

  it("stops when the list answers with another property's bookings: the filter was not read", async () => {
    const key = [...fixtures.keys()].find((k) => k.startsWith("GET /api/v1/bookings?"))!;
    const fx = structuredClone(fixtures.get(key)!);
    const [row] = (fx.response.body as { data: Array<{ attributes: Record<string, unknown> }> })
      .data;
    row!.attributes.property_id = "somebody-elses";
    const p = new ChannexProvider(new ReplayTransport(new Map([[key, fx]])));
    await expect(
      p.listBookings({ propertyId: PROPERTY, departureFrom: "2019-04-20" }, undefined, meta),
    ).rejects.toBeInstanceOf(ContractError);
  });

  it("classifies errors per spec 05 §5.10", async () => {
    const { p } = provider();
    await expect(p.ensureGroup({ title: "x" }, meta)).rejects.toBeInstanceOf(AuthError);
    await expect(
      p.ensureRoomType(
        {
          propertyId: PROPERTY,
          title: "x",
          countOfRooms: 1,
          occAdults: 2,
          occChildren: 0,
          occInfants: 0,
          defaultOccupancy: 2,
        },
        meta,
      ),
    ).rejects.toThrow(/Validation Error \(count_of_rooms: can't be blank\)/);
    const throttle = p.ensureRatePlan(
      {
        propertyId: PROPERTY,
        roomTypeId: "rt",
        title: "x",
        currency: "EUR",
        sellMode: "per_room",
        options: [],
      },
      meta,
    );
    await expect(throttle).rejects.toBeInstanceOf(ThrottleError);
    await throttle.catch((e: ThrottleError) => expect(e.retryAfterMs).toBe(2000));
    await expect(p.getAdapterDescriptor("BookingCom", meta)).rejects.toBeInstanceOf(TransientError);
  });

  it("waits a minute when Channex says too much without saying until when (docs: rate-limits)", () => {
    const refused = () =>
      classify("restrictions.push", {
        status: 429,
        headers: {},
        body: { errors: { code: "http_too_many_requests", title: "Too Many Requests" } },
      });
    expect(refused).toThrow(ThrottleError);
    try {
      refused();
    } catch (e) {
      expect((e as ThrottleError).retryAfterMs).toBe(60_000);
    }
  });

  it("reads which nights an ari webhook reports, and only what changed (docs: webhook-collection)", () => {
    const [plan, room] = [
      "04c607e4-644d-45ea-ab1a-da920ee36e50",
      "27e24739-239c-4619-9c30-0dc390f5d7ac",
    ];
    expect(
      parseReportedAri(
        [
          // the documented example
          {
            availability: 5,
            booked: 7,
            date: "2021-12-02",
            rate_plan_id: plan,
            room_type_id: room,
            stop_sell: false,
          },
          { date: "2021-12-03", rate_plan_id: plan, rate: "11500", min_stay_arrival: 2 },
          { date: "2021-12-04", rate_plan_id: plan, rate: null, max_stay: 0 },
          { date: "not a date", rate_plan_id: plan, stop_sell: true },
        ],
        { [plan]: "JPY" },
      ),
    ).toEqual({
      availability: [{ roomTypeId: room, date: "2021-12-02", availability: 5 }],
      restrictions: [
        { ratePlanId: plan, date: "2021-12-02", stopSell: false },
        { ratePlanId: plan, date: "2021-12-03", rate: 11_500, minStayArrival: 2 },
        { ratePlanId: plan, date: "2021-12-04", maxStay: 0 },
      ],
    });
    // a body too long to keep: nobody can say what changed
    expect(parseReportedAri(undefined, {})).toBeNull();
    expect(parseReportedAri({ rate_plan_id: plan }, {})).toBeNull();
  });

  it("masks PANs defensively (INV-7)", () => {
    expect(maskPan("4111111111111111")).toBe("411111******1111");
    expect(maskPan("411111******1111")).toBe("411111******1111");
    expect(maskPan("1234")).toBe("****");
  });
});

describe("ChannexProvider contract: provisioning and adoption", () => {
  it("registers exactly one webhook per property with the secret header (PROV-4)", async () => {
    const { p, http } = provider();
    const r = await p.ensureWebhook(
      {
        propertyId: PROPERTY,
        callbackUrl: "https://pms.example/webhooks/channex/tok",
        eventMask: "*",
        secret: "s",
        sendData: true,
      },
      meta,
    );
    expect(r.id).toBe("8ab9e0a2-3f3c-4c2f-9d1b-6d2f0e7b1a11");
    expect(http.calls.find((c) => c.method === "POST")?.body).toMatchObject({
      webhook: {
        property_id: PROPERTY,
        callback_url: "https://pms.example/webhooks/channex/tok",
        event_mask: "*",
        headers: { "x-channex-webhook-secret": "s" },
        send_data: true,
      },
    });
  });
  it("imports a property with its room types and rate plans, paginating explicitly (Q7)", async () => {
    const { p, http } = provider();
    const imp = await p.importProperty({ id: PROPERTY }, meta);
    expect(imp.property).toEqual({
      id: PROPERTY,
      title: "Demo Hotel",
      currency: "GBP",
      timezone: "Europe/London",
      groupId: "3a1f0c5e-1111-4a3b-9c1d-000000000001",
      // the keys the property forms store
      address: { street: "12 Mercer Street", postcode: "WC2H 9QJ", city: "London", country: "GB" },
      limits: { days: 500, aheadDays: 365, noticeDays: 1, noticeUntil: 18, gapNights: 0 },
    });
    expect(imp.roomTypes).toEqual([
      {
        id: "994d1375-dbbd-4072-8724-b2ab32ce781b",
        title: "Standard Room",
        countOfRooms: 20,
        occAdults: 3,
        occChildren: 2,
        occInfants: 1,
      },
    ]);
    // the parent comes from /rate_plans/options; the list itself never carries it
    expect(imp.ratePlans.map((r) => [r.title, r.parentRatePlanId, r.follows])).toEqual([
      ["Best Available Rate", null, undefined],
      [
        "Non Refundable",
        "e2f6e0a1-2222-4b3c-8d1e-000000000002",
        { kind: "percent", direction: "decrease", value: 1000 },
      ],
    ]);
    expect(http.calls.some((c) => c.path === "/api/v1/rate_plans/options")).toBe(true);
    expect(
      http.calls.every(
        (c) =>
          c.method !== "GET" ||
          c.path.includes("/properties/") ||
          c.path.endsWith("/options") ||
          c.query?.["pagination[limit]"] === "100",
      ),
    ).toBe(true);
  });

  it("reads which nights the settings of a property keep closed", () => {
    const none = { days: 500, aheadDays: null, noticeDays: 0, noticeUntil: null, gapNights: 0 };
    expect(limitsOf({})).toEqual(none);
    expect(
      limitsOf({
        ...{ state_length: 730, cut_off_days: null, cut_off_time: null, max_day_advance: null },
      }),
    ).toEqual({ ...none, days: 730 });
    // days without a time, or a window of nothing, close no night
    expect(limitsOf({ cut_off_days: 2, max_day_advance: 0 })).toEqual(none);
    // the date changes at two in the morning: a line drawn before that belongs to the day before
    expect(limitsOf({ cut_off_time: "00:30:00", cut_off_days: 2 })).toEqual({
      ...none,
      noticeDays: 2,
    });
    expect(limitsOf({ cut_off_time: "12:00:00", cut_off_days: 0 })).toEqual({
      ...none,
      noticeUntil: 12,
    });
  });

  it("lets a rate plan stand on its own, with everything else about it left as it was", async () => {
    const { p, http } = provider();
    const plan = "e2f6e0a1-2222-4b3c-8d1e-000000000003";
    await p.detachRatePlan({ id: plan }, meta);
    const week = <T>(v: T) => Array.from({ length: 7 }, () => v);
    expect(http.calls.map((c) => [c.method, c.path])).toEqual([
      ["GET", `/api/v1/rate_plans/${plan}`],
      ["PUT", `/api/v1/rate_plans/${plan}`],
    ]);
    expect(http.calls[1]?.body).toEqual({
      rate_plan: {
        title: "Non Refundable",
        property_id: PROPERTY,
        room_type_id: "994d1375-dbbd-4072-8724-b2ab32ce781b",
        tax_set_id: "4adfa81f-af0a-4b39-834f-1336ab065c08",
        currency: "GBP",
        sell_mode: "per_room",
        rate_mode: "manual",
        meal_type: "none",
        auto_rate_settings: null,
        children_fee: "0.00",
        infant_fee: "0.00",
        max_stay: week(0),
        min_stay_arrival: week(1),
        min_stay_through: week(1),
        closed_to_arrival: week(false),
        closed_to_departure: week(false),
        stop_sell: week(false),
        options: [{ occupancy: 3, is_primary: true, rate: 0 }],
        inherit_rate: false,
        inherit_closed_to_arrival: false,
        inherit_closed_to_departure: false,
        inherit_stop_sell: false,
        inherit_min_stay_arrival: false,
        inherit_min_stay_through: false,
        inherit_max_stay: false,
        inherit_max_sell: false,
        inherit_max_availability: false,
        inherit_availability_offset: false,
      },
    });
  });

  it("creates a property with the whole address, postcode included: channels ask for it later", async () => {
    const { p, http } = provider();
    const ref = await p.ensureProperty(
      {
        title: "Chiado Loft",
        currency: "EUR",
        timezone: "Europe/Lisbon",
        // the keys the property forms store
        address: { street: "Rua do Duque 21", postcode: "1200-159", city: "Lisbon", country: "PT" },
        settings: { state_length: 730 },
      },
      meta,
    );
    expect(ref).toEqual({ id: "5c4f0f2e-9d2b-4f0e-8f6b-0c1d2e3f4a5b" });
    // it does not look for one of that name: such a property is somebody else's (PROV-3)
    expect(http.calls).toHaveLength(1);
    expect(http.calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/properties",
      body: {
        property: {
          title: "Chiado Loft",
          currency: "EUR",
          timezone: "Europe/Lisbon",
          address: "Rua do Duque 21",
          zip_code: "1200-159",
          city: "Lisbon",
          country: "PT",
          settings: { state_length: 730 },
        },
      },
    });
  });

  it("takes up what a lost answer left behind: this name, no rooms, and nobody's (PROV-3)", async () => {
    const spec = { title: "Chiado Loft", currency: "EUR", timezone: "Europe/Lisbon" };
    const [theirs, left] = [
      "11111111-aaaa-4aaa-8aaa-000000000001",
      "22222222-bbbb-4bbb-8bbb-000000000002",
    ];
    const resume = async (over: Partial<PropertySpec>, taken: string[]) => {
      const { p, http } = provider();
      const isFree = async (id: string) => !taken.includes(id);
      const ref = await p.ensureProperty({ ...spec, ...over, isFree }, meta);
      return { id: ref.id, calls: http.calls };
    };
    const found = await resume({}, [theirs]);
    expect(found.id).toBe(left);
    expect(found.calls.map((c) => [c.method, c.path, c.query?.["filter[title]"]])).toEqual([
      ["GET", "/api/v1/properties", "Chiado Loft"],
      ["GET", "/api/v1/room_types", undefined],
    ]);
    // all of that name belong to somebody, or are in another currency: a new one
    const made = "5c4f0f2e-9d2b-4f0e-8f6b-0c1d2e3f4a5b";
    expect((await resume({}, [theirs, left])).id).toBe(made);
    expect((await resume({ currency: "GBP" }, [])).id).toBe(made);
  });

  it("leaves alone one of that name that has rooms: it was set up by somebody", async () => {
    const rooms = [...fixtures.keys()].find((k) => /room_types\?.*22222222/.test(k))!;
    const fx = structuredClone(fixtures.get(rooms)!);
    fx.response.body = { data: [{ id: "rt", attributes: {} }], meta: { total: 1 } };
    const p = new ChannexProvider(new ReplayTransport(new Map([...fixtures, [rooms, fx]])));
    const ref = await p.ensureProperty(
      {
        ...{ title: "Chiado Loft", currency: "EUR", timezone: "Europe/Lisbon" },
        isFree: async (id) => id.startsWith("2222"),
      },
      meta,
    );
    expect(ref.id).toBe("5c4f0f2e-9d2b-4f0e-8f6b-0c1d2e3f4a5b");
  });

  it("creates a derived plan with every inherit flag off and matches an existing plan by any of its titles", async () => {
    const { p, http } = provider();
    // "Non Refundable" exists on the property under that very title: adopted, not created
    const found = await p.ensureRatePlan(
      {
        propertyId: PROPERTY,
        roomTypeId: "994d1375-dbbd-4072-8724-b2ab32ce781b",
        title: "Non Refundable · Standard Room",
        alsoKnownAs: ["Non Refundable"],
        currency: "GBP",
        sellMode: "per_room",
        options: [{ occupancy: 3, isPrimary: true, rate: 0 }],
      },
      meta,
    );
    expect(found).toEqual({ id: "e2f6e0a1-2222-4b3c-8d1e-000000000003" });
    expect(http.calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("ChannexProvider channel screen (docs fixtures)", () => {
  it("asks for a one-time token for the property and returns it", async () => {
    const { p, http } = provider();
    const r = await p.createChannelSession(PROPERTY, meta);
    expect(r).toEqual({ token: "example-one-time-token" });
    expect(http.calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/auth/one_time_token",
      body: { one_time_token: { property_id: PROPERTY } },
    });
  });

  it("creates a Booking.com connection the way the docs describe: group_id from the property, mappings under rate_plans", async () => {
    const { p, http } = provider();
    const ref = await p.createChannel(
      {
        adapterCode: "BookingCom",
        propertyId: PROPERTY,
        settings: { hotel_id: "5868189" },
        mappings: [
          {
            ratePlanId: "a35f1fd4-63c6-4fbc-8fbe-359869bd9958",
            roomCode: "586818903",
            rateCode: "16385046",
            occupancy: 2,
            pricingType: "Standard",
            primaryOcc: true,
            readonly: false,
            markupBps: 1500,
          },
        ],
      },
      meta,
    );
    expect(ref).toEqual({ id: "ca4ac55f-3be1-4039-9542-21e8285ffbf9" });
    // the group is read from the property first, then the channel is created
    expect(http.calls[0]).toMatchObject({ method: "GET", path: `/api/v1/properties/${PROPERTY}` });
    expect(http.calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/channels",
      body: {
        channel: {
          channel: "BookingCom",
          group_id: "3a1f0c5e-1111-4a3b-9c1d-000000000001",
          properties: [PROPERTY],
          settings: { hotel_id: "5868189" },
          rate_plans: [
            {
              rate_plan_id: "a35f1fd4-63c6-4fbc-8fbe-359869bd9958",
              settings: {
                room_type_code: "586818903",
                rate_plan_code: "16385046",
                occupancy: 2,
                pricing_type: "Standard",
                primary_occ: true,
                readonly: false,
                derived_option: { rate: [["increase_by_percent", "15.00"]] },
              },
            },
          ],
        },
      },
    });
    expect(
      (http.calls[1]?.body as { channel: Record<string, unknown> }).channel,
    ).not.toHaveProperty("mappings");
  });

  it("reads readiness from check_readiness and the switch from the channel: a fresh channel is ready but inactive (CH-4)", async () => {
    const { p, http } = provider();
    const r = await p.checkReadiness({ id: "7c0e2b1a-0000-4000-8000-000000000001" }, meta);
    expect(http.calls.map((c) => [c.method, c.path])).toEqual([
      ["POST", "/api/v1/channels/7c0e2b1a-0000-4000-8000-000000000001/check_readiness"],
      ["GET", "/api/v1/channels/7c0e2b1a-0000-4000-8000-000000000001"],
    ]);
    // an inactive connection carries the date Channex will delete it (docs: Channel API)
    expect(r).toEqual({
      ready: true,
      issues: [],
      inactive: true,
      expectedRemovalDate: "2026-10-17",
    });
    // a connection without mappings is not ready, and says so in the docs' entity/relation/code terms
    const gap = await p.checkReadiness({ id: "7c0e2b1a-0000-4000-8000-000000000002" }, meta);
    expect(gap).toEqual({ ready: false, issues: ["Channel Mapping: required"], inactive: true });
  });

  it("knows which channels hand over the reservations they already have, and asks for all of them (CH-11)", async () => {
    const { p, http } = provider();
    const channel = "ca4ac55f-3be1-4039-9542-21e8285ffbf9";
    expect(await p.checkReadiness({ id: channel }, meta)).toMatchObject({
      ready: true,
      handsOverReservations: true,
    });
    // the action is named by the connection itself: one that lists none has none
    expect(
      await p.checkReadiness({ id: "7c0e2b1a-0000-4000-8000-000000000001" }, meta),
    ).not.toHaveProperty("handsOverReservations");
    await p.loadFutureReservations({ id: channel }, meta);
    expect(http.calls.at(-1)).toMatchObject({
      method: "POST",
      path: `/api/v1/channels/${channel}/execute/load_future_reservations`,
      body: {},
    });
  });

  it("test_connection: a 200 with success false is a failed test (docs, recorded on staging)", async () => {
    const { p } = provider();
    const r = await p.testConnection(
      { adapterCode: "BookingCom", propertyId: PROPERTY, settings: { hotel_id: "1" } },
      meta,
    );
    expect(r).toEqual({ ok: false, message: "The channel rejected the settings" });
    expect(parseTestResult({ data: { success: true, errors: null } })).toEqual({
      ok: true,
      message: "ok",
    });
    expect(
      parseTestResult({ data: { success: false, errors: ["bad login", "bad password"] } }),
    ).toEqual({
      ok: false,
      message: "bad login; bad password",
    });
  });

  it("puts a markup on one mapping and sends every other back as it was read", async () => {
    const { p, http } = provider();
    const CH = "5b0f6c1e-7d2a-4f83-9c55-1e8a4d3b2f60";
    const mine = { ratePlanId: "a35f1fd4-63c6-4fbc-8fbe-359869bd9958", listingId: "12345678" };
    const after = await p.setMarkup({ id: CH }, [{ ...mine, bps: 1770 }], meta);
    expect(after.map((m) => [m.listingId, m.markupBps])).toEqual([
      ["12345678", 1770],
      ["87654321", 1500],
    ]);
    expect(http.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(http.calls[1]).toMatchObject({ path: `/api/v1/channels/${CH}` });
    // no `settings` of the connection and no `properties`: what is left out is kept
    expect(http.calls[1]?.body).toEqual({
      channel: {
        channel: "AirBNB",
        rate_plans: [
          {
            rate_plan_id: mine.ratePlanId,
            settings: {
              listing_id: "12345678",
              published: true,
              availability_rule: { default_min_nights: 2 },
              derived_option: { rate: [["increase_by_percent", "17.70"]] },
            },
          },
          {
            rate_plan_id: "2a0c416b-d8e6-4950-b52e-e7821030fd9d",
            settings: {
              listing_id: 87654321,
              published: true,
              derived_option: { rate: [["increase_by_percent", "15.00"]] },
            },
          },
        ],
      },
    });
  });

  it("takes a markup off with an empty rule, and asks for nothing when nothing changes", async () => {
    const { p, http } = provider();
    const CH = "5b0f6c1e-7d2a-4f83-9c55-1e8a4d3b2f60";
    const other = { ratePlanId: "2a0c416b-d8e6-4950-b52e-e7821030fd9d", listingId: "87654321" };
    await p.setMarkup({ id: CH }, [{ ...other, bps: 1500 }], meta);
    expect(http.calls.map((c) => c.method)).toEqual(["GET"]);
    await p.setMarkup({ id: CH }, [{ ...other, bps: 0 }], meta);
    const sent = http.calls[2]?.body as {
      channel: { rate_plans: Array<{ settings: Record<string, unknown> }> };
    };
    expect(sent.channel.rate_plans[1]?.settings).toEqual({
      listing_id: 87654321,
      published: true,
      derived_option: {},
    });
  });

  it("replaces the mapping set with PUT /channels/{id} and deletes a connection with DELETE", async () => {
    const { p, http } = provider();
    const CH = "7c0e2b1a-0000-4000-8000-000000000001";
    await p.updateChannel(
      { id: CH },
      {
        adapterCode: "BookingCom",
        mappings: [
          {
            ratePlanId: "a35f1fd4-63c6-4fbc-8fbe-359869bd9958",
            roomCode: "586818903",
            rateCode: "16385046",
            occupancy: 2,
            pricingType: "Standard",
            primaryOcc: true,
            readonly: false,
            markupBps: 1500,
          },
        ],
      },
      meta,
    );
    expect(http.calls[0]).toMatchObject({
      method: "PUT",
      path: `/api/v1/channels/${CH}`,
      body: {
        channel: {
          channel: "BookingCom",
          rate_plans: [
            {
              rate_plan_id: "a35f1fd4-63c6-4fbc-8fbe-359869bd9958",
              settings: {
                room_type_code: "586818903",
                rate_plan_code: "16385046",
                occupancy: 2,
                pricing_type: "Standard",
                primary_occ: true,
                readonly: false,
                derived_option: { rate: [["increase_by_percent", "15.00"]] },
              },
            },
          ],
        },
      },
    });
    expect((http.calls[0]?.body as { channel: object }).channel).not.toHaveProperty("settings");
    await p.deleteChannel({ id: CH }, meta);
    expect(http.calls[1]).toMatchObject({ method: "DELETE", path: `/api/v1/channels/${CH}` });
  });

  it("deletes a property with everything that is still connected to it", async () => {
    const { p, http } = provider();
    await p.deleteProperty({ id: PROPERTY }, meta);
    expect(http.calls).toHaveLength(1);
    expect(http.calls[0]).toMatchObject({
      method: "DELETE",
      path: `/api/v1/properties/${PROPERTY}`,
      // refused without it as long as one channel is connected
      query: { force: "true" },
    });
    expect(http.calls[0]?.body).toBeUndefined();
  });

  it("updates a property's settings with PUT /properties/{id} (state_length to our horizon)", async () => {
    const { p, http } = provider();
    await p.updatePropertySettings({ id: PROPERTY }, { state_length: 730 }, meta);
    // read first, then PUT the whole settings object with the change merged in
    expect(http.calls[0]).toMatchObject({ method: "GET", path: `/api/v1/properties/${PROPERTY}` });
    expect(http.calls[1]).toMatchObject({
      method: "PUT",
      path: `/api/v1/properties/${PROPERTY}`,
      body: {
        property: { settings: { min_stay_type: "both", state_length: 730, cut_off_days: 1 } },
      },
    });
  });

  it("lists the property's channel connections with their mappings", async () => {
    const { p } = provider();
    const rows = await p.listChannels(PROPERTY, meta);
    expect(rows).toEqual([
      {
        id: "3d5a8f2e-1c4b-4a0e-9f7d-2b6c8e1a5d90",
        adapterCode: "AirBNB",
        title: "Airbnb · Ribeira Loft",
        isActive: true,
        mappings: [
          {
            id: "8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
            ratePlanId: "rp-remote-1",
            roomCode: "12345",
            rateCode: "12345-STD",
            occupancy: 2,
            markupBps: 0,
          },
        ],
      },
    ]);
  });
});

describe("ChannexProvider Airbnb through Channex (docs fixtures)", () => {
  const CHANNEL = "3d5a8f2e-1c4b-4a0e-9f7d-2b6c8e1a5d90";

  it("asks Channex for Airbnb's authorisation link with our callback and token", async () => {
    const { p, http } = provider();
    const r = await p.createAirbnbConnectionLink(
      {
        propertyIds: [PROPERTY],
        redirectUri: "https://app.example/cb",
        failureRedirectUri: "https://app.example/cb?failed=1",
        token: "tok",
        title: "Airbnb",
      },
      meta,
    );
    expect(r.url).toMatch(/^https:\/\/www\.airbnb\.com\/oauth2\/auth/);
    expect(http.calls[0]).toMatchObject({ method: "GET", path: `/api/v1/properties/${PROPERTY}` });
    expect(http.calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/meta/airbnb/connection_link",
      body: {
        connection_link: {
          group_id: "3a1f0c5e-1111-4a3b-9c1d-000000000001",
          properties: [PROPERTY],
          redirect_uri: "https://app.example/cb",
          failure_redirect_uri: "https://app.example/cb?failed=1",
          token: "tok",
          title: "Airbnb",
          settings: { min_stay_type: "Arrival", booking_amount_settings: "Payout Amount" },
        },
      },
    });
  });

  it("lists the host's listings, maps one to a rate plan and starts the reservation import", async () => {
    const { p, http } = provider();
    const listings = await p.listChannelListings({ id: CHANNEL }, meta);
    expect(listings).toEqual([
      {
        id: "12345678",
        title: "Cozy Studio in Paris",
        type: "Entire home/apt",
        city: "Paris",
        countryCode: "FR",
        occupancies: [1, 2, 3, 4],
        qualityStatus: "excellent",
      },
    ]);
    const m = await p.mapListing(
      { id: CHANNEL },
      { ratePlanId: "rp-remote-1", listingId: "12345678" },
      meta,
    );
    expect(m).toEqual({ id: "8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e" });
    expect(http.calls[1]?.body).toEqual({
      mapping: { rate_plan_id: "rp-remote-1", settings: { listing_id: "12345678" } },
    });
    await p.mapListing(
      { id: CHANNEL },
      { ratePlanId: "rp-remote-1", listingId: "12345678", markupBps: 1550 },
      meta,
    );
    expect(http.calls[2]?.body).toEqual({
      mapping: {
        rate_plan_id: "rp-remote-1",
        settings: {
          listing_id: "12345678",
          derived_option: { rate: [["increase_by_percent", "15.50"]] },
        },
      },
    });
    await p.loadFutureReservations({ id: CHANNEL }, meta, "12345678");
    expect(http.calls[3]).toMatchObject({
      method: "POST",
      path: `/api/v1/channels/${CHANNEL}/execute/load_future_reservations`,
      body: { listing_id: "12345678" },
    });
    const details = await p.getChannelListingDetails({ id: CHANNEL }, "12345678", meta);
    expect(details).toMatchObject({
      id: "12345678",
      title: "Cozy Studio in Paris",
      summary: "A quiet studio near the Canal Saint-Martin.",
      city: "Paris",
      countryCode: "FR",
      capacity: 4,
      bedrooms: 1,
      photos: [
        "https://a0.muscache.com/im/pictures/1.jpg",
        "https://a0.muscache.com/im/pictures/2.jpg",
      ],
      amenities: ["Wifi", "Kitchen"],
      limits: { aheadDays: 365, noticeDays: 1, noticeUntil: null, gapNights: 1 },
    });
    const cal = await p.getChannelListingCalendar(
      { id: CHANNEL },
      "12345678",
      { from: "2026-10-01", to: "2026-10-03" },
      meta,
    );
    expect(cal.currency).toBe("EUR");
    expect(cal.days.map((d) => [d.date, d.available, d.price, d.minNights])).toEqual([
      ["2026-10-01", true, 140, 2],
      ["2026-10-02", false, 140, 2],
      ["2026-10-03", true, 160, 2],
    ]);
    await p.removeMapping({ id: CHANNEL }, "8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e", meta);
    expect(http.calls[6]).toMatchObject({
      method: "DELETE",
      path: `/api/v1/channels/${CHANNEL}/mappings/8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e`,
    });
  });

  it("reads what a listing charges on Airbnb and changes it, leaving what we do not manage", async () => {
    const { p, http } = provider();
    const { pricing } = await p.getChannelListingDetails({ id: CHANNEL }, "12345678", meta);
    expect(pricing).toEqual({
      currency: "EUR",
      defaultDailyPrice: 140,
      weekendPrice: 160,
      guestsIncluded: 2,
      pricePerExtraPerson: 10,
      fees: [
        {
          type: "PASS_THROUGH_CLEANING_FEE",
          amountType: "flat",
          amount: 40,
          charge: "PER_GROUP",
          period: "PER_BOOKING",
          offline: false,
        },
        {
          type: "PASS_THROUGH_ELECTRICITY_FEE",
          amountType: "flat",
          amount: 1,
          charge: "PER_GROUP",
          period: "PER_BOOKING",
          offline: true,
          unit: "PER_KILOWATT_HOUR",
        },
      ],
      rules: [{ type: "STAYED_AT_LEAST_X_DAYS", percent: 10, days: 7 }],
      taxes: [
        {
          tax_type: "pass_through_tourist_tax",
          amount: 2,
          amount_type: "flat_per_guest_per_night",
          attestation: true,
          no_business_tax_id_declaration: true,
          no_tot_registration_id_declaration: true,
        },
      ],
    });
    const next = {
      ...pricing!,
      guestsIncluded: 4,
      pricePerExtraPerson: 12,
      fees: [{ ...pricing!.fees[0]!, amount: 60 }, pricing!.fees[1]!],
      rules: [{ type: "STAYED_AT_LEAST_X_DAYS" as const, percent: 12.5, days: 7 }],
    };
    const after = await p.setListingPricing(
      { id: CHANNEL },
      "8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
      next,
      meta,
    );
    expect(http.calls[1]).toMatchObject({
      method: "PUT",
      path: `/api/v1/channels/${CHANNEL}/mappings/8a1c2e3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e/pricing_settings`,
    });
    // every required key of Mappings.PricingSettingsInput, and the fees that are not ours as they came
    expect(http.calls[1]?.body).toEqual({
      pricing_settings: {
        currency: "EUR",
        default_daily_price: 140,
        weekend_price: 160,
        guests_included: 4,
        price_per_extra_person: 12,
        pass_through_taxes: pricing!.taxes,
        standard_fees: [
          {
            fee_type: "PASS_THROUGH_CLEANING_FEE",
            amount_type: "flat",
            amount: 60,
            charge_type: "PER_GROUP",
            charge_period: "PER_BOOKING",
            offline: false,
          },
          {
            fee_type: "PASS_THROUGH_ELECTRICITY_FEE",
            amount_type: "flat",
            amount: 1,
            charge_type: "PER_GROUP",
            charge_period: "PER_BOOKING",
            offline: true,
            fee_unit_type: "PER_KILOWATT_HOUR",
          },
        ],
        default_pricing_rules: [
          { rule_type: "STAYED_AT_LEAST_X_DAYS", price_change: 12.5, threshold_one: 7 },
        ],
      },
    });
    expect(after).toMatchObject({ guestsIncluded: 4, pricePerExtraPerson: 12 });
    expect(after.fees).toHaveLength(1);
  });

  it("reads a thread's conversation from its own collection, oldest first", async () => {
    const { p, http } = provider();
    const page = await p.listThreads({ propertyId: PROPERTY }, meta);
    expect(page.threads).toHaveLength(2);
    const t = page.threads[0]!;
    // Channex titles an Airbnb thread with the guest's name and inlines no messages
    expect(t).toMatchObject({ guestName: "Alex", provider: "AirBNB", kind: "inquiry" });
    expect(http.calls[1]?.path).toBe(
      "/api/v1/message_threads/b77ae4d8-5bd8-49ec-974f-d706f1e3910a/messages",
    );
    expect(t.messages.map((m) => [m.direction, m.authorType, m.body])).toEqual([
      ["inbound", "guest", "Is early check-in possible?"],
      ["outbound", "staff", "Hi there"],
    ]);
    // an attachment is a relative link, completed with the environment's base (docs: Messages Collection)
    expect(t.messages[0]?.attachments).toEqual([
      {
        id: "attachments/2f1c3e4d-0000-4000-8000-0000000000aa/plan.pdf",
        filename: "plan.pdf",
        contentType: "application/pdf",
        url: "https://app.channex.io/api/v1/attachments/2f1c3e4d-0000-4000-8000-0000000000aa/plan.pdf",
      },
    ]);
    // the booking is a relationship of the thread, not an attribute
    expect(page.threads[1]).toMatchObject({
      guestName: "Sam",
      kind: "booking",
      bookingId: "4d8240fd-d709-454b-a866-08bca2a5a909",
    });
  });

  it("a card number typed into a message never gets past this point (PCI-1)", async () => {
    const [key, said] = [...fixtures].find(([k]) => k.includes("b77ae4d8") && /messages/.test(k))!;
    const typed = structuredClone(said);
    const { data } = typed.response.body as { data: Array<{ attributes: { message: string } }> };
    data[1]!.attributes.message = "Take it from 4111 1111 1111 1111, ring +351 911 222 333";
    const p = new ChannexProvider(new ReplayTransport(new Map([...fixtures, [key, typed]])));
    const page = await p.listThreads({ propertyId: PROPERTY }, meta);
    expect(page.threads[0]!.messages[0]!.body).toBe(
      "Take it from **** 1111, ring +351 911 222 333",
    );
  });

  it("sends text and attachments as separate messages, uploads through /attachments", async () => {
    const { p, http } = provider();
    const up = await p.uploadAttachment(
      {
        threadId: THREAD,
        filename: "plan.pdf",
        contentType: "application/pdf",
        bytes: new TextEncoder().encode("%PDF-1.4"),
      },
      meta,
    );
    expect(up.id).toBe("c40a00f9-d3d3-4809-8d46-adc378c95f20");
    expect(http.calls[0]).toMatchObject({ method: "POST", path: "/api/v1/attachments" });
    expect(http.calls[0]?.body).toEqual({
      attachment: { file: "JVBERi0xLjQ=", file_name: "plan.pdf", file_type: "application/pdf" },
    });
    await p.sendMessage(
      { threadId: THREAD, body: "Check-in is from 15:00.", attachmentIds: [up.id] },
      meta,
    );
    // one message per part: the text, then the attachment on its own (docs: Send attachment)
    expect(http.calls.slice(1).map((c) => c.body)).toEqual([
      { message: { message: "Check-in is from 15:00." } },
      { message: { attachment_id: "c40a00f9-d3d3-4809-8d46-adc378c95f20" } },
    ]);
  });

  it("reads the file behind a message's link, and nothing that lies elsewhere (MSG-30)", async () => {
    const { p, http } = provider();
    const page = await p.listThreads({ propertyId: PROPERTY }, meta);
    const [plan] = page.threads[0]!.messages[0]!.attachments!;
    http.calls.length = 0;
    const file = await p.downloadAttachment({ id: plan!.id }, meta);
    expect(new TextDecoder().decode(file.bytes)).toBe("%PDF-1.4");
    expect(file.contentType).toBe("application/pdf");
    expect(http.calls).toEqual([
      expect.objectContaining({
        method: "GET",
        path: "/api/v1/attachments/2f1c3e4d-0000-4000-8000-0000000000aa/plan.pdf",
        file: true,
      }),
    ]);
    // our key goes along with the call: a link to anybody else is not followed
    http.calls.length = 0;
    for (const id of [
      "https://files.example.com/a.jpg",
      "http://app.channex.io/api/v1/a.jpg",
      "https://app.channex.io@files.example.com/api/v1/a.jpg",
      "//files.example.com/../../a.jpg",
    ])
      await expect(p.downloadAttachment({ id }, meta), id).rejects.toThrow(/leads away/);
    expect(http.calls).toEqual([]);
  });

  it("a file may be called anything", async () => {
    const [key, said] = [...fixtures].find(([k]) => k.includes("b77ae4d8") && /messages/.test(k))!;
    const sent = structuredClone(said);
    const { data } = sent.response.body as { data: Array<{ attributes: Record<string, unknown> }> };
    data[1]!.attributes.attachments = [
      "attachments/1/100%.jpg",
      "attachments/2/fuite%20d%E2%80%99eau.png?x=1",
      "https://files.example.com/photo.webp",
      "attachments/3/",
    ];
    const p = new ChannexProvider(new ReplayTransport(new Map([...fixtures, [key, sent]])));
    const page = await p.listThreads({ propertyId: PROPERTY }, meta);
    expect(
      page.threads[0]!.messages[0]!.attachments!.map((a) => [a.filename, a.contentType, a.url]),
    ).toEqual([
      ["100%.jpg", "image/jpeg", "https://app.channex.io/api/v1/attachments/1/100%.jpg"],
      [
        "fuite d’eau.png",
        "image/png",
        "https://app.channex.io/api/v1/attachments/2/fuite%20d%E2%80%99eau.png?x=1",
      ],
      ["photo.webp", "image/webp", "https://files.example.com/photo.webp"],
      ["3", "application/octet-stream", "https://app.channex.io/api/v1/attachments/3/"],
    ]);
  });

  it("closes a thread with no payload and marks Booking.com 'no reply needed' on its own endpoint", async () => {
    const { p, http } = provider();
    await p.closeThread({ id: THREAD }, "resolved", meta);
    await p.closeThread({ id: THREAD }, "no_reply_needed", meta);
    expect(http.calls.map((c) => [c.path, c.body])).toEqual([
      [`/api/v1/message_threads/${THREAD}/close`, undefined],
      [`/api/v1/message_threads/${THREAD}/no_reply_needed`, undefined],
    ]);
  });

  it("reads reviews with the guest's date, the stay, the reply window and Airbnb's hidden flag", async () => {
    const { p, http } = provider();
    const page = await p.listReviews({ propertyId: PROPERTY }, meta);
    expect(page.reviews).toHaveLength(2);
    expect(page.reviews[0]).toMatchObject({
      ota: "AirBNB",
      rating: 10,
      receivedAt: "2026-06-06T04:22:57.510000",
      insertedAt: "2026-09-08T21:37:06.705728",
      updatedAt: "2026-09-09T10:00:00.000000",
      otaReservationCode: "HMJSQQKHQ4",
      canRespond: false,
      replyExpiresAt: "2026-07-06T04:22:57.510000",
      hidden: false,
      // a reply the OTA refused after we sent it (docs: reply_error, updated_review)
      response: "Thank you!",
      replyState: "failed",
      replyError: "Airbnb rejected the reply: window closed",
    });
    expect(page.reviews[1]?.replyState).toBeUndefined();
    // the list is read page by page (the fixture holds one) and filtered on updated_at when a cursor is given
    const { p: p2, http: http2 } = provider();
    await expect(
      p2.listReviews({ propertyId: PROPERTY, since: "2026-09-01T00:00:00Z" }, meta),
    ).rejects.toThrow(/No fixture .*updated_at/);
    expect(http2.calls[0]?.query).toMatchObject({
      "filter[updated_at][gte]": "2026-09-01T00:00:00Z",
    });
    expect(page.reviews[0]?.bookingId).toBeUndefined();
    expect(page.reviews[1]).toMatchObject({
      bookingId: "203f359b-08d6-4e5c-b64c-1aa67cfb775d",
      guestName: "Guest Name",
      canRespond: true,
      hidden: true,
    });
    await p.respondToReview({ id: "5d9aa0d9-a888-46b5-bde8-13cc7a15161c" }, "Thank you!", meta);
    expect(http.calls[1]?.body).toEqual({ reply: { reply: "Thank you!" } });
    await p.reviewGuest(
      { id: "5d9aa0d9-a888-46b5-bde8-13cc7a15161c" },
      {
        scores: [
          { category: "cleanliness", rating: 5 },
          { category: "respect_house_rules", rating: 5 },
          { category: "communication", rating: 4 },
        ],
        publicReview: "Lovely guests.",
        isRecommended: true,
        tags: ["host_review_guest_positive_neat_and_tidy"],
      },
      meta,
    );
    expect(http.calls[2]?.path).toBe(
      "/api/v1/reviews/5d9aa0d9-a888-46b5-bde8-13cc7a15161c/guest_review",
    );
    expect(http.calls[2]?.body).toEqual({
      review: {
        scores: [
          { category: "cleanliness", rating: 5 },
          { category: "respect_house_rules", rating: 5 },
          { category: "communication", rating: 4 },
        ],
        public_review: "Lovely guests.",
        private_review: "",
        is_reviewee_recommended: true,
        tags: ["host_review_guest_positive_neat_and_tidy"],
      },
    });
  });

  it("reads Airbnb booking requests from the live feed and answers them on /resolve", async () => {
    const { p, http } = provider();
    const page = await p.listLiveFeed({ propertyId: PROPERTY }, meta);
    // message and review events are not requests
    expect(page.events.map((e) => e.kind)).toEqual([
      "inquiry",
      "reservation_request",
      "alteration_request",
    ]);
    expect(page.events[0]).toMatchObject({
      threadId: "b77ae4d8-5bd8-49ec-974f-d706f1e3910a",
      resolved: false,
      status: "active",
      details: {
        checkIn: "2026-10-02",
        checkOut: "2026-10-05",
        nights: 3,
        guests: 2,
        currency: "EUR",
        payoutText: "210.00",
        guestName: "Alex",
        respondBy: "2026-09-13T10:48:10.000Z",
      },
    });
    // a reservation request carries the stay as a booking revision (`bms`)
    expect(page.events[1]).toMatchObject({
      details: { checkIn: "2026-11-03", checkOut: "2026-11-06", guests: 3, guestName: "Dana Ruiz" },
    });
    // an alteration names the booking it alters and may already be decided on Airbnb
    expect(page.events[2]).toMatchObject({
      bookingId: "c1620561-4a91-4a0a-8c22-7882095e3525",
      resolved: true,
      resolution: "accept",
    });
    const done = await p.resolveLiveFeedEvent(
      { id: "9a52c05b-ea75-4fad-aaab-21741c3be253" },
      { kind: "reservation_request", accept: true },
      meta,
    );
    expect(http.calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/live_feed/9a52c05b-ea75-4fad-aaab-21741c3be253/resolve",
      body: { resolution: { accept: true } },
    });
    expect(done).toMatchObject({ resolved: true, resolution: "accepted" });
  });
});
