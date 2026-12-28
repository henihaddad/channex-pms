import { emptyPerson, Id, IdentityService, type StayPerson } from "@pms/core";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleCleaningRepository,
  DrizzleIdentityRepository,
  DrizzleMessagingRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  rawRows,
  sql,
} from "@pms/db";
import {
  asksFor,
  checkInFor,
  declineClean,
  issueCredential,
  markSent,
  openCalendarLink,
  orderStayExtra,
  rulesFor,
  saveArrival,
  savePerson,
  signRules,
  stayExtras,
  textPdf,
} from "@pms/jobs";
import { argon2Hasher, totpVerifier } from "@pms/runtime";
import { SHOWCASE_GUESTS, showcaseGuest, SHOWCASE_TOWNS } from "./showcase-data.js";
import {
  dayFrom,
  freeNights,
  listingOf,
  staysOf,
  type Kit,
  type MadeBooking,
} from "./showcase-kit.js";
import { REGISTER_SINCE_DAYS } from "./showcase-switches.js";

/** What happens in and around the stays of this week. */
export async function seedStays(k: Kit): Promise<void> {
  await seedCheckIns(k);
  await seedDoorCodes(k);
  await seedGuestRequests(k);
  await seedDeclinedClean(k);
}

// ---- online check-in ---------------------------------------------------------------------------

/** Everyone of a stay with the answers Portugal asks for. The first one booked. */
function peopleOf(b: MadeBooking): StayPerson[] {
  const n = Number(b.guest);
  const booker = showcaseGuest(n);
  const town = { name: SHOWCASE_TOWNS[booker.country] ?? "Lyon", code: null, province: null };
  return Array.from({ length: b.adults }, (_, i) => {
    const name =
      i === 0 ? booker.name : SHOWCASE_GUESTS[(n + i * 5) % SHOWCASE_GUESTS.length]!.name;
    return {
      ...emptyPerson(Id.next()),
      firstName: name,
      surname: booker.surname,
      birthDate: `${String(1961 + ((n * 7 + i * 3) % 40))}-0${String(1 + ((n + i) % 9))}-${String(10 + ((n * 3 + i) % 18))}`,
      nationality: booker.country,
      birthCountry: booker.country,
      birthPlace: town,
      documentType: (n + i) % 3 === 0 ? ("id_card" as const) : ("passport" as const),
      documentNumber: `${booker.country}${String(400_000 + n * 137 + i * 11)}`,
      documentCountry: booker.country,
      residenceCountry: booker.country,
      residenceCity: town,
    };
  });
}

/** Two strokes drawn with a finger: different for every guest, and nobody's real signature. */
function signature(seed: number): string {
  const stroke = (x: number, width: number, height: number) =>
    Array.from({ length: 14 }, (_, i) => {
      const y = 100 + Math.round(Math.sin(i * 1.3 + seed) * height * (1 - i / 20));
      return `${i === 0 ? "M" : "L"}${String(x + i * width)} ${String(y)}`;
    }).join(" ");
  return `${stroke(70 + (seed % 40), 16, 52)} ${stroke(330, 11 + (seed % 5), 34)}`;
}

/**
 * Most guests around today have done their online check-in; every third has not. The first two
 * were reported to the authority already, and one who has arrived left something out, so the
 * check-in board has a stay of every kind.
 */
