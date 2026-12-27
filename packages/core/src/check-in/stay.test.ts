import { describe, expect, it } from "vitest";
import {
  checkInOf,
  DEFAULT_CHECK_IN,
  ownEmail,
  personFrom,
  type CheckInSettings,
  type CheckInStay,
} from "./index.js";
import { complete, guest } from "./people.fixtures.js";

const NOW = "2026-12-29T18:00:00.000Z";
const print = (text: string): string => text;
const stay = (over: Partial<CheckInStay> = {}): CheckInStay => ({
  bookingId: "b",
  channel: null,
  country: "PT",
  timezone: "Europe/Lisbon",
  arrivalDate: "2026-12-29",
  departureDate: "2027-01-03",
  checkInTime: "15:00",
  booked: 2,
  known: [{ firstName: "Mateus", surname: "Silva", email: "mateus@example.com" }],
  older: [],
  arrivalTime: null,
  arrivalUnknown: false,
  coming: null,
  party: null,
  people: [],
  forgotten: false,
  released: false,
  agreement: null,
  filed: null,
  ...over,
});
const registering: CheckInSettings = { ...DEFAULT_CHECK_IN, register: true, holdCode: true };
const at = (s: CheckInStay, settings = registering, now = NOW) =>
  checkInOf(s, settings, now, print);

describe("a stay's check-in", () => {
  it("knows whoever booked where only names are asked", () => {
    const alone = at(stay({ booked: 1, arrivalUnknown: true }), DEFAULT_CHECK_IN);
    expect(alone.authority).toBeNull();
    expect(alone.filing).toBeNull();
    expect(alone.progress.done).toBe(true);
    const two = at(stay({ arrivalUnknown: true }), DEFAULT_CHECK_IN);
    expect(two.progress.next).toBe("guests");
    expect(two.progress.guestsLeft).toBe(1);
  });

  it("counts the names an older form wrote down, where only names are asked", () => {
    const older = [
      { firstName: "Mateus", surname: "Silva" },
      { firstName: "Rita", surname: "Silva" },
    ];
    expect(at(stay({ older, arrivalTime: "18:30" }), DEFAULT_CHECK_IN).progress.done).toBe(true);
    expect(at(stay({ older, arrivalTime: "18:30" })).progress.guestsLeft).toBe(2);
  });

  it("asks for everyone where the law does, whoever booked included", () => {
    const v = at(stay({ arrivalTime: "18:30" }));
    expect(v.authority).toBe("siba");
    expect(v.progress.guestsLeft).toBe(2);
    expect(v.held).toBe(true);
    expect(v.filing!.state).toBe("answers");
  });

  it("leaves out whoever came before the host began to report with us", () => {
    const since = (registerFrom: string) => ({ ...registering, registerFrom });
    expect(at(stay(), since("2026-12-30"))).toMatchObject({ authority: null, filing: null });
    expect(at(stay({ country: null }), since("2026-12-30")).countryMissing).toBe(false);
    expect(at(stay(), since("2026-12-29")).filing!.state).toBe("answers");
  });

  it("is only names in a country whose rule we do not know, and says when none is given", () => {
    expect(at(stay({ country: "DE" })).authority).toBeNull();
    expect(at(stay({ country: "DE" })).countryMissing).toBe(false);
    expect(at(stay({ country: null })).countryMissing).toBe(true);
    expect(at(stay({ country: null }), DEFAULT_CHECK_IN).countryMissing).toBe(false);
  });

  it("can be sent once everybody is complete and they have come", () => {
    const people = [complete("a"), complete("b", { nationality: "PT" })];
    const v = at(stay({ arrivalTime: "18:30", people }));
    expect(v.progress.done).toBe(true);
    expect(v.held).toBe(false);
    expect(v.filing).toMatchObject({ state: "open", people: 1 });
    expect(at(stay({ people }), registering, "2026-12-28T10:00:00Z").filing!.state).toBe("later");
    // a third is booked and nobody has said anything about them
    expect(at(stay({ people, booked: 3 })).filing!.state).toBe("answers");
    expect(at(stay({ people, booked: 3, coming: 2 })).filing!.state).toBe("open");
    const locals = people.map((p) => ({ ...p, nationality: "PT" }));
    expect(at(stay({ people: locals })).filing!.state).toBe("nobody");
  });

  it("notices when something the authority was told has changed", () => {
    const people = [complete("a"), complete("b")];
    const sent = at(stay({ people })).filing!.fingerprint;
    const now = (over: Partial<CheckInStay>) =>
      at(stay({ people, filed: { fingerprint: sent }, ...over })).filing!.state;
    expect(now({})).toBe("filed");
    expect(now({ departureDate: "2027-01-04" })).toBe("changed");
    expect(now({ people: [people[0]!, complete("b", { documentNumber: "X1" })] })).toBe("changed");
    // SIBA is not told the phone, nor when they come through the door
    expect(now({ people: [people[0]!, complete("b", { phone: "+351 912 345 678" })] })).toBe(
      "filed",
    );
    expect(now({ arrivalTime: "20:00" })).toBe("filed");
  });

  it("tells Spain when the address changed that the others share", () => {
    const spain = { country: "ES", timezone: "Europe/Madrid" };
    const people = [complete("a"), complete("b")];
    const sent = at(stay({ ...spain, people })).filing!.fingerprint;
    const moved = [complete("a", { address: "Hauptstraße 1" }), people[1]!];
    expect(at(stay({ ...spain, people: moved, filed: { fingerprint: sent } })).filing!.state).toBe(
      "changed",
    );
  });

  it("is still done when the law made us delete the answers", () => {
    const v = at(
      stay({ country: "IT", arrivalTime: "18:30", forgotten: true, filed: { fingerprint: "x" } }),
    );
    expect(v.progress.done).toBe(true);
    expect(v.held).toBe(false);
    expect(v.filing!.state).toBe("filed");
  });

  it("wants a new signature for new dates", () => {
    const rules: CheckInSettings = {
      ...DEFAULT_CHECK_IN,
      arrival: false,
      names: false,
      rules: { ask: true, draw: true, texts: { en: "Be kind." } },
    };
    const agreement = { arrivalDate: "2026-12-29", departureDate: "2027-01-03" };
    expect(at(stay({ agreement }), rules).progress.done).toBe(true);
    const moved = at(stay({ agreement, departureDate: "2027-01-05" }), rules);
    expect(moved.progress.next).toBe("rules");
    expect(moved.signedBefore).toBe(true);
  });

  it("lets them in when the team says so", () => {
    expect(at(stay({ released: true })).held).toBe(false);
  });

  it("keeps the code from nobody who has been there since the day before yesterday", () => {
    const on = (now: string) => at(stay(), registering, now).held;
    // still on the way, late in the night after the first day
    expect(on("2026-12-30T02:00:00.000Z")).toBe(true);
    expect(on("2026-12-31T02:00:00.000Z")).toBe(false);
    // the day is the listing's own
    const tokyo = stay({ timezone: "Asia/Tokyo" });
    expect(at(tokyo, registering, "2026-12-30T14:59:00.000Z").held).toBe(true);
    expect(at(tokyo, registering, "2026-12-30T15:00:00.000Z").held).toBe(false);
  });
});

