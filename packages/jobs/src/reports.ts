import {
  addBooks,
  byText,
  changeBps,
  channelMix,
  DateRange,
  isReportWord,
  kpis,
  LocalDate,
  pace,
  pickup,
  ratioBps,
  reportTable,
  usualCommissionBps,
  yearBefore,
  type Crypto,
  type NamedRow,
  type OnTheBooks,
  type ReportKey,
  type ReportTable,
  type ReportWord,
  type RowSubject,
} from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleReportRepository,
  DrizzleTransactionRepository,
  type ChannelSum,
  type FactSum,
  type ReportSpan,
  type StayLine,
  type TransactionList,
  type Tx,
} from "@pms/db";

/** What somebody asks: which report, of which days and which listing, and whether they may read names. */
export interface ReportQuestion {
  key: ReportKey;
  period: DateRange;
  propertyId?: string | null;
  /** Today, where the listings are: what is booked ahead is counted from here. */
  today: LocalDate;
  /** `booking:read_pii`: without it a guest's name is not even opened. */
  names: boolean;
}

interface Sources {
  facts: DrizzleAnalyticsRepository;
  lists: DrizzleReportRepository;
  moves: DrizzleTransactionRepository;
  names: boolean;
  span: ReportSpan;
  today: string;
}
type Parts = Parameters<typeof reportTable>[1];
type Line = Parts["rows"][number];

const sumOf = <T>(rows: readonly T[], read: (row: T) => number): number =>
  rows.reduce((a, r) => a + read(r), 0);

/**
 * A sum of what every row has, and nothing when one has none: half of last year, or the budgets of
 * some listings, against all of this year's revenue would be a gain nobody made.
 */
const whole = <T>(rows: readonly T[], read: (row: T) => number | null): number | null =>
  rows.every((r) => read(r) !== null) ? sumOf(rows, (r) => read(r) ?? 0) : null;

/** One line of totals per currency, because two currencies are never added. */
function totalsOf<T extends { currency: string }>(
  rows: readonly T[],
  values: (rows: T[]) => NamedRow,
): Array<{ currency: string; values: NamedRow }> {
  const own = new Map<string, T[]>();
  for (const r of rows) own.set(r.currency, [...(own.get(r.currency) ?? []), r]);
  return [...own].map(([currency, of]) => ({ currency, values: values(of) }));
}

const reservation = (id: string): RowSubject => ({ kind: "reservation", id });
const listing = (id: string): RowSubject => ({ kind: "property", id });

/** Nights, occupancy, rates and revenue of some facts, as every report names them. */
function sales(rows: readonly FactSum[]): NamedRow {
  const k = kpis(rows);
  return {
    nights_available: k.roomsAvailable,
    nights_sold: k.roomsSold,
    occupancy: k.occupancyBps,
    adr: k.adrMinor,
    revpar: k.revparMinor,
    revenue: k.roomRevenueMinor,
  };
}
/** A month or a day before the listings were here has nothing to say. */
const hadRooms = (f: FactSum): boolean => f.roomsAvailable > 0 || f.roomsSold > 0;

/** The same days a year earlier. */
function yearEarlier(span: ReportSpan): { from: string; to: string } {
  const then = yearBefore(DateRange.of(LocalDate.parse(span.from), LocalDate.parse(span.to)));
  return { from: then.start.toString(), to: then.end.toString() };
}

/** The budgets of a month and a currency together, where every listing that was there has one. */
async function plannedByMonth(
  facts: DrizzleAnalyticsRepository,
  span: ReportSpan,
): Promise<Map<string, number>> {
  const own = new Map(
    (await facts.budgets(span)).map((b) => [`${b.month} ${b.propertyId}`, b.roomRevenueMinor]),
  );
  if (own.size === 0) return new Map();
  const planned = new Map<string, Array<number | null>>();
  for (const t of await facts.listingMonths(span)) {
    const at = `${t.month} ${t.currency}`;
    planned.set(at, [...(planned.get(at) ?? []), own.get(`${t.month} ${t.propertyId}`) ?? null]);
  }
  return new Map(
    [...planned].flatMap(([at, all]) => {
      const minor = whole(all, (x) => x);
      return minor === null ? [] : [[at, minor] as const];
    }),
  );
}

