import {
  channelTitle,
  firstOfMonth,
  lastDay,
  readLine,
  readNotes,
  statementReservations,
  type LineFacts,
  type NoteFacts,
  type StatementSegmentSummary,
} from "@pms/core";
import { statementLanguage, statementWords, type StatementWords } from "./statement-words.js";

/** How the reader's amounts and days are written: the page and the paper each bring their own. */
export interface PaperFormat {
  money: (minor: number) => string;
  /** "14 Nov" */
  day: (iso: string) => string;
  /** "18.5%" from 1850 */
  percent: (bps: number) => string;
}

export interface PaperLine {
  id: string;
  kind: string;
  date: string;
  description: string;
  amountMinor: number;
  bookingId: string | null;
  expenseId: string | null;
  blockId: string | null;
  adjustmentId: string | null;
  basis: Record<string, unknown>;
}

export interface PaperStay {
  bookingId: string;
  guest: string;
  channel: string;
  arrival: string | null;
  departure: string | null;
  nights: string;
  /** The nights in this period, and those of the whole stay. */
  count: number;
  of: number;
  accommodationMinor: number;
  channelFeeMinor: number;
  estimated: boolean;
  netMinor: number;
}

/** Everything that is not a stay: a cost, a fee, a correction, the balance of the statement before. */
export interface PaperItem {
  id: string;
  kind: string;
  date: string;
  what: string;
  detail: string | null;
  amountMinor: number;
  expenseId: string | null;
  bookingId: string | null;
  /** The line somebody wrote by hand that this comes from. */
  writtenId: string | null;
  /** The statement it puts right. */
  originStatementId: string | null;
}

export interface StatementPaper {
  period: string;
  stays: PaperStay[];
  items: PaperItem[];
  /** Every line as it was worked out, for whoever wants to check the sum. */
  every: PaperItem[];
  sum: Array<{ key: string; label: string; amountMinor: number }>;
  dueMinor: number;
  payableMinor: number;
  /** Not paid now, and put on or taken off the next statement. */
  carriedMinor: number;
  terms: string[];
  /** What an owner should know about this statement. */
  notes: PaperNote[];
  /** What somebody of the team should look at before it goes out. */
  flags: PaperNote[];
}
export interface PaperNote {
  is: NoteFacts["is"];
  text: string;
}

export interface PaperSource {
  periodFrom: string;
  periodTo: string;
  totals: Record<string, number>;
  segments: unknown[];
  warnings: string[];
  anomalies: string[];
  lines: PaperLine[];
}

const dateLocale = (locale: string): string => (locale.startsWith("en") ? "en-GB" : locale);

