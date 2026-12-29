"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { StayFacts } from "@pms/core";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Chip, Dialog } from "@/components/ui";
import { StayHours } from "@/components/stay-hours";
import {
  comesAt,
  dayMonth,
  languageName,
  money,
  nightsBetween,
  stay as stayRange,
} from "@/lib/format";
import type { ReplyDesk } from "@/server/replies";

interface Props {
  desk: ReplyDesk;
  guestName: string;
  guestLanguage: string | null;
  previousStays: number;
  channel: string;
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4 py-2">
    <dt className="shrink-0 text-muted">{label}</dt>
    <dd className="min-w-0 text-end font-medium">{children}</dd>
  </div>
);

/** Who is writing and everything around their stay, so nobody opens a second tab to answer. */
function PanelBody({ desk, guestName, guestLanguage, previousStays, channel }: Props) {
  const t = useTranslations("replies");
  const ts = useTranslations("stays");
  const locale = useLocale();
  const s = desk.stay;
  const facts: StayFacts | null = desk.answers.stay;
  const language = desk.answers.read.language ?? guestLanguage;
  if (!s || !facts)
    return (
      <div className="flex flex-col gap-1 text-[13px]">
        <p className="text-base font-bold" dir="auto">
          {guestName}
        </p>
        <p className="text-muted">
          <Dotted parts={[language ? languageName(language, locale) : null, channel]} />
        </p>
        <p className="text-muted">{t("panel.noStay")}</p>
      </div>
    );
  const over = facts.phase === "over" || facts.phase === "cancelled";
  const night = facts.extraNight;
  return (
    <div className="flex flex-col gap-4 text-[13px]" data-testid="guest-panel">
      <div>
        <p className="text-base font-bold" dir="auto">
          {s.guest || guestName}
        </p>
        <p className="mt-0.5 text-muted">
          <Dotted
            parts={[
              language ? languageName(language, locale) : null,
              previousStays > 0 ? t("panel.returning", { n: previousStays + 1 }) : null,
              channel,
            ]}
          />
        </p>
      </div>
      <dl className="divide-y divide-border border-y border-border">
        <Row label={ts("dates.label")}>
          <span className="tabular-nums">{stayRange(s.from, s.to, locale)}</span>
          <span className="block font-normal text-muted">
            {ts("nights", { n: nightsBetween(s.from, s.to) })} ·{" "}
            {ts("party", { adults: s.adults, children: s.children })}
          </span>
          {s.expectedAt && s.state === "expected" ? (
            <span className="block font-normal text-muted">
              {ts("expected", comesAt(s.expectedAt))}
            </span>
          ) : null}
        </Row>
        {s.asksFor.length > 0 ? (
          <Row label={ts("asksFor")}>
            <ul className="flex flex-col gap-1 font-normal" data-testid="asks-for">
              {s.asksFor.map((wish) => (
                <li key={wish} dir="auto" className="wrap-anywhere">
                  {wish}
                </li>
              ))}
            </ul>
          </Row>
        ) : null}
        <Row label={ts("room")}>
          {s.unitName && s.unitName !== s.propertyTitle ? s.unitName : (s.roomTypeTitle ?? "–")}
          {s.unitId === null && s.units.length > 1 ? (
            <Chip size="sm" color="warning" className="ms-1.5">
              {ts("waiting")}
            </Chip>
          ) : null}
        </Row>
        <Row label={ts("total")}>
          <span className="tabular-nums">{money(s.totalMinor, s.currency, locale)}</span>
          <span
            className={`block font-normal ${s.balance.kind === "due" ? "text-warning-soft-foreground" : "text-muted"}`}
          >
            {s.balance.kind === "due"
              ? ts("balance.due", { amount: money(s.balance.dueMinor, s.currency, locale) })
              : ts(`balance.${s.balance.kind}`)}
          </span>
        </Row>
      </dl>
      <StayHours
        key={`${facts.checkIn}|${facts.checkOut}`}
        propertyId={s.propertyId}
        bookingId={s.bookingId}
        checkIn={facts.checkIn}
        checkOut={facts.checkOut}
        house={facts.house}
        readOnly={over}
      />
      {over ? null : (
        <section>
          <h4 className="font-semibold">{t("panel.around")}</h4>
          <ul className="mt-1 flex flex-col gap-1 text-muted">
            {facts.phase === "ahead" || facts.phase === "today" ? (
              <li>
                {t(`panel.before.${facts.before.state}`, { time: facts.before.leavesAt ?? "" })}
              </li>
            ) : null}
            <li>{t(`panel.after.${facts.after.state}`, { time: facts.after.arrivesAt ?? "" })}</li>
            {night ? (
              <li>
                {night.free
                  ? t("panel.nightFree", {
                      date: dayMonth(s.to, locale),
                      priced: night.priceMinor === null ? "no" : "yes",
                      price:
                        night.priceMinor === null
                          ? ""
                          : money(night.priceMinor, s.currency, locale),
                    })
                  : t(night.reason === "preparation" ? "panel.nightKept" : "panel.nightTaken", {
                      date: dayMonth(s.to, locale),
                    })}
              </li>
            ) : null}
          </ul>
        </section>
      )}
      {desk.issues.length > 0 ? (
        <section data-testid="thread-issues">
          <h4 className="font-semibold">{t("panel.repairs")}</h4>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {desk.issues.map((i) => (
              <li
                key={i.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2"
              >
                <span className="min-w-0 truncate font-medium">{i.category}</span>
                <Chip size="sm" color={i.state === "closed" ? "success" : "warning"}>
                  {t(`panel.repairState.${i.state}`)}
                </Chip>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {s.notes.length > 0 ? (
        <section>
          <h4 className="font-semibold">{ts("notes")}</h4>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {s.notes.map((n, i) => (
              <li key={i} className="rounded-xl bg-warning-soft px-3 py-2" dir="auto">
                {n}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Link href={`/reservations/${s.bookingId}`} className="font-semibold underline">
        {ts("open")}
      </Link>
    </div>
  );
}

/** The panel as the third column where there is room for it, an open request first. */
export function GuestPanel({ request, ...p }: Props & { request: ReactNode }) {
  const t = useTranslations("replies");
  return (
    <aside
      aria-label={t("panel.title")}
      className="relative hidden min-h-0 overflow-y-auto rounded-card border border-border bg-surface p-4.5 min-[85rem]:block"
      data-testid="guest-aside"
    >
      {request ? <div className="mb-4 border-b border-border pb-4">{request}</div> : null}
      <PanelBody {...p} />
    </aside>
  );
}

/** The same panel behind a button on anything narrower. */
export function GuestPanelButton(p: Props) {
  const t = useTranslations("replies");
  const [open, setOpen] = useState(false);
  return (
    <span className="min-[85rem]:hidden">
      <Button
        variant="secondary"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="open-guest-panel"
      >
        {t("panel.open")}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("panel.title")} placement="side">
        <PanelBody {...p} />
        <div className="mt-auto flex justify-end">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {t("close")}
          </Button>
        </div>
      </Dialog>
    </span>
  );
}
