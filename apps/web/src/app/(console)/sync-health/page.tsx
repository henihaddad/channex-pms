import { getLocale, getTranslations } from "next-intl/server";
import type { DifferingNight } from "@pms/db";
import {
  Card,
  Chip,
  PageHeader,
  Stat,
  SubmitButton,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
  cn,
} from "@/components/ui";
import { guard } from "@/server/guard";
import { Dotted } from "@/components/dotted";
import { day, elapsed, money, onward } from "@/lib/format";
import { placeName } from "@/lib/place";
import { forceResyncAction } from "../properties/[id]/property.actions";
import { loadSyncHealth, loadSyncOverview, verifyNowAction } from "./sync-health.actions";

export async function generateMetadata() {
  const t = await getTranslations("syncHealth");
  return { title: t("title") };
}

/** The nightly check compares this many nights from today (RECONCILE_HORIZON_DAYS in the worker). */
const CHECKED_NIGHTS = 365;
const STATES = ["pending", "in_flight", "synced", "failed", "conflicted"] as const;

interface Range extends DifferingNight {
  to: string;
}

const nextDay = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Consecutive nights with the same room, plan, values and outcome read as one row. */
function ranges(rows: DifferingNight[]): Range[] {
  const out: Range[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (
      last &&
      last.propertyTitle === r.propertyTitle &&
      last.roomTitle === r.roomTitle &&
      last.planTitle === r.planTitle &&
      last.kind === r.kind &&
      last.state === r.state &&
      last.local === r.local &&
      last.channel === r.channel &&
      nextDay(last.to) === r.date
    ) {
      last.to = r.date;
    } else out.push({ ...r, to: r.date });
  }
  return out;
}

/**
 * Sync health (design canvas board): is every channel showing what the calendar says, what went
 * out and came in during the last day, and which nights still differ. Counters per property and
 * the connection's environment sit under "Technical details".
 */