async function seedCheckIns(k: Kit): Promise<void> {
  const around = staysOf(
    k,
    (b) => b.arrival >= dayFrom(k, -REGISTER_SINCE_DAYS) && b.arrival <= dayFrom(k, 6),
  );
  const done: string[] = [];
  let late = false;
  for (const [i, b] of around.entries()) {
    const arrived = b.arrival < k.today.toString();
    // whoever is in the home already has answered, all but one of them
    const missing = arrived && i > 1 && !late;
    if (!arrived && i % 3 === 2) continue;
    if (missing) late = true;
    const complete = await asSystem(k.db, k.orgId, async (tx) => {
      const c = await checkInFor(k, tx, k.orgId, b.id);
      if (!c || !asksFor(c, "guests")) return false;
      if (asksFor(c, "arrival"))
        await saveArrival(k, tx, k.orgId, b.id, {
          time: `${String(15 + (Number(b.guest) % 6))}:${Number(b.guest) % 2 ? "30" : "00"}`,
        });
      const people = peopleOf(b);
      for (const [n, person] of people.entries())
        await savePerson(
          k,
          tx,
          k.orgId,
          b.id,
          missing && n === people.length - 1 ? { ...person, documentNumber: null } : person,
        );
      const now = (await checkInFor(k, tx, k.orgId, b.id))!;
      const language = showcaseGuest(Number(b.guest)).language;
      const rules = asksFor(now, "rules") ? await rulesFor(k, tx, now, language) : null;
      if (rules)
        await signRules(k, tx, k.orgId, b.id, {
          language: rules.locale,
          signer: `${people[0]!.firstName!} ${people[0]!.surname!}`,
          signature: signature(Number(b.guest)),
          hash: rules.hash,
          ip: null,
          userAgent: null,
        });
      return !missing;
    });
    if (complete && arrived && done.length < 2) done.push(b.id);
  }
  // each listing counts its own files, and these are the first
  await asSystem(k.db, k.orgId, async (tx) => {
    for (const bookingId of done)
      await markSent(k, tx, k.orgId, { stays: [{ bookingId }], number: 1, userId: k.owner.id });
  });
}

/** The code of everyone who is in a home, or comes in the next days. */
async function seedDoorCodes(k: Kit): Promise<void> {
  const today = k.today.toString();
  await asSystem(k.db, k.orgId, async (tx) => {
    for (const b of staysOf(k, (x) => x.departure > today && x.arrival <= dayFrom(k, 3))) {
      const l = k.listings.find((x) => x.id === b.propertyId)!;
      const [room] = await rawRows<{ unit: string | null }>(
        tx,
        sql`select assigned_unit_id as unit from booking_room where booking_id = ${b.id} limit 1`,
      );
      await issueCredential(k, tx, k.orgId, {
        propertyId: b.propertyId,
        bookingId: b.id,
        unitId: room?.unit ?? l.roomTypes[0]!.unitIds[0]!,
        type: "door_code",
        arrivalDate: b.arrival,
        departureDate: b.departure,
        issuedBy: k.owner.id,
      });
    }
  });
}

/** Rosa cannot come one day this week, so one clean looks for somebody. */
async function seedDeclinedClean(k: Kit): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    const cleaner = (
      await new DrizzleCleaningRepository(tx, k.orgId, k.crypto).list(k.today.toString())
    ).find((c) => c.language === "pt");
    if (!cleaner) return;
    const [job] = await rawRows<{ id: string }>(
      tx,
      sql`select id from turnover_task where assignee_id = ${cleaner.id} and state = 'assigned'
            and date > ${k.today.toString()} order by date, id limit 1`,
    );
    if (job)
      await declineClean(k, tx, k.orgId, cleaner, {
        taskId: job.id,
        why: "Nesse dia tenho consulta médica, desculpe.",
      });
  });
}

// ---- what guests ask for -------------------------------------------------------------------------

/** One guest got their earlier hour by themselves; another asks to leave later and waits. */
async function seedGuestRequests(k: Kit): Promise<void> {
  const today = k.today.toString();
  await asSystem(k.db, k.orgId, async (tx) => {
    for (const kind of ["early_check_in", "late_check_out"] as const) {
      const near = staysOf(k, (b) =>
        kind === "early_check_in"
          ? b.arrival > today && b.arrival <= dayFrom(k, 9)
          : b.arrival <= dayFrom(k, 2) && b.departure > today && b.departure <= dayFrom(k, 9),
      ).filter((b) => b.channel === "direct" || b.channel === "BookingCom");
      for (const b of near) {
        const view = await stayExtras(k, tx, k.orgId, b.id, "guest");
        const offer = view?.offers.find((o) => o.kind === kind);
        if (offer?.state !== "open" || offer.kind === "extra_night") continue;
        const option = offer.options[Math.floor(offer.options.length / 2)];
        if (!option) continue;
        await orderStayExtra(k, tx, k.orgId, {
          bookingId: b.id,
          wish: { kind: offer.kind, time: option.time },
          source: "guest",
        });
        break;
      }
    }
  });
}

