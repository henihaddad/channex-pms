import { getLocale, getTranslations } from "next-intl/server";
import { periodRange, periodText } from "@pms/core";
import { TRANSACTION_KINDS } from "@pms/db";
import Link from "@/components/link";
import { QuerySelect } from "@/components/nav-select";
import {
  AnchorButton,
  Button,
  Card,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  pillClass,
} from "@/components/ui";
import { exactMoney } from "@/lib/format";
import type { Said } from "@/lib/report-address";
import {
  canShowMore,
  isNarrowed,
  paidSomehow,
  TRANSACTION_PERIODS,
  TRANSACTIONS_SHOWN,
  transactionsFileHref,
  transactionsHref,
  transactionWords,
} from "@/lib/transaction-address";
import { guard } from "@/server/guard";
import { wayText, type TransactionsRead } from "@/server/transactions";
import { PeriodFilter, PlaceFilter } from "../../reports/filters";
import { loadTransactions } from "../financials.actions";
import { Transactions } from "../transactions-list";

export async function generateMetadata() {
  const t = await getTranslations("financials");
  return { title: t("transactions") };
}

/**
 * Every payment, refund, expense and owner payout (spec 11 FIN-9; personas: `finance`,
 * `property_manager`): narrowed by what, how, where, when or a word, added up, and handed over as
 * the same list in a spreadsheet.
 */
export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Said> }) {
  const said = await searchParams;
  const [t, v] = await Promise.all([
    getTranslations("financials"),
    guard(() => loadTransactions(said)),
  ]);
  const { address: a } = v;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("transactions")}
        description={t("transactionsLead")}
        actions={<Out {...v} />}
      >
        <nav
          aria-label={t("kindsLabel")}
          className="flex flex-wrap items-center gap-2"
          data-testid="transaction-kinds"
        >
          {([null, ...TRANSACTION_KINDS] as const).map((kind) => (
            <Link
              key={kind ?? "all"}
              href={transactionsHref(a, { kind })}
              className={pillClass(a.kind === kind)}
              aria-current={a.kind === kind ? "true" : undefined}
              data-kind={kind ?? "all"}
            >
              {t(`kinds.${kind ?? "all"}`)}
            </Link>
          ))}
        </nav>
      </PageHeader>
      <Filters {...v} />
      <Card>
        {v.total === 0 && isNarrowed(a) ? (
          <EmptyState
            title={t("nothingFits")}
            description={t("nothingFitsHint")}
            action={
              <LinkButton href="/financials/transactions" data-testid="clear-filters">
                {t("clearFilters")}
              </LinkButton>
            }
          />
        ) : (
          <div className="flex flex-col gap-6">
            <Sums {...v} />
            <Transactions rows={v.rows} today={v.place.today.toString()} />
          </div>
        )}
      </Card>
      {v.total > 0 ? (
        <p className="-mt-2 text-[13px] text-muted" data-testid="list-footer">
          {t("showing", { shown: v.rows.length, total: v.total })}
          {canShowMore(a, v.rows.length, v.total) ? (
            <>
              {" · "}
              <Link
                href={transactionsHref(a, { limit: a.limit + TRANSACTIONS_SHOWN })}
                className="font-semibold text-accent hover:underline"
                scroll={false}
              >
                {t("showMore")}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/** What takes the list out of the console: as a file now, or by mail every month. */
async function Out({ address, out, mailed, total }: TransactionsRead) {
  const t = await getTranslations("financials");
  return (
    <>
      {out && total > 0 ? (
        <>
          <AnchorButton href={transactionsFileHref(address, "xlsx")} data-testid="export-xlsx">
            {t("excel")}
          </AnchorButton>
          <AnchorButton
            href={transactionsFileHref(address, "csv")}
            className="max-sm:hidden"
            data-testid="export-csv"
          >
            {t("csv")}
          </AnchorButton>
        </>
      ) : null}
      {mailed ? <LinkButton href="/reports/transactions#email">{t("byMail")}</LinkButton> : null}
      <LinkButton href="/owners/expenses" variant="secondary">
        + {t("expense")}
      </LinkButton>
    </>
  );
}

/** When, where, how it was paid, and a word to look for: all of it in the address. */
async function Filters({ address: a, place, listings, methods, language }: TransactionsRead) {
  const t = await getTranslations("financials");
  // a form says what it asks for by itself, and keeps the rest of the address
  const words = transactionWords(a);
  return (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
      <PeriodFilter
        preset={a.preset}
        period={a.period}
        offered={TRANSACTION_PERIODS}
        to={(preset) =>
          transactionsHref(a, {
            preset,
            period: preset ? null : (a.period ?? periodRange("this_month", place.today)),
          })
        }
        path="/financials/transactions"
        keep={{ ...words, period: null, from: null, to: null }}
        language={language}
        anyTime={transactionsHref(a, { preset: null, period: null })}
      />
      <PlaceFilter listings={listings} place={place} language={language} />
      {paidSomehow(a.kind) && methods.length > 1 ? (
        <QuerySelect
          name="how"
          label={t("how")}
          value={a.how ?? ""}
          options={[
            { value: "", label: t("anyWay") },
            ...[...new Set([...methods, ...(a.how ? [a.how] : [])])].map((m) => ({
              value: m,
              label: wayText(m, t),
            })),
          ]}
          className="col-span-2 min-w-0 sm:w-48"
          testId="transaction-how"
        />
      ) : null}
      <form
        method="get"
        action="/financials/transactions"
        className="order-last col-span-2 flex w-full items-center gap-2 sm:w-auto lg:order-none"
        role="search"
      >
        {Object.entries({ ...words, q: null }).map(([name, value]) =>
          value ? <input key={name} type="hidden" name={name} value={value} /> : null,
        )}
        <Input
          // another list is another box, not what was typed for the one before
          key={a.q}
          type="search"
          name="q"
          defaultValue={a.q}
          placeholder={t("searchTransactions")}
          aria-label={t("searchTransactions")}
          className="min-w-0 flex-1 sm:w-60"
        />
        <Button type="submit" variant="secondary">
          {t("search")}
        </Button>
      </form>
    </div>
  );
}

/** What the whole filter adds up to, not only the rows on the page; each currency by itself. */
async function Sums({ sums, address: { period }, language }: TransactionsRead) {
  const [t, locale] = await Promise.all([getTranslations("financials"), getLocale()]);
  if (sums.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 text-sm" data-testid="transaction-sums">
      {period ? <p className="font-semibold">{periodText(period, language)}</p> : null}
      {sums.map((s) => (
        <dl key={s.currency} className="flex flex-wrap gap-x-8 gap-y-1">
          {[
            { word: t("moneyIn"), minor: s.inMinor },
            { word: t("moneyOut"), minor: s.outMinor },
          ].map(({ word, minor }) => (
            <div key={word} className="flex items-baseline gap-2">
              <dt className="text-muted">{word}</dt>
              <dd className="text-base font-bold tabular-nums">
                <bdi dir="ltr">{exactMoney(minor, s.currency, locale)}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  );
}
