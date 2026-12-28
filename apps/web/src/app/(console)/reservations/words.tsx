import type { ReactNode } from "react";
import type { BalanceState, StayPhase, StayStatus } from "@pms/core";
import { Chip } from "@/components/ui";
import { exactMoney } from "@/lib/format";
import { channelColour, channelName } from "@/lib/channels";

/**
 * The words a reservation is shown in, shared by the list, the detail, check-in and guests:
 * a status chip, a balance in words, where the stay is, the channel with its dot.
 */
type T = (key: string, values?: Record<string, string | number>) => string;

const STATUS_COLOR: Record<StayStatus, "success" | "info" | "warning" | "default" | "danger"> = {
  confirmed: "success",
  checked_in: "info",
  checked_out: "default",
  needs_room: "warning",
  changed: "warning",
  no_show: "danger",
  cancelled: "default",
};

export function StatusChip({ status, t }: { status: StayStatus; t: T }) {
  return (
    <Chip color={STATUS_COLOR[status]} data-status={status}>
      {t(`stayStatus.${status}`)}
    </Chip>
  );
}

interface BalanceProps {
  balance: BalanceState;
  currency: string;
  otaName: string | null;
  /** What is open should have been paid by now. Until then it is only something to come. */
  dueNow: boolean;
  t: T;
  locale: string;
}

/** A balance as a word and how loud to say it: only what somebody has to act on stands out. */
function balanceSaid({ balance, currency, otaName, dueNow, t, locale }: BalanceProps): {
  text: string;
  tone: "quiet" | "good" | "act";
} | null {
  if (balance.kind === "ota")
    return { text: t("balanceWords.ota", { ota: channelName(otaName) }), tone: "quiet" };
  if (balance.kind === "paid") return { text: t("balanceWords.paid"), tone: "good" };
  if (balance.kind === "back")
    return {
      text: t("balanceWords.back", { amount: exactMoney(balance.backMinor, currency, locale) }),
      tone: "act",
    };
  if (balance.kind === "due") {
    const amount = exactMoney(balance.dueMinor, currency, locale);
    return dueNow
      ? { text: t("balanceWords.due", { amount }), tone: "act" }
      : { text: t("balanceWords.later", { amount }), tone: "quiet" };
  }
  return null;
}

/** "Paid by Airbnb", "Paid" (green), "ZAR 450 due" (amber), "ZAR 450 to come", "—". */
export function BalanceWords(props: BalanceProps) {
  const said = balanceSaid(props);
  return (
    <span
      className={
        said?.tone === "act"
          ? "font-semibold text-warning"
          : said?.tone === "good"
            ? "text-success-soft-foreground"
            : "text-muted"
      }
    >
      {said?.text ?? "—"}
    </span>
  );
}

/** The same balance as a chip, for the check-in board. */
export function BalanceChip(props: BalanceProps) {
  const said = balanceSaid(props);
  if (!said) return <span className="text-muted">—</span>;
  const paid = props.balance.kind === "ota" || props.balance.kind === "paid";
  return (
    <Chip color={paid ? "success" : said.tone === "act" ? "warning" : "default"}>{said.text}</Chip>
  );
}

/** "arrives in 11 days", "arrives today", "in house", "left 3 days ago". */
export function phaseWords(p: StayPhase, t: T): string {
  if (p.kind === "arrives")
    return p.inDays === 0
      ? t("phase.arrivesToday")
      : p.inDays === 1
        ? t("phase.arrivesTomorrow")
        : t("phase.arrivesIn", { days: p.inDays });
  if (p.kind === "in_house") return t("phase.inHouse");
  if (p.kind === "departs_today") return t("phase.departsToday");
  return p.daysAgo === 1 ? t("phase.leftYesterday") : t("phase.leftAgo", { days: p.daysAgo });
}

export function ChannelDot({
  otaName,
  direct,
  children,
}: {
  otaName: string | null;
  /** The language's own word for a stay no channel sold. */
  direct?: string;
  children?: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ background: channelColour(otaName) }}
      />
      {children ?? channelName(otaName, direct)}
    </span>
  );
}

/** "2 adults", "2 adults · 1 child". */
export function partyWords(adults: number, children: number, t: T): string {
  const a = t("party.adults", { n: adults });
  return children > 0 ? `${a} · ${t("party.children", { n: children })}` : a;
}