/** Two guests who write before they book: Airbnb gives the host a day to answer. */
export async function seedAirbnbRequests(k: Kit): Promise<void> {
  const minutesAgo = (n: number) => new Date(Date.parse(k.nowIso) - n * 60_000).toISOString();
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, k.orgId, k.crypto);
    const ask = async (
      listing: string,
      kind: "reservation_request" | "inquiry",
      from: number,
      nights: number,
      guest: { name: string; language: string; count: number },
      minutes: number,
      text: string,
    ) => {
      const l = listingOf(k, listing);
      const rt = l.roomTypes[0]!;
      const free = await freeNights(tx, rt.id, dayFrom(k, from), nights);
      if (!free) return;
      const [price] = await rawRows<{ minor: number }>(
        tx,
        sql`select coalesce(sum((values->>'rate')::int), 0)::int as minor from rate_day
            where rate_plan_id = ${rt.ratePlanId} and date >= ${free.from}::date and date < ${free.to}::date`,
      );
      const threadId = `showcase-${kind}-${l.id}`;
      await repo.upsertFromProvider(
        l.id,
        {
          id: threadId,
          provider: "airbnb",
          kind: "inquiry",
          guestName: guest.name,
          guestLanguage: guest.language,
          updatedAt: minutesAgo(minutes),
          messages: [
            {
              id: `${threadId}-1`,
              direction: "inbound",
              authorType: "guest",
              body: text,
              sentAt: minutesAgo(minutes),
            },
          ],
        } as never,
        k.nowIso,
      );
      await repo.upsertRequest(
        l.id,
        {
          id: `showcase-event-${kind}-${l.id}`,
          kind,
          insertedAt: minutesAgo(minutes),
          threadId,
          resolved: false,
          details: {
            checkIn: free.from,
            checkOut: free.to,
            nights,
            guests: guest.count,
            adults: guest.count,
            currency: "EUR",
            // Airbnb keeps its share before it pays the host
            payoutText: ((price?.minor ?? 0) * 0.845).toFixed(0).replace(/(\d\d)$/, ".$1"),
            guestName: guest.name,
            ...(kind === "reservation_request"
              ? {
                  respondBy: new Date(
                    Date.parse(minutesAgo(minutes)) + 24 * 3_600_000,
                  ).toISOString(),
                }
              : {}),
          },
        },
        k.nowIso,
      );
    };
    await ask(
      "sintra",
      "reservation_request",
      24,
      3,
      { name: "Johanna", language: "en", count: 4 },
      95,
      "Hi! We are four friends who want to walk in the hills for a long weekend. We are quiet and we would bring a small dog, if that is all right.",
    );
    await ask(
      "alfama",
      "inquiry",
      33,
      4,
      { name: "Marco", language: "it", count: 2 },
      41,
      "Buongiorno, la terrazza è privata o condivisa con altri ospiti?",
    );
  });
}

// ---- nights sold on a site without a connection ----------------------------------------------------