/** What every listing earned on the same days a year earlier, of those that were there all along. */
export const lastYearOf = async (
  facts: DrizzleAnalyticsRepository,
  span: ReportSpan,
): Promise<Map<string, number>> =>
  new Map(
    (await facts.facts({ ...span, ...yearEarlier(span), by: "property" }))
      .filter((f) => f.whole)
      .map((f) => [f.key, f.roomRevenueMinor]),
  );

const RUN: Readonly<Record<ReportKey, (s: Sources) => Promise<Parts>>> = {
  by_month: async ({ facts, span }) => {
    const months = (await facts.facts({ ...span, by: "month" })).filter(hadRooms);
    const id = (f: FactSum): string => `${f.key} ${f.currency}`;
    const before = new Map(
      (await facts.facts({ ...span, ...yearEarlier(span), by: "month" }))
        // five days of a month would make this one look like a triumph
        .filter((f) => f.whole && hadRooms(f))
        .map((f) => [id(f), f.roomRevenueMinor]),
    );
    const lastYear = (f: FactSum): number | null =>
      before.get(`${String(Number(f.key.slice(0, 4)) - 1)}${f.key.slice(4)} ${f.currency}`) ?? null;
    const planned = await plannedByMonth(facts, span);
    const compared = (own: readonly FactSum[]): NamedRow => {
      const then = whole(own, lastYear);
      return {
        last_year_revenue: then,
        change: changeBps(
          sumOf(own, (f) => f.roomRevenueMinor),
          then,
        ),
        budget: whole(own, (f) => planned.get(id(f)) ?? null),
      };
    };
    return {
      rows: months.map((f) => ({
        currency: f.currency,
        values: { month: f.key, ...sales([f]), ...compared([f]) },
      })),
      totals: totalsOf(months, (own) => ({ ...sales(own), ...compared(own) })),
    };
  },

  production_by_day: async ({ facts, span }) => {
    const days = (await facts.facts({ ...span, by: "day" })).filter(hadRooms);
    const line = (own: readonly FactSum[]): NamedRow => ({
      ...sales(own),
      all_revenue: sumOf(own, (f) => f.totalRevenueMinor),
    });
    return {
      rows: days.map((f) => ({ currency: f.currency, values: { day: f.key, ...line([f]) } })),
      totals: totalsOf(days, line),
    };
  },

  kpi_summary: async ({ facts, span }) => {
    const rows = await facts.league(span.from, span.to, span);
    const then = await lastYearOf(facts, span);
    const line = (own: typeof rows): NamedRow => {
      const k = kpis(own.flatMap((p) => p.facts));
      const before = whole(own, (p) => then.get(p.propertyId) ?? null);
      return {
        nights_available: k.roomsAvailable,
        nights_sold: k.roomsSold,
        occupancy: k.occupancyBps,
        adr: k.adrMinor,
        revpar: k.revparMinor,
        trevpar: k.trevparMinor,
        net_adr: k.netAdrMinor,
        direct_share: k.directShareBps,
        cancellation_rate: k.cancellationRateBps,
        revenue: k.roomRevenueMinor,
        last_year_revenue: before,
        change: changeBps(k.roomRevenueMinor, before),
        budget: whole(own, (p) => p.budgetRoomRevenueMinor),
      };
    };
    return {
      rows: rows.map((p) => ({
        currency: p.currency,
        about: listing(p.propertyId),
        values: { property: p.title, ...line([p]) },
      })),
      totals: totalsOf(rows, line),
    };
  },

  room_types: async ({ lists, span }) => {
    const rows = await lists.roomTypes(span);
    const all = new Map(
      totalsOf(rows, (own) => ({
        nights_sold: sumOf(own, (r) => r.nights),
        revenue: sumOf(own, (r) => r.revenueMinor),
      })).map((t) => [t.currency, t.values]),
    );
    const line = (nights: number, revenueMinor: number, currency: string): NamedRow => ({
      nights_sold: nights,
      night_share: ratioBps(nights, Number(all.get(currency)?.nights_sold ?? 0)),
      adr: nights > 0 ? Math.round(revenueMinor / nights) : null,
      revenue: revenueMinor,
      revenue_share: ratioBps(revenueMinor, Number(all.get(currency)?.revenue ?? 0)),
    });
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        about: listing(r.propertyId),
        values: {
          property: r.propertyTitle,
          room_type: r.roomType,
          ...line(r.nights, r.revenueMinor, r.currency),
        },
      })),
      totals: totalsOf(rows, (own) =>
        line(
          sumOf(own, (r) => r.nights),
          sumOf(own, (r) => r.revenueMinor),
          own[0]!.currency,
        ),
      ),
    };
  },

  channel_performance: async ({ facts, span }) => {
    const rows = await facts.channels(span);
    const currencies = [...new Set(rows.map((r) => r.currency))];
    const mixed = currencies.flatMap((c) => channelMix(rows.filter((r) => r.currency === c)));
    return {
      rows: mixed.map((m) => {
        const basis = commissionBasis(m);
        const known = basis !== "not_known";
        return {
          currency: m.currency,
          values: {
            channel: m.channel,
            reservations: m.reservations,
            nights_sold: m.nights,
            night_share: m.nightShareBps,
            revenue: m.revenueMinor,
            revenue_share: m.revenueShareBps,
            commission: known ? m.commissionMinor : null,
            commission_share: known ? ratioBps(m.commissionMinor, m.revenueMinor) : null,
            commission_basis: basis,
            net_revenue: m.netRevenueMinor,
            net_adr: m.netAdrMinor,
          },
        };
      }),
      totals: totalsOf(mixed, (own) => {
        const nights = sumOf(own, (m) => m.nights);
        const revenue = sumOf(own, (m) => m.revenueMinor);
        const commission = sumOf(own, (m) => m.commissionMinor);
        const net = sumOf(own, (m) => m.netRevenueMinor);
        return {
          reservations: sumOf(own, (m) => m.reservations),
          nights_sold: nights,
          revenue,
          commission,
          commission_share: ratioBps(commission, revenue),
          net_revenue: net,
          net_adr: nights > 0 ? Math.round(net / nights) : null,
        };
      }),
    };
  },

  pace_pickup: async ({ facts, span, today }) => {
    const months = await facts.booked({ ...span, today });
    const line = (b: OnTheBooks): NamedRow => ({
      nights_booked: b.nights,
      revenue_booked: b.revenueMinor,
      pickup_7: pickup(b)?.nights ?? null,
      last_year_nights: pace(b)?.lastYearNights ?? null,
      change: pace(b)?.deltaBps ?? null,
    });
    return {
      rows: months.map((m) => ({ currency: m.currency, values: { month: m.month, ...line(m) } })),
      totals: totalsOf(months, (own) => line(addBooks(own))),
    };
  },

  booking_window: async ({ lists, span }) => {
    const rows = await lists.bookingWindows(span);
    const line = (r: (typeof rows)[number]): NamedRow => ({
      channel: r.channel,
      reservations: r.reservations,
      ...r.windows,
      median_days: r.medianDays,
    });
    const all = rows.filter((r) => r.channel === null && r.reservations > 0);
    return {
      rows: rows.filter((r) => r.channel !== null).map((r) => ({ values: line(r) })),
      totals: all.map((r) => ({ values: line(r) })),
    };
  },

  cancellations: async ({ lists, span }) => {
    const rows = await lists.cancelled(span);
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        about: reservation(r.bookingId),
        values: {
          cancelled: r.cancelledOn,
          property: r.propertyTitle,
          channel: r.channel,
          reference: r.reference,
          arrival: r.arrival,
          nights: r.nights,
          days_before: r.daysBefore,
          value: r.valueMinor,
        },
      })),
      totals: totalsOf(rows, (own) => ({
        nights: sumOf(own, (r) => r.nights),
        value: sumOf(own, (r) => r.valueMinor),
      })),
    };
  },

  daily_revenue: async ({ facts, lists, span }) => {
    const titles = await lists.titles();
    const rows = (await facts.daily(span)).filter(
      (f) => f.roomRevenueMinor !== 0 || f.totalRevenueMinor !== 0,
    );
    const line = (own: typeof rows): NamedRow => {
      const k = kpis(own);
      return {
        revenue: k.roomRevenueMinor,
        extras: k.totalRevenueMinor - k.roomRevenueMinor,
        commission: k.commissionMinor,
        withheld_tax: k.withheldTaxMinor,
        net_revenue: k.totalRevenueMinor - k.commissionMinor - k.withheldTaxMinor,
      };
    };
    const at = new Map([...titles.keys()].map((id, i) => [id, i]));
    return {
      rows: rows
        .map((f) => ({ f, place: at.get(f.propertyId) ?? 0 }))
        .sort((a, b) => byText(a.f.date, b.f.date) || a.place - b.place)
        .map(({ f }) => ({
          currency: f.currency,
          about: listing(f.propertyId),
          values: { day: f.date, property: titles.get(f.propertyId) ?? "", ...line([f]) },
        })),
      totals: totalsOf(rows, line),
    };
  },

  commission_reconciliation: async ({ lists, span }) => {
    const rows = (await lists.commissions(span)).map((r) => {
      const usual = usualCommissionBps(r.channel, r.bookedOn);
      const estimated = usual > 0 ? Math.round((r.totalMinor * usual) / 10_000) : null;
      return { ...r, takesMinor: r.reportedMinor ?? estimated };
    });
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        about: reservation(r.bookingId),
        values: {
          arrival: r.arrival,
          property: r.propertyTitle,
          channel: r.channel,
          reference: r.reference,
          total: r.totalMinor,
          commission: r.takesMinor,
          commission_share: r.takesMinor === null ? null : ratioBps(r.takesMinor, r.totalMinor),
          commission_basis:
            r.reportedMinor !== null
              ? "reported"
              : r.takesMinor === null
                ? "not_known"
                : "estimated",
        },
      })),
      totals: totalsOf(rows, (own) => {
        const known = own.filter((r) => r.takesMinor !== null);
        const taken = sumOf(known, (r) => r.takesMinor ?? 0);
        return {
          total: sumOf(own, (r) => r.totalMinor),
          commission: taken,
          commission_share: ratioBps(
            taken,
            sumOf(known, (r) => r.totalMinor),
          ),
        };
      }),
    };
  },

  payments_by_method: async ({ lists, span }) => {
    const rows = await lists.payments(span);
    const line = (own: typeof rows): NamedRow => {
      const received = sumOf(own, (r) => r.receivedMinor);
      const given = sumOf(own, (r) => r.givenBackMinor);
      return {
        payments: sumOf(own, (r) => r.payments),
        received,
        given_back: given,
        net_received: received + given,
      };
    };
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        values: { method: r.method, ...line([r]) },
      })),
      totals: totalsOf(rows, line),
    };
  },

  transactions: async ({ moves, names, span }) =>
    movements(await moves.list({ ...span, moved: true }, { names })),

  city_tax: async ({ lists, span }) => {
    const rows = await lists.cityTax(span);
    const line = (own: typeof rows): NamedRow => ({
      stays: sumOf(own, (r) => r.stays),
      adults: sumOf(own, (r) => r.adults),
      children: sumOf(own, (r) => r.children),
      adult_nights: sumOf(own, (r) => r.adultNights),
      child_nights: sumOf(own, (r) => r.childNights),
      city_tax_here: sumOf(own, (r) => r.hereMinor),
      city_tax_channel: sumOf(own, (r) => r.channelMinor),
    });
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        about: listing(r.propertyId),
        values: { property: r.propertyTitle, channel: r.channel, ...line([r]) },
      })),
      totals: totalsOf(rows, line),
    };
  },

  invoice_register: async ({ lists, span }) => {
    const rows = await lists.invoices(span);
    const line = (own: typeof rows): NamedRow => ({
      vat: sumOf(own, (r) => r.vatMinor),
      city_tax: sumOf(own, (r) => r.cityTaxMinor),
      total: sumOf(own, (r) => r.totalMinor),
    });
    return {
      rows: rows.map((r) => ({
        currency: r.currency,
        ...(r.bookingId ? { about: reservation(r.bookingId) } : {}),
        values: {
          invoice: r.number,
          document: r.kind,
          issued: r.issuedOn,
          property: r.propertyTitle,
          guest: r.guest,
          reference: r.reference,
          ...line([r]),
        },
      })),
      totals: totalsOf(rows, line),
    };
  },

  owner_statement_register: async ({ facts, lists, span }) => {
    const checked = new Map(
      (await facts.statementReconciliation(span.from)).map((c) => [c.statementId, c]),
    );
    const rows = await lists.statements(span);
    return {
      rows: rows.map((r) => {
        const c = checked.get(r.statementId);
        return {
          currency: r.currency,
          about: { kind: "statement" as const, id: r.statementId },
          values: {
            month: r.month,
            owner: r.owner,
            property: r.propertyTitle,
            state: r.state,
            // what was billed for these nights, with what later statements put right
            statement_revenue: c?.statementMinor ?? r.billedMinor,
            report_revenue: c?.reportMinor ?? null,
            agrees: agreement(c),
            net_due: r.netDueMinor,
          },
        };
      }),
      totals: totalsOf(rows, (own) => ({
        statement_revenue: sumOf(
          own,
          (r) => checked.get(r.statementId)?.statementMinor ?? r.billedMinor,
        ),
        net_due: sumOf(own, (r) => r.netDueMinor),
      })),
    };
  },

  arrivals: async ({ lists, span }) => stayList(await lists.stays("arriving", span)),
  departures: async ({ lists, span }) => stayList(await lists.stays("leaving", span)),
  in_house: async ({ lists, span }) => stayList(await lists.stays("staying", span)),

  sync_health_history: async ({ lists, span }) => {
    const lines = new Map<string, Line & { times: number }>();
    for (const e of await lists.channelTrouble(span)) {
      // what we have no word for is one line a day, not one per code
      const event: ReportWord = isReportWord(e.type) ? e.type : "other_event";
      const key = `${e.day} ${e.propertyId} ${event}`;
      const times = (lines.get(key)?.times ?? 0) + e.times;
      lines.set(key, {
        times,
        about: listing(e.propertyId),
        values: { day: e.day, property: e.propertyTitle, event, times },
      });
    }
    const rows = [...lines.values()];
    return {
      rows,
      totals: rows.length > 0 ? [{ values: { times: sumOf(rows, (r) => r.times) } }] : [],
    };
  },

  unmapped_history: async ({ lists, span }) => ({
    rows: (await lists.unmatched(span)).map((r) => ({
      about: reservation(r.bookingId),
      values: {
        received_on: r.receivedOn,
        property: r.propertyTitle,
        channel: r.channel,
        reference: r.reference,
        arrival: r.arrival,
        state: r.state,
      },
    })),
  }),

  guest_repeat: async ({ lists, span }) => {
    const { guests, rows } = await lists.returning(span);
    return {
      rows: rows.map((r) => ({
        values: {
          guest: r.guest,
          stays: r.stays,
          nights: r.nights,
          first_stay: r.firstStay,
          last_stay: r.lastStay,
        },
      })),
      facts: [
        { key: "guests", value: guests },
        { key: "returning_guests", value: rows.length },
        { key: "returning_share", value: ratioBps(rows.length, guests) },
      ],
    };
  },

  guest_countries: async ({ lists, span }) => {
    const rows = await lists.countries(span);
    const nights = sumOf(rows, (r) => r.guestNights);
    return {
      rows: rows.map((r) => ({
        values: {
          country: r.country,
          reservations: r.reservations,
          guests: r.guests,
          guest_nights: r.guestNights,
          night_share: ratioBps(r.guestNights, nights),
        },
      })),
      totals:
        rows.length > 0
          ? [
              {
                values: {
                  reservations: sumOf(rows, (r) => r.reservations),
                  guests: sumOf(rows, (r) => r.guests),
                  guest_nights: nights,
                },
              },
            ]
          : [],
    };
  },

  review_scores: async ({ lists, span }) => {
    const { average, rows } = await lists.reviews(span);
    return {
      rows: rows.map((r) => ({
        about: listing(r.propertyId),
        values: {
          month: r.month,
          property: r.propertyTitle,
          channel: r.channel,
          reviews: r.reviews,
          average_score: r.average,
        },
      })),
      totals:
        rows.length > 0
          ? [{ values: { reviews: sumOf(rows, (r) => r.reviews), average_score: average } }]
          : [],
      facts: [{ key: "average_score", value: average }],
    };
  },

  message_response: async ({ lists, span }) => {
    const { medianMinutes, rows } = await lists.replies(span);
    return {
      rows: rows.map((r) => ({
        about: listing(r.propertyId),
        values: {
          property: r.propertyTitle,
          channel: r.channel,
          answers: r.answers,
          median_minutes: r.medianMinutes,
        },
      })),
      totals:
        rows.length > 0
          ? [{ values: { answers: sumOf(rows, (r) => r.answers), median_minutes: medianMinutes } }]
          : [],
      facts: [{ key: "median_minutes", value: medianMinutes }],
    };
  },
};

