import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FakeClock } from "../shared/clock.js";
import type {
  BookingRevisionPayload,
  ConnectivityProvider,
  RemoteBooking,
  UnreadableRevision,
} from "../connectivity/port.js";
import { ValidationError } from "../connectivity/errors.js";
import { DateRange } from "../shared/date-range.js";
import { LocalDate } from "../shared/local-date.js";
import { ACK_SETTLES_MS, ackSweep, ingestProperty, takeInMissing } from "./ingest.js";
import { MemoryBookingRepository } from "./memory-repo.js";
import type { BookingRepository } from "./ports.js";
import { diffProjection, projectRevision } from "./projection.js";
import type { BookingProjection } from "./types.js";

function rev(over: Partial<BookingRevisionPayload> = {}): BookingRevisionPayload {
  return {
    revisionId: over.revisionId ?? "r1",
    bookingId: over.bookingId ?? "b1",
    systemId: over.systemId ?? "1001",
    propertyId: "p",
    status: over.status ?? "new",
    arrivalDate: "2026-10-01",
    departureDate: "2026-10-03",
    currency: "EUR",
    amount: 20000,
    otaName: "Booking.com",
    otaReservationCode: "X",
    insertedAt: over.insertedAt ?? "2026-09-01T10:00:00Z",
    rooms: over.rooms ?? [
      {
        roomTypeId: "rt",
        ratePlanId: "rp",
        checkinDate: "2026-10-01",
        checkoutDate: "2026-10-03",
        days: { "2026-10-01": 10000, "2026-10-02": 10000 },
        occupancy: { adults: 2, children: 0, infants: 0 },
        guests: [],
      },
    ],
    customer: { name: "A", surname: "B" },
    services: [],
    taxes: [],
    raw: {},
    ...over,
  };
}

function harness(feed: BookingRevisionPayload[][], opts: { failAckOnce?: boolean } = {}) {
  const repo = new MemoryBookingRepository();
  const clock = new FakeClock("2026-09-01T10:05:00Z");
  const acked: string[] = [];
  let pages = [...feed];
  let ackCalls = 0;
  const provider = {
    listBookingRevisions: async () => {
      const page = pages.shift() ?? [];
      return { revisions: page.filter((r) => !acked.includes(r.revisionId)) };
    },
    ackBookingRevisions: async (ids: string[]) => {
      ackCalls += 1;
      if (opts.failAckOnce && ackCalls === 1) throw new ValidationError("ack failed");
      acked.push(...ids);
    },
  } as unknown as ConnectivityProvider;
  const alerts = { unmapped: [] as string[], lagging: [] as string[] };
  const deps = {
    provider,
    repo,
    clock,
    orgId: "org",
    alerts: {
      unmappedBooking: async (i: { bookingId: string }) => {
        alerts.unmapped.push(i.bookingId);
      },
      ackLagging: async (i: { revisionId: string }) => {
        alerts.lagging.push(i.revisionId);
      },
    },
  };
  return {
    repo,
    clock,
    acked,
    deps,
    alerts,
    setPages: (p: BookingRevisionPayload[][]) => {
      pages = p;
    },
  };
}
const meta = { dedupeKey: "k", requestId: "r" };

