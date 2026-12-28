/**
 * What changed after a statement went out (spec 17 §17.2, STMT-4 and OWN-2). A sent statement stays as
 * it is; the next one puts right what the reservations say differently by now: a stay that was cancelled
 * or priced anew, one that came in late, a fee that the channel reported afterwards.
 *
 * A correction is worth exactly what the statement would have paid differently, had it known: the
 * accommodation less the channel's fee, the tax it withheld and the manager's own commission. Taking a
 * cancelled night back at its full price would have the owner pay for a night they never earned that
 * much on.
 *
 * Persona: the `finance` manager, and the `owner` who asks why last month changed.
 */
import { basisOf, cleaningToOwner, feeFor, vatOn, type Takings } from "./statement.js";
import type { StatementLineLike } from "./statement-view.js";
import type {
  AgreementTerms,
  StatementAdjustment,
  StatementNight,
  StatementSegmentSummary,
} from "./types.js";

/** One night as a statement billed it, or as it would be billed today. */
export interface NightValue extends Takings {
  bookingId: string;
  date: string;
  /** The owner's part of the cleaning fee. */
  cleaning: number;
  guest: string;
  channel: string;
}

export interface SentStatement {
  id: string;
  period: { from: string; to: string };
  /** The versions it was worked out with, each with the days it was in force: frozen with the statement. */
  segments: readonly StatementSegmentSummary[];
  nights: readonly NightValue[];
}