describe("on Airbnb", () => {
  const everything: CheckInSettings = {
    arrival: true,
    names: true,
    register: true,
    registerFrom: null,
    rules: { ask: true, draw: true, texts: { en: "Be kind." } },
    holdCode: true,
  };
  const airbnb = { channel: "AirBNB", arrivalTime: "18:30" };

  it("asks only what the law asks for, and holds the code for nothing else", () => {
    const v = at(stay(airbnb), everything);
    expect(v.progress.steps.map((s) => s.step)).toEqual(["arrival", "guests"]);
    expect(v.leftOut).toEqual(["rules"]);
    expect(v.mayLink).toBe(true);
    expect(v.held).toBe(true);
    // the hour is still open, and is no reason to keep somebody out
    const people = [complete("a"), complete("b")];
    const late = at(stay({ ...airbnb, arrivalTime: null, people }), everything);
    expect(late.progress.done).toBe(false);
    expect(late.held).toBe(false);
  });

  it("asks for no names and holds nothing where no law does", () => {
    const v = at(stay({ ...airbnb, country: "DE" }), everything);
    expect(v.progress.steps.map((s) => s.step)).toEqual(["arrival"]);
    expect(v.leftOut).toEqual(["names", "rules", "hold"]);
    expect(v.mayLink).toBe(false);
    expect(v.held).toBe(false);
  });

  it("may have a signature for a month", () => {
    const month = { ...airbnb, departureDate: "2027-01-26" };
    expect(at(stay(month), everything).leftOut).toEqual([]);
    expect(at(stay({ ...month, departureDate: "2027-01-25" }), everything).leftOut).toEqual([
      "rules",
    ]);
  });

  it("leaves nothing out on other channels", () => {
    for (const channel of ["BookingCom", "direct", null]) {
      const v = at(stay({ channel, country: "DE" }), everything);
      expect(v.leftOut).toEqual([]);
      expect(v.held).toBe(true);
    }
  });
});

describe("what the booking already knows", () => {
  it("starts the form, but for an address that belongs to the channel", () => {
    expect(ownEmail("ana-x7@guest.airbnb.com")).toBeNull();
    expect(ownEmail("arose.123@guest.booking.com")).toBeNull();
    expect(ownEmail("x@m.expediapartnercentral.com")).toBeNull();
    expect(ownEmail("x@messages.homeaway.com")).toBeNull();
    expect(ownEmail("ana@guesthouse.pt")).toBe("ana@guesthouse.pt");
    expect(ownEmail("ana@booking.com")).toBe("ana@booking.com");
    expect(personFrom("a", { firstName: "Ana" })).toEqual(guest("a", { firstName: "Ana" }));
  });
});