describe("ingestProperty", () => {
  it("applies a new revision, emits the diff event, then acks", async () => {
    const { repo, acked, deps } = harness([[rev()]]);
    const s = await ingestProperty(deps, "p", meta);
    expect(s).toMatchObject({ seen: 1, applied: 1, acked: 1 });
    expect(acked).toEqual(["r1"]);
    expect(repo.projections.get("b1")?.status).toBe("new");
    expect(repo.events[0]).toMatchObject({
      type: "booking.revision_applied",
      dedupeKey: "booking.revision_applied:1001",
    });
    const diff = (repo.events[0]!.payload as { diff: { nightsAdded: unknown[] } }).diff;
    expect(diff.nightsAdded).toHaveLength(2);
  });

  it("duplicate deliveries are no-ops and unacked duplicates are re-acked (BK-2)", async () => {
    const { repo, acked, deps, setPages } = harness([[rev()]], { failAckOnce: true });
    const first = await ingestProperty(deps, "p", meta);
    expect(first).toMatchObject({ applied: 1, ackFailures: 1 });
    expect(repo.projections.size).toBe(1);
    setPages([[rev()]]);
    const second = await ingestProperty(deps, "p", meta);
    expect(second).toMatchObject({ applied: 0, reacked: 1, acked: 1 });
    expect(acked).toEqual(["r1"]);
    // a webhook-triggered re-pull that serves an already-acked revision (Channex retries are normal traffic)
    acked.length = 0;
    setPages([[rev()]]);
    expect((await ingestProperty(deps, "p", meta)).duplicates).toBe(1);
  });

  it("out-of-order revisions keep history without regressing the projection (BK-5)", async () => {
    const modified = rev({
      revisionId: "r2",
      systemId: "1002",
      status: "modified",
      insertedAt: "2026-09-01T11:00:00Z",
      rooms: [
        {
          roomTypeId: "rt",
          ratePlanId: "rp",
          checkinDate: "2026-10-01",
          checkoutDate: "2026-10-04",
          days: { "2026-10-01": 10000, "2026-10-02": 10000, "2026-10-03": 9000 },
          occupancy: { adults: 2, children: 0, infants: 0 },
          guests: [],
        },
      ],
    });
    const { repo, deps } = harness([[modified, rev()]]);
    const s = await ingestProperty(deps, "p", meta);
    expect(s).toMatchObject({ applied: 1, stale: 1, acked: 2 });
    expect(repo.projections.get("b1")?.status).toBe("modified");
    expect(repo.revisions.size).toBe(2);
  });

  it("cancellation frees the nights and unmapped bookings raise the resolution alert (spec 05 §5.7)", async () => {
    const cancelled = rev({
      revisionId: "r3",
      systemId: "1003",
      status: "cancelled",
      insertedAt: "2026-09-02T00:00:00Z",
    });
    const unmapped = rev({
      revisionId: "r4",
      bookingId: "b2",
      systemId: "1004",
      rooms: [
        {
          roomTypeId: null,
          ratePlanId: null,
          checkinDate: "2026-10-01",
          checkoutDate: "2026-10-02",
          days: { "2026-10-01": 5000 },
          occupancy: { adults: 1, children: 0, infants: 0 },
          guests: [],
        },
      ],
    });
    const { repo, deps, alerts } = harness([[rev(), cancelled, unmapped]]);
    await ingestProperty(deps, "p", meta);
    const cancelEvent = repo.events.find(
      (e) => (e.payload as { revisionId: string }).revisionId === "r3",
    )!;
    expect(
      (cancelEvent.payload as { diff: { nightsRemoved: unknown[] } }).diff.nightsRemoved,
    ).toHaveLength(2);
    expect(repo.projections.get("b2")?.mappingState).toBe("unmapped_room");
    expect(alerts.unmapped).toHaveLength(1);
    expect(repo.events.some((e) => e.type === "booking.unmapped")).toBe(true);
  });

  it("a backlog longer than one page is read whole although acking shrinks the feed (docs: feed lists unacked only)", async () => {
    // Channex pages the unacked feed by offset: after page 1 is acked, its "page 2" would skip
    // the next hundred. Five revisions, two per page, every one must be applied in one run.
    const all = [1, 2, 3, 4, 5].map((n) =>
      rev({ revisionId: `r${String(n)}`, bookingId: `b${String(n)}`, systemId: `100${String(n)}` }),
    );
    const feed = [...all];
    const requested: string[] = [];
    const provider = {
      listBookingRevisions: async (_p: string, cursor: string | undefined) => {
        const page = cursor ? Number(cursor) : 1;
        requested.push(String(page));
        const start = (page - 1) * 2;
        const revisions = feed.slice(start, start + 2);
        return { revisions, ...(start + 2 < feed.length ? { nextCursor: String(page + 1) } : {}) };
      },
      ackBookingRevisions: async (ids: string[]) => {
        for (const id of ids)
          feed.splice(
            feed.findIndex((r) => r.revisionId === id),
            1,
          );
      },
    } as unknown as ConnectivityProvider;
    const repo = new MemoryBookingRepository();
    const deps = { provider, repo, clock: new FakeClock("2026-09-01T10:05:00Z"), orgId: "org" };
    const s = await ingestProperty(deps, "p", meta);
    expect(s).toMatchObject({ seen: 5, applied: 5, acked: 5 });
    expect(repo.projections.size).toBe(5);
    // after a page that brought new revisions the feed is read from page 1 again
    expect(requested).toEqual(["1", "1", "1"]);
  });

  it("ack sweep re-acks after 5 minutes and alerts after 10 (BK-3)", async () => {
    const { repo, deps, clock, alerts, acked } = harness([[rev()]], { failAckOnce: true });
    await ingestProperty(deps, "p", meta);
    expect(acked).toEqual([]);
    expect(await ackSweep(deps, meta)).toEqual({ reacked: 0, alerted: 0, failed: 0 }); // too young
    clock.advance({ minutes: 6 });
    expect(await ackSweep(deps, meta)).toEqual({ reacked: 1, alerted: 0, failed: 0 });
    expect(acked).toEqual(["r1"]);
    // an old one that keeps failing gets escalated
    repo.revisions.get("1001")!.ackedAt = null;
    clock.advance({ minutes: 10 });
    const failing = {
      ...deps,
      provider: {
        ...deps.provider,
        ackBookingRevisions: async () => {
          throw new ValidationError("down");
        },
      } as unknown as ConnectivityProvider,
    };
    expect(await ackSweep(failing, meta)).toEqual({ reacked: 0, alerted: 1, failed: 1 });
    expect(alerts.lagging).toEqual([repo.revisions.get("1001")!.revisionId]);
  });
});

