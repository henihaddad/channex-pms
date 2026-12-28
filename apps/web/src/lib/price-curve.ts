import { Money, type CurveNight } from "@pms/core";

/** Geometry of the price chart (spec 06 §6.5). Nothing here is an amount: only where one is drawn. */

export interface ChartScale {
  /** Prices with a line across the chart, lowest first. */
  ticks: number[];
  /** Where a price sits, in percent from the top. */
  y: (minor: number) => number;
}

/** About three round prices that frame every night's own price and its price under the rules. */
export function chartScale(nights: readonly CurveNight[], currency: string): ChartScale | null {
  const prices = nights.flatMap((n) =>
    [n.own, n.kept === "closed" ? null : n.rate].filter((v): v is number => v !== null),
  );
  if (prices.length === 0) return null;
  const unit = 10 ** Money.exponent(currency);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  // a flat line still needs a frame around it
  const spread = Math.max(high - low, high * 0.1, unit);
  const step = niceStep(spread / 2.5, unit);
  const from = Math.max(0, Math.floor((low - spread * 0.08) / step) * step);
  const to = Math.ceil((high + spread * 0.08) / step) * step;
  const ticks: number[] = [];
  for (let v = from; v <= to; v += step) ticks.push(v);
  return { ticks, y: (minor) => Math.round((1 - (minor - from) / (to - from)) * 1e4) / 100 };
}

/** 1, 2 or 5 times a power of ten of the currency's unit: the round numbers people think in. */
function niceStep(rough: number, unit: number): number {
  const units = Math.max(1, rough / unit);
  const power = 10 ** Math.floor(Math.log10(units));
  const step = [1, 2, 5, 10].find((m) => m * power >= units) ?? 10;
  return step * power * unit;
}

/** A price per night as a staircase, one unit wide per night; nights without a price leave a gap. */
export function stepPath(values: ReadonlyArray<number | null>, y: (minor: number) => number) {
  return values
    .map((v, i) => {
      if (v === null) return "";
      const joined = i > 0 && values[i - 1] !== null;
      return `${joined ? `V${y(v)}` : `M${i} ${y(v)}`}H${i + 1}`;
    })
    .join("");
}

/**
 * Where each month begins. The first night is named too, unless the next month starts so soon
 * after it that the two names would touch.
 */
export function monthMarks(dates: readonly string[]) {
  const starts = dates.flatMap((date, index) =>
    index === 0 || date.endsWith("-01") ? [{ index, date, month: Number(date.slice(5, 7)) }] : [],
  );
  const [first, second] = starts;
  return first && second && second.index - first.index < dates.length / 10
    ? starts.slice(1)
    : starts;
}

/** Nights the chart shows at once; the rest of the year is a press away. */
export const CHART_NIGHTS = 90;

/** Where to open the chart: today, unless what it is about starts later than that window shows. */
export function chartStart(nights: readonly CurveNight[], about: (n: CurveNight) => boolean) {
  const first = nights.findIndex(about);
  return first < (CHART_NIGHTS * 2) / 3 ? 0 : first - 7;
}