/** What other statements put right already, in the order they did. */
export interface EarlierCorrection {
  statementId: string;
  bookingId: string;
  amountMinor: number;
  /** The words of its line: a stay that came in late and went again is on no other. */
  description: string;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const none = (): Takings => ({ gross: 0, commission: 0, withheld: 0 });
const add = (a: Takings, b: Takings, sign = 1): Takings => ({
  gross: a.gross + sign * b.gross,
  commission: a.commission + sign * b.commission,
  withheld: a.withheld + sign * b.withheld,
});
const total = (nights: readonly NightValue[]): Takings =>
  nights.reduce<Takings>((a, n) => add(a, n), none());

/** The nights a statement billed, read back from its own lines. */
export function billedNights(lines: readonly StatementLineLike[]): NightValue[] {
  const by = new Map<string, NightValue>();
  for (const l of lines) {
    if (!l.bookingId) continue;
    const key = `${l.bookingId}:${l.date}`;
    const n = by.get(key) ?? {
      bookingId: l.bookingId,
      date: l.date,
      ...none(),
      cleaning: 0,
      guest: "",
      channel: "",
    };
    if (l.kind === "booking_revenue") {
      const [, guest = "", channel = ""] = /^(.*) · (.*) · night \S+$/.exec(l.description) ?? [];
      n.gross += l.amountMinor;
      n.guest = guest;
      n.channel = channel;
    } else if (l.kind === "ota_commission") n.commission -= l.amountMinor;
    else if (l.kind === "withheld_tax") n.withheld -= l.amountMinor;
    else if (l.kind === "cleaning") n.cleaning += l.amountMinor;
    else continue;
    by.set(key, n);
  }
  return [...by.values()];
}

/** What the owner gets of some nights, line by line. */
interface Worth extends Takings {
  cleaning: number;
  fee: number;
  vat: number;
}
const paid = (w: Worth): number => w.gross - w.commission - w.withheld + w.cleaning - w.fee - w.vat;

type Why = "gone" | "added" | "price" | "fee" | "restored";

export function corrections(input: {
  statements: readonly SentStatement[];
  /** Every version of the agreement: cleaning fees and VAT are not repeated on a statement. */
  versions: readonly AgreementTerms[];
  /** The nights as the reservations stand now, looked up for the rooms of one version. */
  nightsNow: (version: number) => readonly StatementNight[];
  corrected: readonly EarlierCorrection[];
  /** The day the corrections are written on. */
  date: string;
  currency: string;
}): StatementAdjustment[] {
  const out: StatementAdjustment[] = [];
  const terms = new Map(input.versions.map((v) => [v.version, v]));
  for (const st of input.statements.slice().sort((a, b) => cmp(a.period.from, b.period.from))) {
    const earlier = input.corrected.filter((c) => c.statementId === st.id);
    const segments = st.segments.flatMap((s) => {
      const t = terms.get(s.version);
      return t ? [{ ...s, vat: t.vat, cleaningFees: t.cleaningFees }] : [];
    });
    type Segment = (typeof segments)[number];
    const inside = (s: Segment, date: string) => date >= s.from && date < s.to;
    const then = new Map(st.nights.map((n) => [`${n.bookingId}:${n.date}`, n]));

    const now = segments.flatMap((s) =>
      input
        .nightsNow(s.version)
        .filter((n) => inside(s, n.date))
        .map((n): NightValue => {
          const was = then.get(`${n.bookingId}:${n.date}`);
          // a guess at the channel's fee is no news about a night whose price has not changed
          const guessed = n.otaCommissionKind === "estimate" && was?.gross === n.amountMinor;
          return {
            bookingId: n.bookingId,
            date: n.date,
            gross: n.amountMinor,
            commission: guessed ? was.commission : n.otaCommissionMinor,
            withheld: n.withheldTaxMinor,
            cleaning: cleaningToOwner(s.cleaningFees, n.cleaningFeeMinor, input.currency),
            guest: n.guestLabel,
            channel: n.channel,
          };
        }),
    );

    const ids = new Set([...st.nights, ...now, ...earlier].map((n) => n.bookingId));
    const stays = [...ids].flatMap((id) => {
      const of = (all: readonly NightValue[]) =>
        all.filter((n) => n.bookingId === id).sort((a, b) => cmp(a.date, b.date));
      const [before, after] = [of(st.nights), of(now)];
      const done = earlier.filter((c) => c.bookingId === id);
      const same = nightsThatChanged(before, after).length === 0;
      return same && done.length === 0 ? [] : [{ id, before, after, done }];
    });
    // what was put right first is worked out first again, so that its amount comes out the same
    const turn = (s: (typeof stays)[number]) => (s.done[0] ? earlier.indexOf(s.done[0]) : Infinity);
    stays.sort((a, b) => (turn(a) === turn(b) ? cmp(a.id, b.id) : turn(a) - turn(b)));

    const standing = new Map(
      segments.map((s) => [s.version, total(st.nights.filter((n) => inside(s, n.date)))]),
    );
    for (const stay of stays) {
      const diff: Worth = { ...none(), cleaning: 0, fee: 0, vat: 0 };
      for (const s of segments) {
        const before = stay.before.filter((n) => inside(s, n.date));
        const after = stay.after.filter((n) => inside(s, n.date));
        const change = add(total(after), total(before), -1);
        const old = standing.get(s.version) ?? none();
        const next = add(old, change);
        standing.set(s.version, next);
        // a percentage is the stay's own; a band and a rent follow from all the nights together
        const [from, to] =
          s.model.kind === "commission_pct" ? [total(before), total(after)] : [old, next];
        const fee = (t: Takings) =>
          feeFor(s.model, basisOf(s.commissionBasis, t), t, { num: 1, den: 1 }, input.currency).fee;
        const [feeBefore, feeAfter] = [fee(from), fee(to)];
        Object.assign(diff, add(diff, change));
        const cleaning = (ns: NightValue[]) => ns.reduce((a, n) => a + n.cleaning, 0);
        diff.cleaning += cleaning(after) - cleaning(before);
        diff.fee += feeAfter - feeBefore;
        diff.vat += vatOn(s, feeAfter, input.currency) - vatOn(s, feeBefore, input.currency);
      }
      const done = stay.done.reduce((a, c) => a + c.amountMinor, 0);
      const amountMinor = paid(diff) - done;
      if (amountMinor === 0) continue;
      const changed = nightsThatChanged(stay.before, stay.after);
      const any = stay.after[0] ?? stay.before[0] ?? named(stay.done, st.period.from);
      const why = reasonOf(stay.before, stay.after);
      const month = st.period.from.slice(0, 7);
      out.push({
        id: `restate:${st.id}:${stay.id}:${String(stay.done.length)}`,
        kind: "restatement",
        date: input.date,
        description: `${any.guest} · ${any.channel} · ${WORDS[why]} after the statement of ${month}`,
        amountMinor,
        originStatementId: st.id,
        originBookingId: stay.id,
        detail: {
          why,
          period: st.period.from,
          from: changed[0] ?? any.date,
          nights: changed.length,
          accommodation: diff.gross,
          channelFee: -diff.commission,
          withheld: -diff.withheld,
          cleaning: diff.cleaning,
          managementFee: -diff.fee,
          feeVat: -diff.vat,
          ...(done === 0 ? {} : { before: done }),
        },
      });
    }
  }
  return out;
}

/** The guest and the channel of a stay that only an earlier correction still tells of. */
function named(done: readonly EarlierCorrection[], date: string) {
  const [, guest = "", channel = ""] = /^(.*) · (.*) · /.exec(done[0]?.description ?? "") ?? [];
  return { guest, channel, date };
}

const WORDS: Record<Why, string> = {
  gone: "cancelled or moved",
  added: "added",
  price: "changed",
  fee: "channel fee reported",
  restored: "back as it was",
};

const facts = (n: NightValue) => JSON.stringify([n.gross, n.commission, n.withheld, n.cleaning]);

function nightsThatChanged(before: readonly NightValue[], after: readonly NightValue[]): string[] {
  const was = new Map(before.map((n) => [n.date, facts(n)]));
  const is = new Map(after.map((n) => [n.date, facts(n)]));
  return [...new Set([...was.keys(), ...is.keys()])]
    .filter((d) => was.get(d) !== is.get(d))
    .sort(cmp);
}

function reasonOf(before: readonly NightValue[], after: readonly NightValue[]): Why {
  if (after.length === 0) return "gone";
  if (before.length === 0) return "added";
  if (nightsThatChanged(before, after).length === 0) return "restored";
  const prices = (ns: readonly NightValue[]) =>
    ns.map((n) => `${n.date}:${String(n.gross)}`).join();
  return prices(before) === prices(after) ? "fee" : "price";
}