/** Holidu fills nights of the surf studio through its calendar, and one of them is sold twice. */
export async function seedCalendarLink(k: Kit): Promise<void> {
  const l = listingOf(k, "ericeira");
  const rt = l.roomTypes[0]!;
  await asSystem(k.db, k.orgId, async (tx) => {
    const near = await freeNights(tx, rt.id, dayFrom(k, 12), 3);
    const far = near && (await freeNights(tx, rt.id, near.to, 4));
    const shut = far && (await freeNights(tx, rt.id, far.to, 2));
    const both = staysOf(k, (b) => b.propertyId === l.id && b.arrival > dayFrom(k, 18))[0];
    const entries = [
      ...(near ? [{ ...near, kind: "stay" as const, summary: "Reservation 48213" }] : []),
      ...(far ? [{ ...far, kind: "stay" as const, summary: "Reservation 48977" }] : []),
      ...(shut ? [{ ...shut, kind: "closed" as const, summary: "Not available" }] : []),
      ...(both
        ? [
            {
              from: both.arrival,
              to: both.departure,
              kind: "stay" as const,
              summary: "Reservation 49120",
            },
          ]
        : []),
    ];
    const id = await openCalendarLink(k, tx, k.orgId, {
      propertyId: l.id,
      roomTypeId: rt.id,
      name: "Holidu",
      site: "holidu",
      url: "https://calendars.example.com/holidu/ericeira.ics",
      host: "calendars.example.com",
      takeClosed: true,
      reading: {
        entries,
        left: { ours: 0, repeating: 0, withoutNight: 0, unreadable: 0, tooMany: 0 },
        etag: null,
        lastModified: null,
      },
      userId: k.owner.id,
    });
    // there is nothing behind that address, so nobody should go and ask it
    await tx.execute(
      sql`update calendar_link set next_read_at = ${dayFrom(k, 360)}::date where id = ${id}`,
    );
  });
}

// ---- prices with a history ---------------------------------------------------------------------------

/** Prices people changed by hand in the last weeks, so that a night can say who, when and what. */
export async function seedPriceHistory(k: Kit): Promise<void> {
  const rui = k.team.rui?.id ?? k.owner.id;
  const changes = [
    // [listing, first day, nights, off or on top in percent, minimum stay, who, source, days ago]
    ["chiado", 26, 5, 12, null, rui, "manual", 9],
    ["chiado", 27, 3, 20, 3, k.owner.id, "bulk", 2],
    ["alfama", 45, 7, 15, null, k.owner.id, "bulk", 12],
    ["alfama", 47, 2, 25, 2, rui, "manual", 4],
    ["alfama", 18, 3, -10, 1, rui, "manual", 1],
  ] as const;
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzlePropertyRepository(tx, k.orgId);
    for (const [listing, from, nights, percent, minStay, by, source, ago] of changes) {
      const l = listingOf(k, listing);
      const { ratePlanId } = l.roomTypes[0]!;
      const now = await rawRows<{ date: string; rate: number }>(
        tx,
        sql`select date::text, (values->>'rate')::int as rate from rate_day
            where rate_plan_id = ${ratePlanId} and date >= ${dayFrom(k, from)}::date and date < ${dayFrom(k, from + nights)}::date`,
      );
      await repo.applyRateCells(
        l.id,
        now.map((n) => ({
          ratePlanId,
          date: n.date,
          values: {
            rate: Math.round((n.rate * (100 + percent)) / 10_000) * 100,
            ...(minStay === null ? {} : { minStay }),
          },
        })),
        source,
        by,
      );
      // what this very transaction has just written, and not moved back yet
      await tx.execute(
        sql`update rate_change set changed_at = ${new Date(Date.parse(k.nowIso) - ago * 86_400_000 - 1_800_000).toISOString()}::timestamptz
            where org_id = ${k.orgId} and changed_at = now()`,
      );
    }
  });
}

// ---- owners ----------------------------------------------------------------------------------------------

