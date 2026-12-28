import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { TRANSACTION_KINDS } from "@pms/jobs";
import { QuerySelect } from "@/components/query-select";
import {
  AnchorButton,
  Button,
  Card,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  pillClasses,
} from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { transactionFilter } from "@/lib/transaction-filter";
import { guard } from "@/server/guard";
import { loadTransactions } from "../financials.actions";
import { Transactions } from "../transactions-list";

const PAGE = 50;
const MOST = 1000;

export async function generateMetadata() {
  const t = await getTranslations("financials");
  return { title: t("transactions") };
}

/** This month and the twelve before it. */
function lastMonths(today: string): string[] {
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  return Array.from({ length: 13 }, (_, i) =>
    new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7),
  );
}

/**
 * Every payment, refund, expense and owner payout (spec 11 §11.5b; persona: bookkeeper): narrowed
 * by what, where, when or a word, added up, and handed over as the same list in a spreadsheet.
 */
export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [sp, t, locale] = await Promise.all([
    searchParams,
    getTranslations("financials"),
    getLocale(),
  ]);
  const filter = transactionFilter(sp);
  const limit = Math.min(Math.max(Number(sp.limit) || PAGE, PAGE), MOST);
  const v = await guard(() => loadTransactions({ ...filter, limit }));
  const query = (over: Record<string, string | undefined>) =>
    new URLSearchParams(
      Object.entries({
        kind: filter.kind,
        property: filter.propertyId,
        month: filter.month,
        q: filter.q,
        ...over,
      }).filter((e): e is [string, string] => Boolean(e[1])),
    ).toString();
  const to = (over: Record<string, string | undefined>) => {
    const q = query(over);
    return q ? `/financials/transactions?${q}` : "/financials/transactions";
  };
  const months = lastMonths(v.today);
  if (filter.month && !months.includes(filter.month)) months.push(filter.month);
  const monthName = (m: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${m}-01T00:00:00Z`));
  const narrowed = Object.keys(filter).length > 0;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("transactions")}
        description={t("transactionsLead")}
        actions={
          <>
            <AnchorButton href={`/api/v1/transactions/export?${query({})}`}>
              {t("exportCsv")}
            </AnchorButton>
            <LinkButton href="/owners/expenses">+ {t("expense")}</LinkButton>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2" data-testid="transaction-kinds">
          {([undefined, ...TRANSACTION_KINDS] as const).map((k) => (
            <Link
              key={k ?? "all"}
              href={to({ kind: k })}
              className={pillClasses(filter.kind === k)}
              aria-current={filter.kind === k ? "true" : undefined}
              data-kind={k ?? "all"}
            >
              {t(`kinds.${k ?? "all"}`)}
            </Link>
          ))}
        </div>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2">
        <QuerySelect
          name="month"
          label={t("month")}
          value={filter.month ?? ""}
          options={[
            { value: "", label: t("anyMonth") },
            ...months.map((m) => ({ value: m, label: monthName(m) })),
          ]}
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
        />
        {v.listings.length > 1 ? (
          <QuerySelect
            name="property"
            label={t("property")}
            value={filter.propertyId ?? ""}
            options={[
              { value: "", label: t("everyProperty") },
              ...v.listings.map((l) => ({ value: l.id, label: l.title })),
            ]}
            className="min-w-0 flex-1 sm:w-56 sm:flex-none"
          />
        ) : null}
        <form method="get" className="flex w-full items-center gap-2 sm:w-auto" role="search">
          {[
            ["kind", filter.kind],
            ["month", filter.month],
            ["property", filter.propertyId],
          ].map(([name, value]) =>
            value ? <input key={name} type="hidden" name={name} value={value} /> : null,
          )}
          <Input
            type="search"
            name="q"
            defaultValue={filter.q}
            placeholder={t("searchTransactions")}
            aria-label={t("searchTransactions")}
            className="w-full sm:w-80"
          />
          <Button type="submit">{t("search")}</Button>
        </form>
      </div>

      {v.total === 0 && narrowed ? (
        <EmptyState
          title={t("nothingFits")}
          description={t("nothingFitsHint")}
          action={<LinkButton href="/financials/transactions">{t("clearFilters")}</LinkButton>}
        />
      ) : (
        <Card>
          {v.sums.length > 0 ? (
            <dl
              className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-sm"
              data-testid="transaction-sums"
            >
              {v.sums.map((s) => (
                <div key={s.currency} className="flex flex-wrap gap-x-6 gap-y-1">
                  {[
                    { word: t("moneyIn"), minor: s.inMinor },
                    { word: t("moneyOut"), minor: -s.outMinor },
                  ].map((x) => (
                    <div key={x.word} className="flex items-baseline gap-2">
                      <dt className="text-muted">{x.word}</dt>
                      <dd className="font-semibold tabular-nums">
                        {exactMoney(x.minor, s.currency, locale)}
                      </dd>
                    </div>
                  ))}
                </div>
              ))}
            </dl>
          ) : null}
          <Transactions rows={v.rows} year={v.today.slice(0, 4)} />
        </Card>
      )}
      {v.total > 0 ? (
        <p className="text-[13px] text-muted" data-testid="list-footer">
          {t("showing", { shown: v.rows.length, total: v.total })}
          {v.rows.length < v.total && limit < MOST ? (
            <>
              {" · "}
              <Link
                href={to({ limit: String(limit + PAGE) })}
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
