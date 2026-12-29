"use client";

import { useOptimistic, useState, type FormEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Cadence, ReportKey } from "@pms/core";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Chip, Field, FormRow, Select } from "@/components/ui";
import { ASK_FIRST, useChange, type Change } from "@/components/use-change";
import { colon, commas, written } from "@/lib/format";
import { addressesIn, MOST_ADDRESSES } from "@/lib/mail-addresses";
import type { FirstMail, MailedReport, NewMail } from "@/server/report-mails";
import { resumeMailAction, setUpMailAction, stopMailAction } from "./reports.actions";

const FORMAT = { xlsx: "excel", csv: "csv", pdf: "pdf" } as const;

/** "Monday 4 January": the day a mail goes out, inside a sentence. */
const longDay = (iso: string, locale: string): string =>
  written(new Date(`${iso}T00:00:00Z`), { weekday: "long", day: "numeric", month: "long" }, locale);

/** The reports that go out by themselves: what, to whom, how often, and when next. */
function Mails({
  mails,
  busy,
  change,
  named,
  empty,
}: {
  mails: readonly MailedReport[];
  busy: boolean;
  change: Change;
  /** False on the report's own page: its name is the title there. */
  named: boolean;
  /** What stands here when nothing goes out. */
  empty?: ReactNode;
}) {
  const t = useTranslations("reports");
  const locale = useLocale();
  const [shown, drop] = useOptimistic(mails, (list, id: string) => list.filter((m) => m.id !== id));
  const stop = (m: MailedReport) =>
    change(
      () => stopMailAction(m),
      t("mail.gone", { name: m.title, list: commas(m.recipients, locale) }),
      // set up again it is a mail like the one it was
      { meanwhile: () => drop(m.id), back: () => setUpMailAction(m) },
    );
  const end = (m: MailedReport) => t(m.enabled ? "mail.stop" : "mail.remove");
  if (shown.length === 0) return empty;
  return (
    <ul className="flex flex-col divide-y divide-border/70" data-testid="mails">
      {shown.map((m) => (
        <li
          key={m.id}
          className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
          data-testid="mail-row"
        >
          <div className="min-w-0 flex-[1_1_16rem] text-sm">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-foreground">
              {named ? (
                <Link href={`/reports/${m.report}#email`} className="hover:underline">
                  <bdi>{m.title}</bdi>
                </Link>
              ) : (
                t(`mail.${m.cadence}`)
              )}
              {m.enabled ? null : (
                <Chip size="sm" color="warning">
                  {t("mail.stopped")}
                </Chip>
              )}
            </p>
            <p className="wrap-anywhere text-muted">
              <Dotted
                parts={[
                  named && t(`mail.${m.cadence}`),
                  m.property ?? t("allProperties"),
                  t(FORMAT[m.format]),
                ]}
              />
            </p>
            <p className="wrap-anywhere text-muted">{commas(m.recipients, locale)}</p>
            <p className="text-muted">
              {m.enabled ? t("mail.next", { day: longDay(m.next, locale) }) : t("mail.stoppedWhy")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {m.enabled ? null : (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  change(() => resumeMailAction(m), t("mail.resumed", { name: m.title }))
                }
              >
                {t("mail.resume")}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              aria-label={`${end(m)}${colon(locale)}${m.title}`}
              onClick={() => stop(m)}
              data-testid="stop-mail"
            >
              {end(m)}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Every mail there is, on the first page of Reports. It is there without any mail as well: the way
 * back from stopping the last one has to outlive that mail.
 */
export function MailList({ mails, empty }: { mails: readonly MailedReport[]; empty: ReactNode }) {
  const { toast, busy, change } = useChange();
  return (
    <>
      <Mails mails={mails} busy={busy} change={change} named empty={empty} />
      {toast}
    </>
  );
}

/**
 * The same report without asking for it (spec 11 §11.3; personas: portfolio manager, bookkeeper):
 * who gets it already, and setting up another one. Under the choices it says in words what will be
 * in the first one and when it goes out.
 */
export function ByMail({
  mails,
  report,
  propertyId,
  property,
  email,
  usual,
  first,
}: {
  mails: readonly MailedReport[];
  report: ReportKey;
  propertyId: string | null;
  property: string | null;
  /** The reader's own address: most people set it up for themselves. */
  email: string;
  usual: Cadence;
  first: Record<Cadence, FirstMail>;
}) {
  const t = useTranslations("reports");
  const locale = useLocale();
  const { toast, busy, change, show } = useChange();
  const [to, setTo] = useState(email);
  const [when, setWhen] = useState<Cadence>(usual);
  const [format, setFormat] = useState<NewMail["format"]>("xlsx");
  const [wrong, setWrong] = useState<string | null>(null);
  const day = longDay(first[when].day, locale);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const { good, refused } = addressesIn(to);
    const not =
      refused.length > 0
        ? t("mail.refused", { list: commas(refused, locale) })
        : good.length === 0
          ? t("mail.nobody")
          : good.length > MOST_ADDRESSES
            ? t("mail.tooMany", { n: MOST_ADDRESSES })
            : null;
    setWrong(not);
    if (not) return;
    let id: string | null = null;
    change(
      async () => {
        id = await setUpMailAction({ report, propertyId, recipients: good, cadence: when, format });
        if (id) return id;
        show({ text: t("mail.already") });
        return ASK_FIRST;
      },
      t("mail.saved", { day }),
      { back: async () => id && stopMailAction({ id, report }) },
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <Mails mails={mails} busy={busy} change={change} named={false} />
      <form onSubmit={save} noValidate className="flex flex-col gap-4" data-testid="mail-form">
        <FormRow className="items-start">
          <Field
            label={t("mail.to")}
            name="to"
            value={to}
            onChange={setTo}
            description={t("mail.toHint")}
            error={wrong ?? undefined}
            inputMode="email"
            spellCheck={false}
            autoComplete="off"
            className="sm:min-w-64 sm:flex-1"
            testId="mail-to"
          />
          <Select
            label={t("mail.when")}
            value={when}
            onChange={(v) => setWhen(v as Cadence)}
            options={(["daily", "weekly", "monthly"] as const).map((c) => ({
              value: c,
              label: t(`mail.${c}`),
            }))}
            className="sm:w-60"
            testId="mail-when"
          />
          <Select
            label={t("mail.file")}
            value={format}
            onChange={(v) => setFormat(v as NewMail["format"])}
            options={(["xlsx", "csv"] as const).map((f) => ({ value: f, label: t(FORMAT[f]) }))}
            className="sm:w-32"
          />
        </FormRow>
        <p className="text-sm text-muted" aria-live="polite" data-testid="mail-promise">
          {t("mail.covers", { period: first[when].covers, day })}
          {property ? ` ${t("mail.only", { property })}` : null}
        </p>
        <div>
          <Button type="submit" disabled={busy} data-testid="save-mail">
            {t("mail.save")}
          </Button>
        </div>
      </form>
      {toast}
    </div>
  );
}
