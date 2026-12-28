import type { ReactNode } from "react";
import {
  statementPaper,
  statementWords,
  type PaperItem,
  type PaperStay,
  type StatementPaper,
  type StatementWords,
} from "@pms/jobs";
import { cn, DataTable, Table, TBody, Td, Tr } from "@/components/ui";
import { dateThere, dayMonth, money, percentBps, stay } from "@/lib/format";

/** A statement read for the screen, in the reader's language. */
export interface OnScreen {
  paper: StatementPaper;
  words: StatementWords;
  money: (minor: number) => string;
  locale: string;
}

type Source = Parameters<typeof statementPaper>[0] & { currency: string };

/** The one reading of a statement (spec 17 §17.2, STMT-11), with amounts and days as our pages write them. */
export function onScreen(st: Source, locale: string): OnScreen {
  const amount = (minor: number) => money(minor, st.currency, locale);
  return {
    paper: statementPaper(st, locale, {
      money: amount,
      day: (iso) => dayMonth(iso, locale),
      percent: (bps) => percentBps(bps, locale),
    }),
    words: statementWords(locale),
    money: amount,
    locale,
  };
}

/** Every stay of the period on one line: its nights, what it came to, the channel's fee, what is left. */
export function StatementStays({
  view: { paper, words: w, money: fmt, locale },
  name = (s) => <Who stay={s} />,
}: {
  view: OnScreen;
  name?: (s: PaperStay) => ReactNode;
}) {
  return (
    <DataTable
      testId="statement-revenue"
      stack
      columns={[
        w.paper.guest,
        w.paper.nights,
        { label: w.accommodation, align: "end" },
        { label: w.channelFee, align: "end" },
        { label: w.paper.net, align: "end" },
      ]}
      empty={w.paper.noStays}
      rows={paper.stays.map((s) => [
        name(s),
        <span key="n" className="inline-flex flex-col">
          {s.arrival && s.departure ? <span>{stay(s.arrival, s.departure, locale)}</span> : null}
          <span className={s.arrival ? "text-xs text-muted" : undefined}>{s.nights}</span>
        </span>,
        fmt(s.accommodationMinor),
        s.channelFeeMinor ? (
          <span key="f">
            {fmt(s.channelFeeMinor)}
            {s.estimated ? <span className="text-muted"> · {w.estimated}</span> : null}
          </span>
        ) : (
          "—"
        ),
        fmt(s.netMinor),
      ])}
    />
  );
}

export function Who({ stay: s }: { stay: PaperStay }) {
  return (
    <span className="inline-flex flex-col">
      <bdi className="font-medium">{s.guest}</bdi>
      {s.channel ? <bdi className="text-xs text-muted">{s.channel}</bdi> : null}
    </span>
  );
}

/** Costs, fees and corrections, each with where it comes from; `more` adds what a reader can do with it. */
export function StatementItems({
  view: { paper, words: w, money: fmt, locale },
  empty,
  more,
}: {
  view: OnScreen;
  empty: string;
  more?: (item: PaperItem) => ReactNode;
}) {
  return (
    <DataTable
      testId="statement-other"
      stack
      columns={[w.paper.item, w.paper.date, { label: w.paper.amount, align: "end" }]}
      empty={empty}
      rows={paper.items.map((item) => [
        <div key="i" className="flex flex-col items-start gap-0.5">
          <span>{item.what}</span>
          {item.detail ? <span className="text-xs text-muted">{item.detail}</span> : null}
          {more?.(item)}
        </div>,
        dayMonth(item.date, locale),
        fmt(item.amountMinor),
      ])}
    />
  );
}

/** How the statement adds up, down to the amount that is due. */
export function StatementSum({
  rows,
  money: fmt,
  children,
  testId,
}: {
  rows: StatementPaper["sum"];
  money: (minor: number) => string;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2.5 text-sm" data-testid={testId}>
      {rows.map((r) => (
        <div key={r.key} className="contents">
          <dt className="text-muted">{r.label}</dt>
          <dd className="text-end tabular-nums">{fmt(r.amountMinor)}</dd>
        </div>
      ))}
      {children}
    </dl>
  );
}

/** What was asked and answered about a statement; the reader's own words stand on their side. */
export function StatementTalk({
  said,
  you,
  other,
  timeZone,
  locale,
  testId,
}: {
  said: Array<{ id: string; mine: boolean; body: string; sentAt: string }>;
  you: string;
  other: string;
  timeZone: string;
  locale: string;
  testId: string;
}) {
  if (said.length === 0) return null;
  return (
    <ol className="flex flex-col gap-3" data-testid={testId}>
      {said.map((m) => (
        <li
          key={m.id}
          className={cn(
            "max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm",
            m.mine
              ? "self-end bg-accent-soft text-accent-soft-foreground"
              : "self-start border border-border bg-surface-secondary",
          )}
        >
          <p className="text-xs font-semibold">
            <bdi>{m.mine ? you : other}</bdi> · {dayMonth(dateThere(m.sentAt, timeZone), locale)}
          </p>
          <p className="mt-0.5 whitespace-pre-line" dir="auto">
            {m.body}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** What was agreed, and what is worth knowing about this one. */
export function StatementNotes({ view: { paper, words: w } }: { view: OnScreen }) {
  const part = (title: string, lines: string[]) =>
    lines.length === 0 ? null : (
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {lines.map((l) => (
          <p key={l} className="mt-1 text-sm text-muted">
            {l}
          </p>
        ))}
      </div>
    );
  return (
    <>
      {part(w.paper.terms, paper.terms)}
      {part(
        w.paper.notes,
        paper.notes.map((n) => n.text),
      )}
    </>
  );
}

/** Every line as it was worked out, night by night, for whoever wants to check the sum. */
export function EveryLine({
  view: { paper, money: fmt, locale },
  title,
  testId,
  name = (item) => item.what,
}: {
  view: OnScreen;
  title: string;
  testId: string;
  name?: (item: PaperItem) => ReactNode;
}) {
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted select-none hover:text-foreground">
        {title}
      </summary>
      <Table data-testid={testId} dense className="mt-2">
        <TBody>
          {paper.every.map((l) => (
            <Tr key={l.id} data-kind={l.kind}>
              <Td className="whitespace-nowrap">{dayMonth(l.date, locale)}</Td>
              <Td>
                {name(l)}
                {l.detail ? <span className="text-muted"> · {l.detail}</span> : null}
              </Td>
              <Td className="text-end whitespace-nowrap tabular-nums">{fmt(l.amountMinor)}</Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </details>
  );
}
