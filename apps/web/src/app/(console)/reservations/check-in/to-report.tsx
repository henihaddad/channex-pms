"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { dayIn } from "@pms/core";
import { AskCheckIn } from "@/components/ask-check-in";
import { AUTHORITY_PAGES, dueText, whenText, type SayDesk } from "@/components/check-in-desk-text";
import { AUTHORITY_NAMES } from "@/components/check-in-text";
import { May, useMay } from "@/components/doors";
import Link from "@/components/link";
import { MissingGuests } from "@/components/missing-guests";
import { Alert, AnchorButton, announce, Button, Card, Chip, cn, LinkButton } from "@/components/ui";
import { day } from "@/lib/format";
import type { DeskFiling, DeskUnit } from "@/server/check-in-desk";
import { markReportedAction, unmarkReportedAction } from "./check-in.actions";

/**
 * What the authorities have to hear of (spec 10 §10.6a; persona: the owner-operator who does
 * this on a phone after a check-in). One file per unit, in three steps the host does in this
 * order: download, upload on the authority's page, say that it is sent. Nothing here sends
 * anything, and the page says so.
 */
export function ToReport({ units, now }: { units: DeskUnit[]; now: string }) {
  const t = useTranslations("checkInDesk.report");
  return (
    <Card id="to-report" title={t("title")} description={t("sub")} data-testid="to-report">
      {units.length === 0 ? (
        <p className="text-sm text-muted">{t("none")}</p>
      ) : (
        <div className="flex flex-col divide-y divide-border">
          {units.map((u) => (
            <Unit key={u.id} unit={u} now={now} />
          ))}
        </div>
      )}
    </Card>
  );
}

const arrived = (s: DeskFiling, now: string): boolean =>
  s.from === null ? s.arrivalDate <= dayIn(now, s.timezone) : s.from <= now;
/** Something the host can do about it today. */
const isNow = (s: DeskFiling, now: string): boolean =>
  ["late", "changed", "open", "form"].includes(s.state) ||
  (s.state === "answers" && arrived(s, now));

/** Rows a unit shows before the rest is folded: the most urgent come first. */
const SHOWN = 5;