describe("a revision that cannot be taken in (BK-10)", () => {
  const second = rev({ revisionId: "r2", bookingId: "b2", systemId: "1002" });

  /** A store that refuses what `when` says, before or after writing it. */
  function refusing(
    repo: MemoryBookingRepository,
    when: (r: BookingRevisionPayload, attempt: number) => "before" | "after" | false,
  ) {
    const apply = repo.applyRevision.bind(repo);
    const attempts = new Map<string, number>();
    repo.applyRevision = async (i: Parameters<BookingRepository["applyRevision"]>[0]) => {
      const n = (attempts.get(i.revision.revisionId) ?? 0) + 1;
      attempts.set(i.revision.revisionId, n);
      const how = when(i.revision, n);
      if (how === "before") throw new Error("no such currency");
      const stored = await apply(i);
      if (how === "after") throw new Error("somebody else has stored it");
      return stored;
    };
  }

  it("does not hold back those behind it: it stays in the feed, and the summary names it", async () => {
    const { repo, acked, deps } = harness([[rev(), second]]);
    refusing(repo, (r) => r.revisionId === "r1" && "before");
    const s = await ingestProperty(deps, "p", meta);
    expect(s).toMatchObject({ seen: 2, applied: 1, acked: 1 });
    expect(acked).toEqual(["r2"]);
    expect(s.failed).toEqual([
      {
        revisionId: "r1",
        bookingId: "b1",
        status: "new",
        reason: "no such currency",
        otaName: "Booking.com",
        otaReservationCode: "X",
        arrivalDate: "2026-10-01",
        departureDate: "2026-10-03",
      },
    ]);
  });

  it("is tried once more after the others: what was in its way may be gone", async () => {
    const { repo, acked, deps } = harness([[rev(), second]]);
    refusing(repo, (r, attempt) => r.revisionId === "r1" && attempt === 1 && "before");
    const s = await ingestProperty(deps, "p", meta);
    expect(s).toMatchObject({ applied: 2, acked: 2, failed: [] });
    expect(acked).toEqual(["r2", "r1"]);
  });

  it("is no failure when another run stored it meanwhile", async () => {
    const { repo, acked, deps } = harness([[rev()]]);
    refusing(repo, (_r, attempt) => attempt === 1 && "after");
    expect(await ingestProperty(deps, "p", meta)).toMatchObject({ acked: 1, failed: [] });
    expect(acked).toEqual(["r1"]);
    expect(repo.revisions.size).toBe(1);
  });

  it("a revision the provider could not even read is named too, and the rest goes in", async () => {
    const { acked, deps } = harness([[second]]);
    const unreadable: UnreadableRevision = { revisionId: "r9", reason: "no arrival date" };
    const list = deps.provider.listBookingRevisions.bind(deps.provider);
    deps.provider.listBookingRevisions = async (...a) => ({
      ...(await list(...a)),
      unreadable: [unreadable],
    });
    const s = await ingestProperty(deps, "p", meta);
    // the feed was read twice, and it is one revision
    expect(s).toMatchObject({ applied: 1, failed: [unreadable] });
    expect(acked).toEqual(["r2"]);
  });

  it("a store that is down ends the run: that is not the revision's fault", async () => {
    const { repo, acked, deps } = harness([[rev(), second]]);
    repo.findRevision = () => Promise.reject(new Error("connection refused"));
    await expect(ingestProperty(deps, "p", meta)).rejects.toThrow("connection refused");
    expect(acked).toEqual([]);
  });
});