/** Where the commission of a channel comes from; nothing to say about what came without a channel. */
function commissionBasis(m: ChannelSum): ReportWord | null {
  if (m.channel === "direct") return null;
  if (m.commissionEstimated) return m.commissionReported ? "partly_estimated" : "estimated";
  return m.commissionReported ? "reported" : "not_known";
}

/** Whether a statement and the figures say the same, or will once the next one has gone out. */
function agreement(
  c: { statementMinor: number; reportMinor: number; follows: boolean } | undefined,
): ReportWord {
  if (!c) return "not_checked";
  if (c.statementMinor === c.reportMinor) return "yes";
  return c.follows ? "next_statement" : "no";
}

function stayList(stays: readonly StayLine[]): Parts {
  return {
    rows: stays.map((r) => ({
      about: reservation(r.bookingId),
      values: {
        arrival: r.arrival,
        guest: r.guest,
        property: r.propertyTitle,
        // a flat that is let as a whole is called what its listing is called
        unit: r.unit === r.propertyTitle ? null : r.unit,
        guests: r.guests,
        nights: r.nights,
        departure: r.departure,
        arrival_time: r.arrivalTime,
        asked_for: r.wishes,
        channel: r.channel,
        reference: r.reference,
        state: r.state,
      },
    })),
    totals:
      stays.length > 0
        ? [
            {
              values: {
                guests: sumOf(stays, (r) => r.guests),
                nights: sumOf(stays, (r) => r.nights),
              },
            },
          ]
        : [],
  };
}