function Unit({ unit, now }: { unit: DeskUnit; now: string }) {
  const t = useTranslations("checkInDesk.report");
  const say = useTranslations("checkInDesk") as unknown as SayDesk;
  const locale = useLocale();
  // the next step is the one that stands out: once the file is there, saying that it was sent
  const [downloaded, setDownloaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, act] = useTransition();
  const page = AUTHORITY_PAGES[unit.authority];
  const inFile = unit.stays.filter((s) => s.inFile);
  // the box sends the ready ones together; what needs a hand of its own stands above them
  const today = unit.stays
    .filter((s) => isNow(s, now))
    .sort((a, b) => Number(a.inFile) - Number(b.inFile));
  const sent = unit.stays.filter((s) => s.state === "filed");
  const later = unit.stays.filter((s) => s.state !== "filed" && !today.includes(s));
  const people = inFile.reduce((n, s) => n + s.people, 0);
  const due = inFile.reduce<DeskFiling | null>(
    (a, s) => (s.due && (!a?.due || s.due < a.due) ? s : a),
    null,
  );
  const mark = (stays: readonly DeskFiling[]) =>
    act(async () => {
      const r = await markReportedAction({
        stays: stays.map((s) => ({ bookingId: s.bookingId, fingerprint: s.fingerprint })),
        number: unit.number,
      }).catch(() => null);
      setFailed(!r?.ok);
      if (r?.ok) setDownloaded(false);
      announce(r?.ok ? t("marked", { n: stays.length }) : t("failed"));
    });
  const undo = (s: DeskFiling) =>
    act(async () => {
      const r = await unmarkReportedAction({
        propertyId: s.propertyId,
        bookingId: s.bookingId,
      }).catch(() => null);
      setFailed(!r?.ok);
      announce(r?.ok ? t("unmarked") : t("failed"));
    });
  const row = (s: DeskFiling) => (
    <Row key={s.bookingId} stay={s} unit={unit} now={now} busy={busy} onMark={mark} onUndo={undo} />
  );
  return (
    <section
      className="flex flex-col gap-3 py-5 first:pt-0 last:pb-0"
      aria-label={AUTHORITY_NAMES[unit.authority]}
      data-testid="report-unit"
      data-authority={unit.authority}
    >
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-display text-base font-bold">{AUTHORITY_NAMES[unit.authority]}</h3>
        <p className="min-w-0 flex-1 text-sm text-muted">
          {unit.listings.slice(0, 3).map((l, i) => (
            <span key={l.id}>
              {i > 0 ? say("comma") : null}
              <bdi>{l.title}</bdi>
            </span>
          ))}
          {unit.listings.length > 3 ? <bdi dir="ltr"> +{unit.listings.length - 3}</bdi> : null}
        </p>
        {page ? (
          <a
            href={page}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-semibold text-accent hover:underline"
          >
            {t("open", { authority: AUTHORITY_NAMES[unit.authority] })} ↗
          </a>
        ) : null}
      </header>
      {failed ? <Alert>{t("failed")}</Alert> : null}
      {unit.key === null && unit.authority !== "police_form" ? (
        <Alert tone="warning" live={false} title={t("noNumbers.title")}>
          <p>{t("noNumbers.text", { authority: AUTHORITY_NAMES[unit.authority] })}</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {unit.listings.map((l) => (
              <li key={l.id}>
                <LinkButton
                  href={`/reservations/check-in/settings?listing=${l.id}#numbers`}
                  size="sm"
                  aria-label={t("noNumbers.add", { listing: l.title })}
                  data-testid="add-numbers"
                >
                  <bdi>{l.title}</bdi>
                </LinkButton>
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {inFile.length > 0 && unit.key !== null ? (
        <div
          className="flex flex-col gap-3 rounded-card border border-accent/40 bg-selected p-4"
          data-testid="report-ready"
        >
          <p className="text-sm">
            <strong className="font-semibold">
              {t("ready", { stays: inFile.length, people })}
            </strong>{" "}
            {due?.due ? (
              <span className={cn(due.due <= now ? "font-semibold text-danger" : "text-muted")}>
                {due.due <= now
                  ? t("wasDue", { when: dueText(due.due, due.timezone, say, locale) })
                  : t("by", { when: dueText(due.due, due.timezone, say, locale) })}
              </span>
            ) : null}
            {unit.number === null ? null : (
              <span className="text-muted"> · {t("fileNo", { n: unit.number })}</span>
            )}
          </p>
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
            <li>
              <AnchorButton
                href={`/api/v1/registrations/file?unit=${encodeURIComponent(unit.key)}`}
                download
                size="sm"
                variant={downloaded ? "secondary" : "primary"}
                onClick={() => setDownloaded(true)}
                data-testid="download-file"
              >
                1. {t("download")}
              </AnchorButton>
            </li>
            <li>
              <span className="px-1 text-xs text-muted">
                2.{" "}
                {page ? (
                  <a
                    href={page}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-accent hover:underline"
                  >
                    {t("upload", { authority: AUTHORITY_NAMES[unit.authority] })}
                  </a>
                ) : (
                  t("upload", { authority: AUTHORITY_NAMES[unit.authority] })
                )}
              </span>
            </li>
            <li>
              <May do="booking:modify">
                <Button
                  size="sm"
                  variant={downloaded ? "primary" : "secondary"}
                  disabled={busy}
                  aria-busy={busy || undefined}
                  onClick={() => mark(inFile)}
                  data-testid="mark-sent"
                >
                  3. {t("mark")}
                </Button>
              </May>
            </li>
          </ol>
          {downloaded ? <p className="text-xs text-muted">{t("afterDownload")}</p> : null}
        </div>
      ) : null}
      {today.length > 0 ? (
        <ul className="flex flex-col">{today.slice(0, SHOWN).map(row)}</ul>
      ) : null}
      {today.length > SHOWN ? (
        <Folded label={t("more", { n: today.length - SHOWN })} testId="report-more">
          {today.slice(SHOWN).map(row)}
        </Folded>
      ) : null}
      {today.length === 0 && inFile.length === 0 && unit.key !== null ? (
        <p className="text-sm text-muted">{t("nothingNow")}</p>
      ) : null}
      {later.length > 0 ? (
        <Folded label={t("later", { n: later.length })} testId="report-later">
          {later.map(row)}
        </Folded>
      ) : null}
      {sent.length > 0 ? (
        <Folded label={t("sentLately", { n: sent.length })} testId="report-sent">
          {sent.map(row)}
        </Folded>
      ) : null}
    </section>
  );
}

function Folded({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <details data-testid={testId}>
      <summary className="w-fit cursor-pointer py-1 text-sm font-semibold text-muted hover:text-foreground">
        {label}
      </summary>
      <ul className="flex flex-col">{children}</ul>
    </details>
  );
}

const TONE = {
  late: "danger",
  changed: "warning",
  open: "success",
  answers: "warning",
  later: "default",
  form: "success",
  filed: "default",
  nobody: "default",
} as const;

function Row({
  stay: s,
  unit,
  now,
  busy,
  onMark,
  onUndo,
}: {
  stay: DeskFiling;
  unit: DeskUnit;
  now: string;
  busy: boolean;
  onMark: (stays: readonly DeskFiling[]) => void;
  onUndo: (s: DeskFiling) => void;
}) {
  const t = useTranslations("checkInDesk.report");
  const say = useTranslations("checkInDesk") as unknown as SayDesk;
  const locale = useLocale();
  const sheet = `/print/check-in/${s.bookingId}?listing=${s.propertyId}`;
  const may = useMay()("booking:modify");
  const ready = s.missing.length === 0;
  // whoever types a stay in on the authority's own page, or has the signed form in the drawer
  const markable = may && ready && ["open", "late", "changed", "form"].includes(s.state);
  return (
    <li
      className="flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-border py-3 text-sm first:border-t-0"
      data-testid="report-row"
      data-state={s.state}
    >
      <div className="min-w-0 flex-1 basis-52">
        <Link href={`/reservations/${s.bookingId}`} className="font-semibold hover:underline">
          <bdi>{s.guestName}</bdi>
        </Link>
        <span className="block text-xs text-muted">
          <bdi>{s.propertyTitle}</bdi> ·{" "}
          {t(arrived(s, now) ? "arrivedOn" : "arrivesOn", {
            day: day(s.arrivalDate, locale),
          })}
        </span>
      </div>
      <div className="min-w-0 flex-[2] basis-64">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Chip
            size="sm"
            color={s.state === "answers" && !arrived(s, now) ? "default" : TONE[s.state]}
          >
            {t(`states.${s.state}`)}
          </Chip>
          <span className="text-xs text-muted">
            {s.state === "filed" && s.sent
              ? [
                  whenText(s.sent.at, now, s.timezone, say, locale),
                  s.sent.by,
                  s.sent.number === null ? null : t("fileNo", { n: s.sent.number }),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : [
                  ready && s.people > 0 ? t("people", { n: s.people }) : null,
                  s.state === "later" && s.from
                    ? t("from", { when: whenText(s.from, now, s.timezone, say, locale) })
                    : s.due
                      ? t(s.due <= now ? "wasDue" : "by", {
                          when: dueText(s.due, s.timezone, say, locale),
                        })
                      : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </span>
        </span>
        <MissingGuests missing={s.missing} t={say} className="mt-1" />
        {s.byHand && s.state !== "filed" && ready ? (
          <p className="mt-1 text-xs text-muted">
            {t("byHand")}{" "}
            <a href={sheet} className="font-semibold text-accent hover:underline">
              {t("sheet")}
            </a>
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
        {!ready && s.ask ? (
          <AskCheckIn
            guests={[
              {
                bookingId: s.bookingId,
                guestName: s.guestName,
                ask: s.ask,
                first: s.linkSentAt === null,
              },
            ]}
          />
        ) : null}
        {unit.authority === "police_form" ? (
          <AnchorButton href={sheet} size="sm" data-testid="print-forms">
            {t("print")}
          </AnchorButton>
        ) : null}
        {markable ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onMark([s])}
            aria-label={t(s.state === "form" ? "keptName" : "markName", { guest: s.guestName })}
            data-testid="mark-one"
          >
            {t(s.state === "form" ? "kept" : "mark")}
          </Button>
        ) : null}
        {may && s.state === "filed" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onUndo(s)}
            aria-label={t("undoName", { guest: s.guestName })}
            data-testid="undo-sent"
          >
            {t("undo")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