export default async function SyncHealthPage() {
  const t = await getTranslations("syncHealth");
  const locale = await getLocale();
  const [o, perProperty] = await Promise.all([
    guard(() => loadSyncOverview()),
    guard(() => loadSyncHealth()),
  ]);
  const s = o.summary;
  const drift = s.conflictedCells + s.failedCells;
  const healthy = drift === 0 && s.unackedBookings === 0;
  const rows = ranges(o.differing);
  const peak = Math.max(1, ...s.perHour);
  const ago = (iso: string) => elapsed(iso, new Date(), locale);

  const value = (r: DifferingNight, raw: string): string => {
    if (!raw) return "—";
    if (r.kind === "availability") {
      const n = Number(raw);
      return n <= 0 ? t("closed") : t("left", { n });
    }
    let v: Record<string, unknown> = {};
    try {
      v = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return raw;
    }
    if (v.stopSell === true) return t("closed");
    if (typeof v.rate === "number")
      return `${t("rate")} ${money(v.rate, r.currency ?? "EUR", locale)}`;
    return t("open");
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("title")} />

      <section
        className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5"
        data-testid="sync-tiles"
      >
        <Stat
          label={t("status")}
          value={
            <span className={healthy ? "text-success" : "text-warning"}>
              {healthy ? t("healthy") : t("attention")}
            </span>
          }
          hint={t("statusSub", { n: s.liveProperties })}
        />
        <Stat
          label={t("drift")}
          value={<span className={drift ? "text-warning" : undefined}>{drift}</span>}
          hint={s.lastVerifiedAt ? t("verified", { ago: ago(s.lastVerifiedAt) }) : t("notVerified")}
        />
        <Stat
          label={t("sent")}
          value={String(s.changesSent24h)}
          hint={t("failed", { n: s.failedCells })}
        />
        <Stat
          label={t("received")}
          value={String(s.bookingsReceived24h)}
          hint={s.unackedBookings ? t("unacked", { n: s.unackedBookings }) : t("noneLost")}
        />
        <Stat label={t("kept")} value={String(CHECKED_NIGHTS)} hint={t("rolling")} />
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <Card
            title={t("differTitle")}
            actions={
              o.verifyRequested ? (
                <Chip size="sm" color="info" data-testid="verify-queued">
                  {t("verifyQueued")}
                </Chip>
              ) : (
                <form action={verifyNowAction}>
                  <SubmitButton
                    size="sm"
                    variant="secondary"
                    testId="verify-now"
                    pendingLabel={t("verifying")}
                  >
                    {t("verifyNow")}
                  </SubmitButton>
                </form>
              )
            }
          >
            <p className="text-sm text-muted">{t("differBody")}</p>
            {rows.length === 0 ? (
              <p
                className={cn("mt-3 text-sm font-medium", s.lastVerifiedAt && "text-success")}
                data-testid="nothing-differs"
              >
                {s.lastVerifiedAt ? t("nothingDiffers") : t("notComparedYet")}
              </p>
            ) : (
              <Table className="mt-3" dense data-testid="differing" cards="phone">
                <THead>
                  <Tr className="hover:bg-transparent">
                    <Th>{t("roomPlan")}</Th>
                    <Th>{t("nights")}</Th>
                    <Th>{t("local")}</Th>
                    <Th>{t("channel")}</Th>
                    <Th>{t("action")}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {rows.map((r) => (
                    <Tr
                      key={`${r.propertyId}|${r.roomTitle}|${r.planTitle ?? ""}|${r.kind}|${r.date}`}
                      data-testid="differing-row"
                      data-state={r.state}
                    >
                      <Td card="title">
                        <Dotted
                          parts={[
                            placeName(r.propertyTitle, r.roomTitle),
                            r.planTitle ?? t("availability"),
                          ]}
                        />
                      </Td>
                      <Td className="whitespace-nowrap" card="meta">
                        {r.to === r.date
                          ? day(r.date, locale)
                          : `${day(r.date, locale)} ${onward(locale)} ${day(r.to, locale)}`}
                      </Td>
                      <Td label={t("local")}>{value(r, r.local)}</Td>
                      <Td label={t("channel")}>{value(r, r.channel)}</Td>
                      <Td card="wide">
                        {r.state === "conflicted" ? (
                          <Chip size="sm" color="info">
                            {t("repushed")}
                          </Chip>
                        ) : (
                          <div className="flex flex-col items-start gap-1.5">
                            <Chip size="sm" color="warning">
                              {t("failedPill")}
                            </Chip>
                            {r.lastError ? (
                              <details className="max-w-xs text-xs text-muted">
                                <summary className="cursor-pointer">{t("whyFailed")}</summary>
                                <p className="mt-1 break-words">{r.lastError}</p>
                              </details>
                            ) : null}
                            <form action={forceResyncAction}>
                              <input type="hidden" name="propertyId" value={r.propertyId} />
                              <SubmitButton
                                size="sm"
                                variant="secondary"
                                pendingLabel={t("retrying")}
                                aria-label={t("retryLabel", { property: r.propertyTitle })}
                                testId="retry-failed"
                              >
                                {t("retry")}
                              </SubmitButton>
                            </form>
                          </div>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>

          <details
            className="rounded-card border border-default bg-surface p-4"
            data-testid="sync-technical"
          >
            <summary className="cursor-pointer text-sm font-semibold">{t("tech")}</summary>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted">{t("connection")}</dt>
                <dd>
                  {o.channexEnv === "production" ? t("production") : t("staging")}
                  {o.channexEnv === "staging" && o.selfHosted ? (
                    <span className="block text-xs text-muted">{t("switchHint")}</span>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">{t("lastPush")}</dt>
                <dd>{s.lastPushAt ? t("ago", { ago: ago(s.lastPushAt) }) : t("never")}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">{t("incoming")}</dt>
                <dd>{t("lastReceived", { n: s.bookingsReceived24h })}</dd>
              </div>
            </dl>
            <Table className="mt-4 text-xs" dense variant="secondary" cards="phone">
              <THead>
                <Tr className="hover:bg-transparent">
                  <Th>{t("colProperty")}</Th>
                  {STATES.map((st) => (
                    <Th key={st} className="text-end">
                      {t(`states.${st}`)}
                    </Th>
                  ))}
                  <Th className="text-end">{t("colUnacked")}</Th>
                </Tr>
              </THead>
              <TBody>
                {perProperty.map((p) => (
                  <Tr key={p.propertyId}>
                    <Td className="font-medium" card="title">
                      {p.title}
                    </Td>
                    {STATES.map((st) => (
                      <Td
                        key={st}
                        label={t(`states.${st}`)}
                        className={`text-end font-mono ${(st === "failed" || st === "conflicted") && p.cells[st] ? "text-danger" : ""}`}
                      >
                        {p.cells[st] ?? 0}
                      </Td>
                    ))}
                    <Td
                      className={`text-end font-mono ${p.unackedBookings ? "text-danger" : ""}`}
                      label={t("colUnacked")}
                    >
                      {p.unackedBookings}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </details>
        </div>

        <div className="flex flex-col gap-5">
          <Card title={t("perHour")}>
            <div
              className="flex h-24 items-end gap-[3px]"
              data-testid="per-hour"
              aria-label={t("perHour")}
              role="img"
            >
              {s.perHour.map((n, i) => (
                <span
                  key={i}
                  className={
                    i === s.perHour.length - 1
                      ? "flex-1 rounded-t-sm bg-accent"
                      : "flex-1 rounded-t-sm bg-accent/35"
                  }
                  style={{ height: `${Math.max(4, Math.round((n / peak) * 100))}%` }}
                  title={String(n)}
                />
              ))}
            </div>
            <div className="mt-1 flex justify-between text-xs text-muted">
              <span>−24 h</span>
              <span>−12 h</span>
              <span>{t("now")}</span>
            </div>
          </Card>
          <Card title={t("whatTitle")}>
            <ol className="list-decimal space-y-1 ps-5 text-sm text-muted">
              <li>{t("what1")}</li>
              <li>{t("what2")}</li>
              <li>{t("what3")}</li>
            </ol>
          </Card>
        </div>
      </div>
    </div>
  );
}