/** "November 2026", or "1–15 November 2026" when the statement is for half a month. */
export function periodName(from: string, to: string, locale: string): string {
  const [first, last] = [from, lastDay(to)].map((d) => new Date(`${d}T00:00:00Z`)) as [Date, Date];
  const whole =
    from.endsWith("-01") &&
    to.endsWith("-01") &&
    first.getUTCMonth() === last.getUTCMonth() &&
    first.getUTCFullYear() === last.getUTCFullYear();
  const text = new Intl.DateTimeFormat(dateLocale(locale), {
    ...(whole ? {} : { day: "numeric" }),
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(first, last);
  return whole ? text : firstOfMonth(text, locale);
}

/**
 * A statement as its reader sees it (spec 17 §17.2, STMT-11): the stays, everything else, how it adds
 * up, what was agreed and what is worth knowing, in the reader's language. The console, the owner's
 * portal and the PDF are drawn from this one reading, so none of them can say something else.
 */
export function statementPaper(st: PaperSource, locale: string, f: PaperFormat): StatementPaper {
  const w = statementWords(locale);
  const write = wording(w, locale, f);
  const total = (key: string) => Number(st.totals[key] ?? 0);
  const every = st.lines.map((l) => write.item(l));
  const guessed = new Set(
    st.lines.flatMap((l) => {
      const facts = readLine(l);
      return facts.is === "channel_fee" && facts.estimated && l.bookingId ? [l.bookingId] : [];
    }),
  );
  const sum: StatementPaper["sum"] = [
    { key: "accommodation", label: w.accommodation, amountMinor: total("grossRevenue") },
    { key: "channelFees", label: w.channelFees, amountMinor: -total("otaCommission") },
    { key: "withheld", label: w.withheld, amountMinor: -total("withheldTax") },
    { key: "cleaning", label: w.cleaning, amountMinor: total("cleaning") },
    {
      key: "managementFee",
      label: total("managementFee") < 0 ? w.topUp : w.managementFee,
      amountMinor: -total("managementFee"),
    },
    { key: "feeVat", label: w.feeVat, amountMinor: -total("feeVat") },
    { key: "expenses", label: w.expenses, amountMinor: -total("expenses") },
    { key: "ownerStays", label: w.ownerStays, amountMinor: -total("ownerStays") },
    { key: "corrections", label: w.corrections, amountMinor: total("adjustments") },
    { key: "balance", label: w.balance, amountMinor: total("openingBalance") },
    { key: "released", label: w.released, amountMinor: total("holdBackReleased") },
    { key: "heldBack", label: w.heldBack, amountMinor: -total("holdBackRetained") },
  ];
  const notes = readNotes([...st.anomalies, ...st.warnings]);
  return {
    period: periodName(st.periodFrom, st.periodTo, locale),
    stays: statementReservations(st.lines).map((r) => {
      const all = r.arrival && r.departure ? nightsBetween(r.arrival, r.departure) : r.nights;
      return {
        bookingId: r.bookingId,
        guest: write.guest(r.guest),
        channel: channelTitle(r.channel),
        arrival: r.arrival,
        departure: r.departure,
        nights: all === r.nights ? w.nights(all) : w.nightsOf(r.nights, all),
        count: r.nights,
        of: all,
        accommodationMinor: r.accommodationMinor,
        channelFeeMinor: r.channelFeeMinor,
        estimated: guessed.has(r.bookingId),
        netMinor: r.netMinor,
      };
    }),
    items: together(st.lines, every, w),
    every,
    // a zero says nothing, but for the two everybody looks for
    sum: sum
      .filter((s) => s.amountMinor !== 0 || s.key === "accommodation" || s.key === "managementFee")
      .map((s) => ({ ...s, amountMinor: s.amountMinor === 0 ? 0 : s.amountMinor })),
    dueMinor: total("netDue"),
    payableMinor: total("payable"),
    carriedMinor: total("carriedForward"),
    terms: (st.segments as StatementSegmentSummary[]).map((s, _, all) =>
      all.length > 1
        ? `${f.day(s.from)} – ${f.day(lastDay(s.to))}: ${write.terms(s)}`
        : write.terms(s),
    ),
    notes: notes.flatMap((n) => write.note(n, "owner")),
    flags: notes.flatMap((n) => write.note(n, "team")),
  };
}

const nightsBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The lines beside the stays, with what belongs together on one: the cleaning fees of all stays, and the
 * nights of one owner stay. Expenses, markups, fees and corrections keep a line each (EXP-2).
 */
function together(lines: PaperLine[], every: PaperItem[], w: StatementWords): PaperItem[] {
  const out: PaperItem[] = [];
  const groups = new Map<string, { item: PaperItem; n: number }>();
  lines.forEach((l, i) => {
    const item = every[i]!;
    if (l.kind === "booking_revenue" || l.kind === "ota_commission" || l.kind === "withheld_tax")
      return;
    const group =
      l.kind === "cleaning"
        ? "cleaning"
        : l.kind === "owner_stay"
          ? `${l.blockId ?? ""}:${String(l.amountMinor === 0)}`
          : null;
    if (group === null) {
      out.push(item);
      return;
    }
    const known = groups.get(group);
    if (!known) {
      const first = { ...item, bookingId: null };
      groups.set(group, { item: first, n: 1 });
      out.push(first);
      return;
    }
    known.n += 1;
    known.item.amountMinor += l.amountMinor;
    known.item.detail = item.detail;
  });
  for (const [key, g] of groups)
    g.item.what = key === "cleaning" ? w.cleaningOf(g.n) : `${w.ownerStay} · ${w.nights(g.n)}`;
  return out;
}

function wording(w: StatementWords, locale: string, f: PaperFormat) {
  // names, days and amounts keep their own direction inside an Arabic sentence
  const arabic = statementLanguage(locale) === "ar";
  const put = (text: string) => (arabic ? `\u2068${text}\u2069` : text);
  const money = (minor: number) => put(f.money(minor));
  const percent = (bps: number) => put(f.percent(bps));
  const day = (iso: string) => put(f.day(iso));
  const month = (iso: string) =>
    put(
      new Intl.DateTimeFormat(dateLocale(locale), {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(`${iso}T00:00:00Z`)),
    );
  /** "Guest ." is what a statement prints of a reservation without a name. */
  const guest = (label: string) => {
    const name = label.replace(/ \.$/, "").trim();
    return name === "" || name === "Guest" ? w.paper.guest : name;
  };
  const category = (key: string) => w.category[key as keyof StatementWords["category"]] ?? key;
  const list = (parts: Array<string | null | false>) =>
    parts.filter((p): p is string => typeof p === "string" && p !== "").join(" · ") || null;
  const whose = (name: string, channel: string) =>
    name === "" && channel === "" ? "" : `${put(guest(name))} · ${put(channelTitle(channel))}`;

  const say = (facts: LineFacts, amountMinor: number): { what: string; detail: string | null } => {
    switch (facts.is) {
      case "night":
        return { what: whose(facts.guest, facts.channel), detail: w.accommodation };
      case "channel_fee":
        return {
          what: `${w.channelFee} · ${put(channelTitle(facts.channel))}`,
          detail: facts.estimated ? w.estimated : null,
        };
      case "withheld_tax":
        return { what: w.withheldBy(put(channelTitle(facts.channel))), detail: null };
      case "cleaning":
        return {
          what: w.cleaning,
          detail: facts.ownerBps === 10_000 ? null : w.cleaningShare(percent(facts.ownerBps)),
        };
      case "fee":
        return fee(facts, amountMinor);
      case "fee_vat":
        return { what: w.feeVat, detail: percent(facts.rateBps) };
      case "expense":
        return {
          what: `${category(facts.category)} · ${put(facts.text)}`,
          detail: list([facts.late && w.late, !facts.receipt && w.noReceipt]),
        };
      case "markup":
        return {
          what: w.markup(category(facts.category)),
          detail: w.markupAgreed(percent(facts.rateBps)),
        };
      case "owner_stay":
        return {
          what: w.ownerStay,
          detail: facts.free ? w.stayFree(facts.used ?? 0, facts.allowance) : w.stayCharged,
        };
      case "balance_forward":
        return { what: w.balance, detail: amountMinor < 0 ? w.balanceOwed : w.balanceKept };
      case "hold_back":
        return { what: w.heldBack, detail: w.heldBackOf(percent(facts.rateBps)) };
      case "hold_back_released":
        return { what: w.released, detail: w.releasedFrom };
      case "correction":
        return correction(facts);
      case "written":
        return { what: put(facts.text), detail: null };
    }
  };

  const fee = (facts: Extract<LineFacts, { is: "fee" }>, amountMinor: number) => {
    const part = facts.days < facts.ofDays && w.forDays(facts.days, facts.ofDays);
    if (facts.model === "guaranteed_rent")
      return amountMinor > 0
        ? { what: w.topUp, detail: list([w.topUpOf(money(facts.rentMinor)), part]) }
        : { what: w.managementFee, detail: list([w.feeRent(money(facts.rentMinor)), part]) };
    if (facts.model === "fixed_fee")
      return { what: w.managementFee, detail: list([w.feeFixed, part]) };
    const of = facts.model === "tiered" ? w.feeBand : w.feeOf;
    return {
      what: w.managementFee,
      detail: of(percent(facts.rateBps), money(facts.basisMinor), facts.of),
    };
  };

  const correction = (facts: Extract<LineFacts, { is: "correction" }>) => {
    if (!facts.parts || !facts.period)
      return {
        what: w.whyUnknown[facts.why === "gone" ? "gone" : "price"],
        detail: day(facts.from),
      };
    const parts = Object.entries(facts.parts)
      .filter(([, minor]) => minor !== 0)
      .map(([part, minor]) => {
        const amount = part === "before" ? -minor : minor;
        return `${w.parts[part as keyof StatementWords["parts"]]} ${put(`${amount > 0 ? "+" : ""}${f.money(amount)}`)}`;
      });
    return {
      what: `${whose(facts.guest, facts.channel)}: ${w.why[facts.why](month(facts.period))}`,
      detail: list([
        facts.nights > 0 && `${w.nights(facts.nights)}, ${day(facts.from)}`,
        parts.join(", "),
      ]),
    };
  };

  return {
    guest,
    item: (l: PaperLine): PaperItem => {
      const facts = readLine(l);
      const { what, detail } = say(facts, l.amountMinor);
      const origin = l.basis.originStatementId;
      return {
        id: l.id,
        kind: l.kind,
        date: l.date,
        what: what || w.written,
        detail,
        amountMinor: l.amountMinor,
        expenseId: l.expenseId,
        bookingId: l.bookingId,
        writtenId: facts.is === "written" ? l.adjustmentId : null,
        originStatementId: typeof origin === "string" ? origin : null,
      };
    },
    terms: (s: StatementSegmentSummary): string => {
      const m = s.model;
      if (m.kind === "fixed_fee") return w.terms.fixed(money(m.amountMinor));
      if (m.kind === "guaranteed_rent") return w.terms.rent(money(m.amountMinor));
      if (m.kind === "commission_pct")
        return w.terms.percent(percent(m.rateBps), s.commissionBasis);
      const bands = m.tiers.map((b) =>
        b.uptoMinor === null
          ? w.terms.above(percent(b.rateBps))
          : w.terms.upTo(percent(b.rateBps), money(b.uptoMinor)),
      );
      return w.terms.bands(bands.join(arabic ? "، " : ", "), s.commissionBasis);
    },
    note: (n: NoteFacts, reader: "owner" | "team"): PaperNote[] => {
      const say = (text: string) => [{ is: n.is, text }];
      const team = (text: string) => (reader === "team" ? say(text) : []);
      switch (n.is) {
        case "estimated":
          return say(w.note.estimated(n.nights));
        case "below_minimum":
          return say(w.note.belowMinimum(money(n.netMinor), money(n.minimumMinor)));
        case "below_zero":
          return say(w.note.belowZero);
        case "no_agreement":
          return team(w.note.noAgreement(day(n.date)));
        case "revenue_moved":
          return team(w.note.revenueMoved(percent(Math.abs(n.percent) * 100), n.percent > 0));
        case "corrected":
          return team(w.note.corrected(money(n.amountMinor)));
        case "no_receipt":
          return team(w.note.noReceipt);
        case "written":
          return team(n.text);
      }
    },
  };
}