describe("a revision that was seen before", () => {
  it("is acknowledged again when the feed still has it long after we did that (BK-2)", async () => {
    const { clock, acked, deps, setPages } = harness([[rev()]]);
    await ingestProperty(deps, "p", meta);
    acked.length = 0; // the provider never got to hear of it
    clock.advance({ milliseconds: ACK_SETTLES_MS - 1000 });
    setPages([[rev()]]);
    expect(await ingestProperty(deps, "p", meta)).toMatchObject({ duplicates: 1, acked: 0 });
    clock.advance({ seconds: 1 });
    setPages([[rev()]]);
    expect(await ingestProperty(deps, "p", meta)).toMatchObject({ reacked: 1, acked: 1 });
    expect(acked).toEqual(["r1"]);
  });

  it("is known by either of its names: a booking read by its id has no system id", async () => {
    const { repo, acked, deps, setPages } = harness([[rev({ systemId: "b1" })]]);
    await ingestProperty(deps, "p", meta);
    acked.length = 0;
    setPages([[rev()]]);
    expect(await ingestProperty(deps, "p", meta)).toMatchObject({ applied: 0, duplicates: 1 });
    expect(repo.revisions.size).toBe(1);
  });
});

describe("the net under the feed (BK-11)", () => {
  /** An account with two programs on it: `elsewhere` are the revisions the other one acknowledged. */
  function account(all: BookingRevisionPayload[], elsewhere: Set<string>, perPage = 2) {
    const h = harness([]);
    const listed = (): RemoteBooking[] => {
      const latest = new Map<string, BookingRevisionPayload>();
      for (const r of all) latest.set(r.bookingId, r);
      return [...latest.values()].map((r) => ({
        id: r.bookingId,
        revisionId: r.revisionId,
        status: r.status,
        arrivalDate: r.arrivalDate,
        departureDate: r.departureDate,
        bookedAt: "2026-03-04T05:06:07Z",
      }));
    };
    Object.assign(h.deps.provider, {
      listBookingRevisions: async () => ({
        revisions: all.filter(
          (r) => !h.acked.includes(r.revisionId) && !elsewhere.has(r.revisionId),
        ),
      }),
      listBookings: async (q: { departureFrom: string }, cursor?: string) => {
        const from = Number(cursor ?? 0);
        const rows = listed().filter((b) => b.departureDate >= q.departureFrom);
        return {
          bookings: rows.slice(from, from + perPage),
          ...(from + perPage < rows.length ? { nextCursor: String(from + perPage) } : {}),
        };
      },
      getBookingRevision: async (ref: { id: string }) => {
        const found = all.find((r) => r.revisionId === ref.id);
        if (!found) throw new Error("404");
        return found;
      },
    });
    const compare = (from = "2026-09-01") => takeInMissing(h.deps, "p", from, meta);
    return { ...h, all, compare };
  }
  const booking = (n: number, over: Partial<BookingRevisionPayload> = {}) =>
    rev({ revisionId: `r${String(n)}`, bookingId: `b${String(n)}`, systemId: String(n), ...over });

  it("takes in what another program acknowledged first, with the day the guest booked", async () => {
    const { repo, acked, compare } = account([booking(1), booking(2), booking(3)], new Set(["r2"]));
    const s = await compare();
    expect(s).toMatchObject({ compared: 3, found: ["b2"], failed: [], feed: { applied: 2 } });
    expect([...repo.projections.keys()].sort()).toEqual(["b1", "b2", "b3"]);
    // there is nothing left to acknowledge, and the sweep will not try either
    expect(acked).toEqual(["r1", "r3"]);
    expect(repo.revisions.get("2")).toMatchObject({ ackedAt: "2026-09-01T10:05:00Z" });
    // the second time there is nothing new to say
    expect(await compare()).toMatchObject({ compared: 3, found: [], feed: { applied: 0 } });
  });

  it("a booking made while it compares is no loss: the feed is read after the list", async () => {
    const all = [booking(1)];
    const h = account(all, new Set());
    const list = h.deps.provider.listBookings.bind(h.deps.provider);
    h.deps.provider.listBookings = async (...a) => {
      const page = await list(...a);
      all.push(booking(2));
      return page;
    };
    expect(await h.compare()).toMatchObject({ found: [], feed: { applied: 2 } });
  });

  it("a cancellation is taken in for a booking we have, and one we never had stays away", async () => {
    const all = [booking(1)];
    const elsewhere = new Set<string>();
    const h = account(all, elsewhere);
    await h.compare();
    all.push(
      booking(1, {
        revisionId: "r1c",
        systemId: "101",
        status: "cancelled",
        insertedAt: "2026-09-01T10:04:00Z",
      }),
      booking(2, { status: "cancelled" }),
    );
    elsewhere.add("r1c").add("r2");
    expect(await h.compare()).toMatchObject({ compared: 2, found: ["b1"], failed: [] });
    expect(h.repo.projections.get("b1")?.status).toBe("cancelled");
    expect(h.repo.projections.has("b2")).toBe(false);
  });

  it("names what it could not take in, once, whether the feed has it or not", async () => {
    const h = account([booking(1), booking(2), booking(3)], new Set(["r2"]));
    h.repo.applyRevision = () => Promise.reject(new Error("no such currency"));
    const s = await h.compare();
    expect(s.feed.failed.map((f) => f.revisionId)).toEqual(["r1", "r3"]);
    expect(s.failed.map((f) => [f.revisionId, f.bookingId, f.status])).toEqual([
      ["r2", "b2", "new"],
    ]);
    expect(s.found).toEqual([]);
  });

  it("whatever the other program took, nothing is missing afterwards and only that is reported", async () => {
    let some = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            elsewhere: fc.boolean(),
            cancelled: fc.boolean(),
            had: fc.boolean(),
            past: fc.boolean(),
          }),
          { maxLength: 12 },
        ),
        fc.integer({ min: 1, max: 4 }),
        async (bookings, perPage) => {
          const dates = (past: boolean) =>
            past ? { arrivalDate: "2026-08-01", departureDate: "2026-08-03" } : {};
          const all: BookingRevisionPayload[] = [];
          const elsewhere = new Set<string>();
          const h = account(all, elsewhere, perPage);
          bookings.forEach((b, n) => {
            if (b.had) all.push(booking(n, dates(b.past)));
          });
          await ingestProperty(h.deps, "p", meta);
          bookings.forEach((b, n) => {
            const next = booking(n, {
              ...dates(b.past),
              revisionId: `r${String(n)}b`,
              systemId: `${String(n)}b`,
              status: b.cancelled ? "cancelled" : b.had ? "modified" : "new",
              insertedAt: "2026-09-01T10:04:00Z",
            });
            all.push(next);
            if (b.elsewhere) elsewhere.add(next.revisionId);
          });
          const s = await h.compare();
          const lost = bookings.flatMap((b, n) =>
            b.elsewhere && !b.past && (!b.cancelled || b.had) ? [`b${String(n)}`] : [],
          );
          if (lost.length > 0) some += 1;
          expect([...s.found].sort()).toEqual([...lost].sort());
          bookings.forEach((b, n) => {
            const here = h.repo.projections.get(`b${String(n)}`);
            if (b.elsewhere && b.past) return;
            const status = b.cancelled ? "cancelled" : b.had ? "modified" : "new";
            if (here) expect(here.status).toBe(status);
            else expect(b.cancelled && b.elsewhere && !b.had).toBe(true);
          });
          expect(await h.compare()).toMatchObject({ found: [], failed: [] });
        },
      ),
      { numRuns: 300 },
    );
    expect(some).toBeGreaterThan(120);
  });
});

