import { useLocale } from "next-intl";
import { guestPrice, Money } from "@pms/core";
import type { PlanRow } from "@/components/calendar-grid";
import type { CalendarLabels } from "@/components/calendar-labels";
import {
  cellOn,
  isWeekend,
  plural,
  SyncMark,
  syncWord,
  type SyncState,
} from "@/components/calendar-shared";
import { whyMinStay, WhyPriceRows } from "@/components/calendar-why";
import { isRtl } from "@/i18n/direction";
import { channelNameOf } from "@/lib/channels";
import { day as dayLabel, money as moneyText, signedPercent } from "@/lib/format";

const TONE: Record<SyncState, string> = {
  synced: "text-success-soft-foreground",
  pending: "text-muted",
  in_flight: "text-info",
  failed: "text-danger",
  conflicted: "text-warning-soft-foreground",
};
const CARD_W = 264;

/**
 * What one night costs and why, and what each guest sees, on hover or beside the night the
 * keyboard is on (CAL-2). It grows away from the nearest edge, so its last line is never cut.
 */
export function NightCard({
  L,
  row,
  date,
  night,
  inside,
  id,
  onPointerEnter,
  onPointerLeave,
}: {
  L: CalendarLabels;
  row: PlanRow;
  date: string;
  /** Where the night is in the window. */
  night: DOMRect;
  /** The calendar around it: the card stays on it where it can, off the panel beside it. */
  inside: DOMRect;
  /** Set when the card describes the focused night (it is then the cell's description). */
  id?: string;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const locale = useLocale();
  const cell = cellOn(row.ratePlan.cells, date);
  const v = cell?.[1];
  const cur = row.property.currency;
  const note = row.property.notes[`${row.ratePlan.id}|${date}`];
  const otas = row.property.channels.filter((c) => c !== "direct" && c !== "other");
  const stayRule = v ? whyMinStay(v, cell![4], L, locale) : null;
  const y = night.top;
  const upper = y < window.innerHeight / 2;
  const right = night.right + 8;
  const left = night.left - 8 - CARD_W;
  const [after, before] = isRtl(locale) ? [left, right] : [right, left];
  const on = (x: number) => x >= inside.left && x + CARD_W <= inside.right;
  const x = !on(after) && on(before) ? before : after;
  return (
    <div
      id={id}
      role={id ? "tooltip" : undefined}
      className="fixed z-40 rounded-card border border-border bg-surface px-3.5 py-3 text-xs shadow-float"
      style={{
        width: CARD_W,
        left: Math.max(12, Math.min(x, window.innerWidth - CARD_W - 12)),
        ...(upper
          ? { top: Math.max(8, y - 8) }
          : { bottom: Math.max(8, window.innerHeight - y - 62) }),
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      data-testid="night-card"
    >
      <div className="flex items-baseline justify-between gap-2">
        <strong className="text-[13px]">{dayLabel(date, locale)}</strong>
        {isWeekend(date) ? <span className="text-muted">{L.weekend}</span> : null}
      </div>
      <p className="truncate-name text-muted">{row.property.title}</p>
      <table className="mt-2 w-full border-collapse [&_td]:py-[3px] [&_td+td]:text-end [&_td+td]:whitespace-nowrap [&_td+td]:tabular-nums">
        <tbody>
          <tr>
            <td>{L.yourPrice}</td>
            <td className="font-bold">{moneyText(v?.rate, cur, locale)}</td>
          </tr>
          {v && cell?.[4] ? (
            <WhyPriceRows values={v} rules={cell[4]} currency={cur} L={L} locale={locale} />
          ) : null}
          {v?.rate !== undefined && otas.length > 0 ? (
            <>
              <tr>
                <td colSpan={2}>{L.guestsSee}</td>
              </tr>
              {otas.map((ch) => {
                const bps = row.property.pricing.markupBps[ch] ?? 0;
                const shown = guestPrice(
                  Money.of(v.rate!, cur),
                  bps,
                  row.property.pricing.rounding,
                );
                return (
                  <tr key={ch} className="text-muted">
                    <td className="ps-3">
                      {channelNameOf(ch as "airbnb")}
                      {bps === 0 ? "" : ` ${signedPercent(bps, locale)}`}
                    </td>
                    <td>{moneyText(shown.minor, cur, locale)}</td>
                  </tr>
                );
              })}
              <tr className="text-muted">
                <td className="ps-3">{channelNameOf("direct")}</td>
                <td>{moneyText(v.rate, cur, locale)}</td>
              </tr>
            </>
          ) : null}
          <tr>
            <td>{L.minStayShort}</td>
            <td>{plural(L.nights, { n: v?.minStay ?? 1 }, locale)}</td>
          </tr>
          {stayRule ? (
            <tr className="text-muted">
              <td className="ps-3" colSpan={2}>
                {stayRule}
              </td>
            </tr>
          ) : null}
          {v?.stopSell || v?.closedToArrival ? (
            <tr>
              <td>{L.status}</td>
              <td>{v.stopSell ? L.blocked : L.closedToArrival}</td>
            </tr>
          ) : null}
          {cell ? (
            <tr>
              <td>{L.sync}</td>
              <td className={TONE[cell[2]]}>
                <span className="inline-flex items-center gap-1">
                  <SyncMark state={cell[2]} />
                  {syncWord(cell[2], L)}
                </span>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {note ? (
        <p className="mt-2 rounded-lg bg-warning-soft px-2 py-1 text-warning-soft-foreground">
          {note}
        </p>
      ) : null}
      <p className="mt-2 text-muted">{L.hoverHint}</p>
    </div>
  );
}
