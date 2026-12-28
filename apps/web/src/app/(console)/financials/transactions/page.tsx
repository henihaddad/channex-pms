import { getLocale, getTranslations } from "next-intl/server";
import { Dots } from "@/components/dots";
import { AnchorButton, Button, Card, LinkButton, PageHeader, Select } from "@/components/ui";
import { money, signed } from "@/lib/format";
import { guard } from "@/server/guard";
import { loadTransactions } from "../financials.actions";
import { movementFilter } from "../movement-filter";
import { TransactionsTable } from "../transactions-table";

export async function generateMetadata() {
  const t = await getTranslations("financials");
  return { title: t("transactions") };
}

const KINDS = ["payment", "refund", "expense", "owner_payout"] as const;
/** Two years: a month-end is about the last few of them. */
const MONTHS = 24;

/** This month and those before it, newest first; the one that was asked for is always among them. */
function months(chosen: string | null | undefined): string[] {
  const now = new Date();
  const list = Array.from({ length: MONTHS }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7),
  );
  return chosen && !list.includes(chosen) ? [...list, chosen] : list;
}

/**
 * Every payment, refund, expense and owner payout, newest first (spec 11 §11.5b, FIN-6; persona:
 * `finance`). Somebody who closes a month picks the month, a home or one kind of money, reads what
 * came in and went out, and takes the same list along as a file.
 */
export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const filter = movementFilter.parse(sp);
  const [d, t, locale] = await Promise.all([
    guard(() => loadTransactions({ ...filter, after: sp.after ?? null })),
    getTranslations("financials"),
    getLocale(),
  ]);
  const asked = Object.entries(filter).flatMap(([k, v]) => (v ? [[k, v]] : []));
  const address = (more: Record<string, string> = {}): string => {
    const q = new URLSearchParams([...asked, ...Object.entries(more)]).toString();
    return q ? `?${q}` : "";
  };
  const monthWords = (month: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${month}-01T00:00:00Z`));
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("transactions")}
        description={t("transactionsLead")}
        actions={
          <LinkButton href="/owners/expenses" variant="secondary">
            + {t("expense")}
          </LinkButton>
        }
      />
      <form
        method="get"
        className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap"
        data-testid="transactions-filter"
      >
        <Select name="month" defaultValue={filter.month ?? ""} aria-label={t("filterMonth")}>
          <option value="">{t("anyMonth")}</option>
          {months(filter.month).map((m) => (
            <option key={m} value={m}>
              {monthWords(m)}
            </option>
          ))}
        </Select>
        <Select name="kind" defaultValue={filter.kind ?? ""} aria-label={t("type")}>
          <option value="">{t("anyKind")}</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`kinds.${k}`)}
            </option>
          ))}
        </Select>
        <Select
          name="propertyId"
          defaultValue={filter.propertyId ?? ""}
          aria-label={t("property")}
          className="max-sm:col-span-2"
        >
          <option value="">{t("anyHome")}</option>
          {d.homes.map((h) => (
            <option key={h.id} value={h.id}>
              {h.title}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          {t("filter")}
        </Button>
        <span className="hidden flex-1 sm:block" />
        <AnchorButton
          href={`/api/v1/transactions/export${address()}`}
          download
          data-testid="transactions-export"
        >
          {t("exportCsv")}
        </AnchorButton>
      </form>
      <Card>
        <div
          className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-sm"
          data-testid="transactions-sums"
        >
          <p className="text-muted">{t("movements", { n: d.count })}</p>
          {d.totals.map((s) => (
            <p key={s.currency} className="tabular-nums">
              <Dots
                parts={[
                  t("cameIn", {
                    amount: signed("+", money(s.inMinor, s.currency, locale), locale),
                  }),
                  t("wentOut", {
                    amount: signed("−", money(s.outMinor, s.currency, locale), locale),
                  }),
                ]}
              />
            </p>
          ))}
        </div>
        <TransactionsTable
          rows={d.rows}
          {...(asked.length > 0 ? { empty: t("noTransactionsHere") } : {})}
        />
        {sp.after || d.next ? (
          <nav className="mt-4 flex justify-between gap-3" aria-label={t("pages")}>
            {sp.after ? (
              <LinkButton href={`/financials/transactions${address()}`} size="sm">
                {t("newest")}
              </LinkButton>
            ) : (
              <span />
            )}
            {d.next ? (
              <LinkButton
                href={`/financials/transactions${address({ after: d.next })}`}
                size="sm"
                data-testid="transactions-older"
              >
                {t("older")}
              </LinkButton>
            ) : null}
          </nav>
        ) : null}
      </Card>
    </div>
  );
}