describe("nights booked and given back", () => {
  it("counts rooms, not kinds of room: two doubles that become one give a room back", () => {
    const [double] = rev().rooms;
    const one = projectRevision(rev(), "b");
    const two = projectRevision(rev({ rooms: [double!, double!] }), "b");
    const nights = [
      { roomTypeId: "rt", date: "2026-10-01" },
      { roomTypeId: "rt", date: "2026-10-02" },
    ];
    expect(diffProjection(two, one)).toMatchObject({ nightsAdded: [], nightsRemoved: nights });
    expect(diffProjection(one, two)).toMatchObject({ nightsAdded: nights, nightsRemoved: [] });
    expect(diffProjection(two, two)).toMatchObject({ nightsAdded: [], nightsRemoved: [] });
    expect(diffProjection(null, two).nightsAdded).toHaveLength(4);
  });
});

describe("when a guest is expected, and what they asked for (BK-12)", () => {
  /** What the channel says in one revision after another; a word from anybody else in between. */
  const step = fc.record({
    who: fc.constantFrom("channel", "somebody" as const),
    time: fc.constantFrom(undefined, "10:00", "10:00", "15:00", "22:00"),
    wishes: fc.constantFrom<string[] | undefined>(undefined, ["a cot"], ["a cot", "quiet"]),
  });

  it("goes by what was said last, and the channel repeating itself says nothing", () => {
    let overruled = 0;
    fc.assert(
      fc.property(fc.array(step, { minLength: 8, maxLength: 12 }), (steps) => {
        let booking: BookingProjection | null = null;
        const said: string[] = [];
        let fromChannel: string | undefined;
        steps.forEach(({ who, time, wishes }, i) => {
          if (who === "somebody") {
            if (booking && time) {
              booking = { ...booking, arrivalHour: time };
              said.push(time);
            }
            return;
          }
          const next: BookingProjection = projectRevision(
            rev({
              systemId: String(1_000 + i),
              ...(time ? { arrivalHour: time } : {}),
              ...(wishes ? { wishes } : {}),
            }),
            "b",
            booking,
          );
          const diff = diffProjection(booking, next);
          if (time && time !== fromChannel) said.push(time);
          else if (time && booking?.arrivalHour !== time) overruled += 1;
          fromChannel = time ?? fromChannel;
          expect(next.wishes).toEqual(wishes ?? booking?.wishes);
          expect(diff.wishesChanged ?? false).toBe(
            booking !== null && String(next.wishes) !== String(booking.wishes),
          );
          expect(diff.arrivalHourChanged ?? null).toEqual(
            booking && next.arrivalHour !== booking.arrivalHour
              ? { from: booking.arrivalHour ?? null, to: next.arrivalHour }
              : null,
          );
          booking = next;
        });
        expect((booking as BookingProjection | null)?.arrivalHour).toBe(
          booking ? said.at(-1) : undefined,
        );
      }),
      { numRuns: 400 },
    );
    // the case this is about came up: the channel repeats an old time after somebody corrected it
    expect(overruled).toBeGreaterThan(60);
  });
});