/** Every movement of money as books are kept: the oldest first, in and out in columns of their own. */
function movements({ rows, sums }: TransactionList): Parts {
  return {
    rows: rows.toReversed().map((r) => ({
      currency: r.currency,
      ...(r.bookingId ? { about: reservation(r.bookingId) } : {}),
      values: {
        day: r.date,
        movement: r.kind,
        who: r.party,
        property: r.propertyTitle,
        reference: r.reference,
        category: r.category,
        for_what: r.note,
        method: r.method,
        money_in: r.movedMinor > 0 ? r.movedMinor : null,
        money_out: r.movedMinor < 0 ? -r.movedMinor : null,
      },
    })),
    totals: sums.map((s) => ({
      currency: s.currency,
      values: { money_in: s.inMinor, money_out: s.outMinor },
    })),
  };
}

/** The page Transactions as a file: what moved money of the rows somebody narrowed it down to. */
export const transactionTable = (list: TransactionList): ReportTable =>
  reportTable("transactions", movements(list));

/** Run one report of the catalogue (spec 11 §11.3). Every ratio goes through core, as on every screen. */
export async function runReport(
  tx: Tx,
  orgId: string,
  crypto: Crypto,
  q: ReportQuestion,
): Promise<ReportTable> {
  const parts = await RUN[q.key]({
    facts: new DrizzleAnalyticsRepository(tx, orgId),
    lists: new DrizzleReportRepository(tx, orgId, crypto, q.names),
    moves: new DrizzleTransactionRepository(tx, orgId, crypto),
    names: q.names,
    span: {
      from: q.period.start.toString(),
      to: q.period.end.toString(),
      propertyIds: q.propertyId ? [q.propertyId] : null,
    },
    today: q.today.toString(),
  });
  return reportTable(q.key, parts);
}
