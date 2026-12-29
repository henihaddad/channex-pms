import { getTranslations } from "next-intl/server";
import { accountLanguage, DateRange, LocalDate, type AccountLanguage } from "@pms/core";
import { DrizzleTransactionRepository, type TransactionList } from "@pms/db";
import { reportFile, transactionTable, type ReportFile } from "@pms/jobs";
import { propertyOf, type Said } from "@/lib/report-address";
import {
  transactionAddress,
  transactionFilter,
  type TransactionAddress,
} from "@/lib/transaction-address";
import { container } from "./container";
import { listings, placeOf, type Listing, type Place } from "./reports";
import type { ActorCtx } from "./with-permission";

/**
 * Every movement of money for the page Transactions and for its files (spec 11 FIN-9; personas:
 * `finance`, `property_manager`): the same address, the same rows.
 */
export interface TransactionsRead extends TransactionList {
  address: TransactionAddress;
  place: Place;
  listings: Listing[];
  /** The ways money has gone here so far, to choose from. */
  methods: string[];
  language: AccountLanguage;
  /** Whether the reader may take the list out of the console, and have it mailed every month. */
  out: boolean;
  mailed: boolean;
}

const ledger = async (ctx: ActorCtx) =>
  new DrizzleTransactionRepository(ctx.tx, ctx.orgId, (await container()).crypto);

export async function readTransactions(ctx: ActorCtx, said: Said): Promise<TransactionsRead> {
  const place = await placeOf(ctx, propertyOf(said));
  const address = transactionAddress(said, place.today);
  const { limit } = address;
  const money = await ledger(ctx);
  const out = ctx.can("export:execute");
  return {
    ...(await money.list(transactionFilter(address), {
      limit,
      names: ctx.can("booking:read_pii"),
    })),
    address,
    place,
    listings: await listings(ctx),
    methods: await money.methods(),
    language: accountLanguage(ctx.locale),
    out,
    mailed: out && ctx.can("report:read_financial"),
  };
}

/** From the first to the last day there is something on; today where there is nothing. */
function daysOn({ rows }: TransactionList, today: LocalDate): DateRange {
  const day = (row: TransactionList["rows"][number] | undefined): LocalDate =>
    row ? LocalDate.parse(row.date) : today;
  return DateRange.of(day(rows.at(-1)), day(rows[0]).plusDays(1));
}

/**
 * All of them that moved money, as a file for the books: guests by name for whoever may read them,
 * and on its second sheet what else the list was narrowed down to.
 */
export async function transactionsFile(
  ctx: ActorCtx,
  said: Said,
  format: "xlsx" | "csv",
): Promise<ReportFile> {
  const place = await placeOf(ctx, propertyOf(said));
  const address = transactionAddress(said, place.today);
  const money = await ledger(ctx);
  const [t, list] = await Promise.all([
    getTranslations({ locale: ctx.locale, namespace: "financials" }),
    money.list(
      { ...transactionFilter(address), moved: true },
      { names: ctx.can("booking:read_pii") },
    ),
  ]);
  const only = [
    address.kind ? t(`kinds.${address.kind}`) : "",
    address.how ? wayText(address.how, t) : "",
    address.q ? `“${address.q}”` : "",
  ].filter(Boolean);
  return reportFile(transactionTable(list), format, accountLanguage(ctx.locale), {
    period: address.period ?? daysOn(list, place.today),
    property: place.property?.title ?? null,
    ...(only.length > 0 ? { only: only.join(" · ") } : {}),
    madeOn: place.today.toString(),
  });
}

/** "Card", "Paid to the channel"; a way nobody has a word for is written as it is stored. */
export function wayText(
  method: string,
  t: { (key: string): string; has: (key: string) => boolean },
): string {
  return t.has(`method.${method}`) ? t(`method.${method}`) : method.replaceAll("_", " ");
}
