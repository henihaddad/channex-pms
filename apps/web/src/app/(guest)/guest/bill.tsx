import type { ReactNode } from "react";
import type { GuestPortal } from "@pms/jobs";
import { chargeText } from "@/components/charge-text";
import { cn } from "@/components/ui";
import { money2 } from "../../(book)/book/labels";

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * The bill in the guest's words (spec 10 §10.6). Nights that were paid on a channel say so
 * instead of naming what the channel pays the host, and what is still to pay, or goes back to
 * the guest, is the same figure that the host sees.
 */
export function Bill({ p, locale, t, tc }: { p: GuestPortal; locale: string; t: Say; tc: Say }) {
  const f = p.folio;
  const cur = (minor: number) => money2(minor, p.currency, locale);
  const charges = billed(f.lines);
  const total = f.balanceMinor - f.creditMinor + f.paidMinor - f.refundedMinor;
  const nights = total - charges.reduce((a, l) => a + l.amountMinor, 0);
  const cancelled = p.status === "cancelled";
  const [label, amount] =
    f.balanceMinor > 0
      ? [t("stillToPay"), cur(f.balanceMinor)]
      : f.creditMinor > 0
        ? [t("weOwe"), cur(f.creditMinor)]
        : [t(total > 0 || (f.collectedBy && !cancelled) ? "allPaid" : "nothingToPay"), null];
  return (
    <table className="w-full text-sm" data-testid="guest-folio">
      <tbody>
        {f.collectedBy ? (
          <Row label={t("stayNights", { count: p.nights })}>
            {cancelled ? "—" : t("paidOn", { channel: f.collectedBy })}
          </Row>
        ) : cancelled && nights === 0 ? null : (
          <Row label={t("stayNights", { count: p.nights })}>{cur(nights)}</Row>
        )}
        {charges.map((l, i) => (
          <Row key={i} kind={l.kind} label={chargeText(l.description, tc)}>
            {cur(l.amountMinor)}
          </Row>
        ))}
        {total !== 0 ? (
          <Row label={t("total")} className="border-t border-border font-bold">
            {cur(total)}
          </Row>
        ) : null}
        {f.paidMinor > 0 ? (
          <Row label={t("paid")} className="text-success">
            {cur(f.paidMinor)}
          </Row>
        ) : null}
        {f.refundedMinor > 0 ? <Row label={t("givenBack")}>{cur(f.refundedMinor)}</Row> : null}
        <tr className={cn("border-t border-border", amount && "font-bold")}>
          <td className="pt-2.5 pb-1.5">{label}</td>
          <td
            className="pt-2.5 pb-1.5 text-end tabular-nums"
            data-testid="guest-balance"
            data-minor={f.balanceMinor - f.creditMinor}
          >
            {amount}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Every charge, and each tax once: the bill gets a line of VAT with everything that is added to it. */
function billed(lines: GuestPortal["folio"]["lines"]): GuestPortal["folio"]["lines"] {
  const charges = lines.filter((l) => l.kind !== "room");
  const taxes = new Map<string, (typeof charges)[number]>();
  for (const l of charges.filter((x) => TAXES.has(x.kind))) {
    const same = `${l.kind} ${l.description}`;
    const sum = taxes.get(same);
    taxes.set(same, { ...l, amountMinor: (sum?.amountMinor ?? 0) + l.amountMinor });
  }
  return [
    ...charges.filter((l) => !TAXES.has(l.kind)),
    ...[...taxes.values()].filter((l) => l.amountMinor !== 0),
  ];
}
const TAXES: ReadonlySet<string> = new Set(["tax", "tourist_tax"]);

function Row({
  label,
  kind,
  className,
  children,
}: {
  label: string;
  kind?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <tr data-kind={kind} className={className}>
      <td className="py-1.5">{label}</td>
      <td className="py-1.5 text-end tabular-nums">{children}</td>
    </tr>
  );
}

/** What cancelling now means for the guest's money, before they press the button. */
export function cancelWords(p: GuestPortal, locale: string, t: Say): string[] {
  const c = p.cancellation;
  const cur = (minor: number) => money2(minor, p.currency, locale);
  const out = [c.feeNowMinor > 0 ? t("cancelFee", { fee: cur(c.feeNowMinor) }) : t("cancelFree")];
  if (c.backMinor > 0)
    out.push(
      c.onlineMinor === c.backMinor
        ? t("cancelBack", { amount: cur(c.backMinor) })
        : c.onlineMinor === 0
          ? t("cancelBackByHost", { amount: cur(c.backMinor) })
          : t("cancelBackBoth", { amount: cur(c.backMinor), online: cur(c.onlineMinor) }),
    );
  // when nothing was paid yet, what they would owe is the fee that was just named
  if (c.dueMinor > 0 && c.dueMinor !== c.feeNowMinor)
    out.push(t("cancelStillDue", { amount: cur(c.dueMinor) }));
  return out;
}