/** A receipt to approve with its paper, and an owner who can sign in and look. */
export async function seedOwnerPortal(k: Kit): Promise<void> {
  const alfama = listingOf(k, "alfama");
  await asSystem(k.db, k.orgId, async (tx) => {
    const owners = new DrizzleOwnerRepository(tx, k.orgId, k.crypto);
    const date = dayFrom(k, -2);
    const id = await owners.createExpense({
      propertyId: alfama.id,
      unitId: null,
      date,
      category: "maintenance",
      vendor: "Vidraria do Bairro",
      description: "New glass for the terrace door",
      amountMinor: 14500,
      currency: "EUR",
      rebillable: true,
      rebillReason: null,
      submittedBy: k.team.rui?.id ?? k.owner.id,
      maintenanceIssueId: null,
    });
    await owners.keepReceipt(
      id,
      alfama.id,
      {
        name: "vidraria-do-bairro.pdf",
        type: "application/pdf",
        bytes: textPdf(
          [
            "Vidraria do Bairro",
            "Receipt 2214",
            "",
            `Date: ${date}`,
            "Work at: Beco do Miradouro 12, Lisbon",
            "",
            "Glass for a terrace door, cut and fitted      117.89 EUR",
            "VAT 23 %                                       27.11 EUR",
            "Total                                         145.00 EUR",
            "",
            "Invented for the showcase: not a real receipt.",
          ],
          { title: "Receipt 2214" },
        ),
      },
      k.team.rui?.id ?? k.owner.id,
    );
    const helena = (await owners.listOwners()).find((o) => o.email === "helena@example.com");
    if (!helena?.groupId) return;
    const identity = new DrizzleIdentityRepository(tx);
    const made = await new IdentityService({
      repo: identity,
      hasher: argon2Hasher,
      totp: totpVerifier,
      crypto: k.crypto,
      mailer: k.mailer,
      clock: k.clock,
    }).createPasswordlessUser({
      email: `helena${k.stamp}@casaatlantico.example`,
      name: helena.name,
      locale: "en",
    });
    if (!made.ok) throw new Error(made.error.message);
    const user = made.value;
    await identity.createGrant({
      id: Id.next(),
      orgId: k.orgId as Id,
      subjectType: "user",
      subjectId: user.id,
      roleKey: "owner",
      customRoleId: null,
      scopeType: "group",
      scopeId: helena.groupId as Id,
      overrides: null,
      expiresAt: null,
      createdBy: k.owner.id as Id,
    });
    await owners.linkPortalUser(helena.id, user.id);
  });
}

// ---- pages to look at ----------------------------------------------------------------------------------------

/** Links to the pages of a guest, a cleaner and an owner, for whoever tries the showcase. */
export async function pagesToTry(
  k: Kit,
): Promise<Record<"guest" | "cleaner" | "owner", string | null>> {
  return asSystem(k.db, k.orgId, async (tx) => {
    const engine = new DrizzleBookingEngineRepository(tx, k.orgId, k.crypto);
    const soon = staysOf(k, (b) => b.channel === "direct" && b.arrival > dayFrom(k, 0))[0];
    const token = soon ? await engine.stayToken(soon.id, k.nowIso) : null;
    const [rosa] = await rawRows<{ id: string }>(
      tx,
      sql`select id from cleaner where archived_at is null order by name desc limit 1`,
    );
    const page =
      rosa && (await new DrizzleCleaningRepository(tx, k.orgId, k.crypto).token(rosa.id));
    // owners sign in with a link from a mail; this one works once, within thirty days
    const [helena] = await rawRows<{ userId: string; email: string }>(
      tx,
      sql`select u.id as "userId", u.email from owner o join "user" u on u.id = o.user_id
          where o.org_id = ${k.orgId} limit 1`,
    );
    const signIn = k.crypto.randomToken(32);
    if (helena)
      await new DrizzleIdentityRepository(tx).createMagicLink({
        id: Id.next(),
        email: helena.email,
        purpose: "owner_portal",
        tokenHash: k.crypto.sha256Hex(signIn),
        payload: { userId: helena.userId },
        expiresAt: k.clock
          .now()
          .add({ hours: 30 * 24 })
          .toString(),
        usedAt: null,
      });
    return {
      guest: token ? `${k.appUrl}/guest?token=${token}` : null,
      cleaner: page ? `${k.appUrl}/clean/${page}` : null,
      owner: helena ? `${k.appUrl}/api/v1/auth/magic?token=${signIn}` : null,
    };
  });
}