describe("what people decided about a stay (BK-9)", () => {
  const room = (over: Partial<BookingRevisionPayload["rooms"][number]> = {}) => ({
    ...rev().rooms[0]!,
    ...over,
  });
  /** The stored booking after somebody moved, mapped or checked in its rooms. */
  const stored = (
    r: BookingRevisionPayload,
    change: Array<Partial<BookingProjection["rooms"][number]>>,
    propertyId = "p",
  ): BookingProjection => {
    const p = projectRevision(r, "b");
    return {
      ...p,
      propertyId,
      rooms: p.rooms.map((x, i) => ({ ...x, id: `room-${String(i)}`, ...change[i] })),
    };
  };
  const later = (over: Partial<BookingRevisionPayload>) =>
    rev({ revisionId: "r2", systemId: "1002", status: "modified", ...over });

  it("a stay moved to another listing stays there when the channel changes the dates", () => {
    const moved = stored(rev(), [{ roomTypeId: "studio", ratePlanId: "studio-bar" }], "p2");
    const next = projectRevision(
      later({
        departureDate: "2026-10-04",
        rooms: [
          room({
            checkoutDate: "2026-10-04",
            days: { "2026-10-01": 1, "2026-10-02": 1, "2026-10-03": 1 },
          }),
        ],
      }),
      "b",
      moved,
    );
    expect(next).toMatchObject({ propertyId: "p2", mappingState: "mapped" });
    expect(next.rooms[0]).toMatchObject({
      id: "room-0",
      roomTypeId: "studio",
      ratePlanId: "studio-bar",
      channelRoomTypeId: "rt",
    });
    // the night it gained is one of the place it was moved to
    expect(diffProjection(moved, next)).toMatchObject({
      nightsAdded: [{ roomTypeId: "studio", date: "2026-10-03" }],
      nightsRemoved: [],
    });
    // and again, after the next change
    expect(projectRevision(later({ systemId: "1003" }), "b", next)).toMatchObject({
      propertyId: "p2",
      rooms: [{ id: "room-0", roomTypeId: "studio" }],
    });
  });

  describe("a room nobody came for (spec 08 §8.10)", () => {
    const booked = (over: Partial<BookingRevisionPayload> = {}) => ({
      ...rev(over),
      rooms: over.rooms ?? [room()],
    });
    const nights = ["2026-10-01", "2026-10-02"].map((date) => ({ roomTypeId: "rt", date }));

    it("holds no nights, whatever else the channel says about the same stay", () => {
      const absent = stored(booked(), [{ absent: true }]);
      for (const said of [
        later({}),
        later({ amount: 10_000, rooms: [room({ days: { "2026-10-01": 1, "2026-10-02": 1 } })] }),
        later({ wishes: ["a cot"] }),
        later({ status: "cancelled" }),
      ]) {
        const next = projectRevision(said, "b", absent);
        expect(next.rooms[0]).toMatchObject({ id: "room-0", absent: true });
        const diff = diffProjection(absent, next);
        expect(diff).toMatchObject({ nightsAdded: [], nightsRemoved: [] });
        expect(diff.expectedAgain).toBeUndefined();
      }
    });

    it("is waited for again after other dates, another room or a cancellation taken back", () => {
      const absent = stored(booked(), [{ absent: true }]);
      const moved = { checkinDate: "2026-10-02", checkoutDate: "2026-10-03" };
      const shorter = later({ rooms: [room({ ...moved, days: { "2026-10-02": 1 } })] });
      const again = projectRevision(shorter, "b", absent);
      expect(again.rooms[0]).not.toHaveProperty("absent");
      // the night it keeps is one that was free, so it closes like the new ones
      expect(diffProjection(absent, again)).toMatchObject({
        expectedAgain: ["room-0"],
        nightsAdded: [nights[1]],
        nightsRemoved: [],
      });
      const suite = later({ rooms: [room({ roomTypeId: "suite" })] });
      expect(diffProjection(absent, projectRevision(suite, "b", absent))).toMatchObject({
        expectedAgain: ["room-0"],
        nightsAdded: nights.map((n) => ({ ...n, roomTypeId: "suite" })),
      });
      const cancelled = projectRevision(later({ status: "cancelled" }), "b", absent);
      const on = projectRevision(later({ systemId: "1003" }), "b", cancelled);
      expect(diffProjection(cancelled, on)).toMatchObject({
        expectedAgain: ["room-0"],
        nightsAdded: nights,
      });
    });

    it("is the one that goes when the channel takes a room off", () => {
      for (const [who, stays] of [
        [0, "room-1"],
        [1, "room-0"],
      ] as const) {
        const two = stored(booked({ rooms: [room(), room()] }), []);
        const before = {
          ...two,
          rooms: two.rooms.map((r, i) => (i === who ? { ...r, absent: true } : r)),
        };
        const next = projectRevision(later({}), "b", before);
        expect(next.rooms.map((r) => [r.id, r.absent ?? false])).toEqual([[stays, false]]);
        expect(diffProjection(before, next)).toMatchObject({ nightsAdded: [], nightsRemoved: [] });
      }
    });

    it("whatever the channel says next, only rooms somebody comes to hold nights", () => {
      const from = LocalDate.parse("2026-10-01");
      const stayOf = (start: number, length: number, type: string) => {
        const [a, b] = [from.plusDays(start), from.plusDays(start + length)];
        return room({
          roomTypeId: type,
          checkinDate: a.toString(),
          checkoutDate: b.toString(),
          days: Object.fromEntries([...DateRange.of(a, b).dates()].map((n) => [n.toString(), 100])),
        });
      };
      const anyRoom = fc
        .tuple(
          fc.integer({ min: 0, max: 1 }),
          fc.integer({ min: 1, max: 2 }),
          fc.constantFrom("rt", "rt", "suite"),
        )
        .map(([start, length, type]) => stayOf(start, length, type));
      const seen = { again: 0, still: 0, gone: 0 };
      fc.assert(
        fc.property(
          fc.array(fc.tuple(anyRoom, fc.boolean()), { minLength: 1, maxLength: 3 }),
          fc.constantFrom("modified", "modified", "cancelled" as const),
          fc.constantFrom("same", "fewer", "other" as const),
          fc.array(anyRoom, { minLength: 1, maxLength: 3 }),
          (rooms, status, change, others) => {
            const first = stored(booked({ rooms: rooms.map(([r]) => r) }), []);
            const before: BookingProjection = {
              ...first,
              rooms: first.rooms.map((r, i) => (rooms[i]![1] ? { ...r, absent: true } : r)),
            };
            const said =
              change === "other"
                ? others
                : rooms.map(([r]) => r).slice(0, change === "fewer" ? -1 : undefined);
            fc.pre(said.length > 0);
            const next = projectRevision(later({ status, rooms: said }), "b", before);
            const diff = diffProjection(before, next);
            const held = (p: BookingProjection) =>
              p.status === "cancelled"
                ? []
                : p.rooms.filter((r) => !r.absent).flatMap((r) => Object.keys(r.days));
            expect(held(before).length + diff.nightsAdded.length).toBe(
              held(next).length + diff.nightsRemoved.length,
            );
            const wasAbsent = before.rooms.filter((r) => r.absent).map((r) => r.id!);
            const left = new Map(next.rooms.map((r) => [r.id, r]));
            const again = wasAbsent.filter((id) => left.has(id) && !left.get(id)!.absent);
            expect(diff.expectedAgain ?? []).toEqual(
              next.rooms.flatMap((r) => (again.includes(r.id!) ? [r.id] : [])),
            );
            // nobody is given up on by the channel, only by somebody here
            for (const r of next.rooms) if (r.absent) expect(wasAbsent).toContain(r.id);
            if (change === "same" || status === "cancelled") expect(again).toEqual([]);
            seen.again += again.length;
            seen.still += next.rooms.filter((r) => r.absent).length;
            seen.gone += wasAbsent.filter((id) => !left.has(id)).length;
          },
        ),
        { numRuns: 600 },
      );
      expect(seen.again).toBeGreaterThan(35);
      expect(seen.still).toBeGreaterThan(200);
      expect(seen.gone).toBeGreaterThan(60);
    });
  });

  it("the channel wins when it books another room itself", () => {
    const moved = stored(rev(), [{ roomTypeId: "studio", ratePlanId: "studio-bar" }], "p2");
    const next = projectRevision(
      later({ rooms: [room({ roomTypeId: "suite", ratePlanId: "suite-bar" })] }),
      "b",
      moved,
    );
    expect(next).toMatchObject({
      propertyId: "p",
      rooms: [{ id: "room-0", roomTypeId: "suite", ratePlanId: "suite-bar" }],
    });
  });

  it("a room mapped by hand stays mapped while the channel still does not know it", () => {
    const unknown = room({ roomTypeId: null, ratePlanId: null });
    expect(projectRevision(rev({ rooms: [unknown] }), "b").mappingState).toBe("unmapped_room");
    const byHand = stored(rev({ rooms: [unknown] }), [{ roomTypeId: "rt", ratePlanId: "rp" }]);
    expect(projectRevision(later({ rooms: [unknown] }), "b", byHand)).toMatchObject({
      propertyId: "p",
      mappingState: "mapped",
      rooms: [{ roomTypeId: "rt", ratePlanId: "rp", channelRoomTypeId: null }],
    });
  });

  it("each room of a booking keeps its own row, whatever order the channel sends them in", () => {
    const a = room({ roomTypeId: "double" });
    const b = room({ roomTypeId: "single" });
    const c = room({ roomTypeId: "double", checkoutDate: "2026-10-05" });
    const before = stored(rev({ rooms: [a, b, c] }), []);
    const after = projectRevision(later({ rooms: [c, a, b] }), "b", before);
    expect(after.rooms.map((r) => r.id)).toEqual(["room-2", "room-0", "room-1"]);
    // one room less: the ones that are left keep theirs
    expect(projectRevision(later({ rooms: [b, c] }), "b", before).rooms.map((r) => r.id)).toEqual([
      "room-1",
      "room-2",
    ]);
    // one more: it is new
    expect(
      projectRevision(later({ rooms: [a, a, b, c] }), "b", before).rooms.map((r) => r.id),
    ).toEqual(["room-0", undefined, "room-1", "room-2"]);
  });

  it("a stay somebody moves while the channel's change is being read is read again", async () => {
    const h = harness([[rev()], [later({ amount: 30000 })]]);
    await ingestProperty(h.deps, "p", { dedupeKey: "1", requestId: "1" });
    const load = h.repo.loadProjection.bind(h.repo);
    let reads = 0;
    h.repo.loadProjection = async (id) => {
      const read = await load(id);
      reads += 1;
      if (reads === 1 && read)
        h.repo.projections.set(id, {
          ...read,
          propertyId: "p2",
          rooms: read.rooms.map((r) => ({ ...r, roomTypeId: "studio", channelRoomTypeId: "rt" })),
          version: "moved",
        });
      return read;
    };
    await ingestProperty(h.deps, "p", { dedupeKey: "2", requestId: "2" });
    expect(reads).toBe(2);
    expect(h.repo.projections.get("b1")).toMatchObject({
      propertyId: "p2",
      totalAmountMinor: 30000,
      rooms: [{ roomTypeId: "studio" }],
    });
    expect(h.repo.events.at(-1)?.payload).toMatchObject({ propertyId: "p2" });
  });
});

describe("diffProjection", () => {
  it("computes nights added/removed across a date move", () => {
    const a = projectRevision(rev(), "b");
    const moved = projectRevision(
      rev({
        systemId: "2",
        rooms: [
          {
            roomTypeId: "rt",
            ratePlanId: "rp",
            checkinDate: "2026-10-02",
            checkoutDate: "2026-10-04",
            days: { "2026-10-02": 1, "2026-10-03": 1 },
            occupancy: { adults: 2, children: 0, infants: 0 },
            guests: [],
          },
        ],
      }),
      "b",
    );
    const d = diffProjection(a, moved);
    expect(d.nightsAdded.map((n) => n.date)).toEqual(["2026-10-03"]);
    expect(d.nightsRemoved.map((n) => n.date)).toEqual(["2026-10-01"]);
    expect(diffProjection(null, a).first).toBe(true);
  });
});
