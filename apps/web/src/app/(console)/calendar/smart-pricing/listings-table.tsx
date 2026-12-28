"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { SmartPricingSettings } from "@pms/core";
import type { SmartRunSummary } from "@pms/db";
import { useMay } from "@/components/doors";
import Link from "@/components/link";
import { Alert, announce, Button, Chip, Table, TBody, Td, Th, THead, Tr } from "@/components/ui";
import { roughMoney, signedPercent } from "@/components/smart-pricing-text";
import { arrow, money } from "@/lib/format";
import { applyAllSmartPricingAction, setSmartPricingModeAction } from "./smart-pricing.actions";

export interface ListingRow {
  ratePlanId: string;
  name: string;
  city: string | null;
  currency: string;
  configured: boolean;
  settings: Pick<SmartPricingSettings, "mode" | "baseMinor" | "minMinor" | "maxMinor">;
  lastRun: SmartRunSummary | null;
}

const STEPS = ["apply", "automatic", "suggest", "off"] as const;

/** The listings, with the four things a manager does to several of them at once. */
export function ListingsTable({ listings }: { listings: ListingRow[] }) {
  const t = useTranslations("smartPricing");
  const locale = useLocale();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busy, act] = useTransition();
  /** Somebody who only reads has nothing to pick listings for. */
  const edits = useMay()("yield_rule:update");
  const able = listings.filter((l) => l.configured);
  const every = able.length > 0 && picked.size === able.length;
  const pick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const run = (step: (typeof STEPS)[number]) =>
    act(async () => {
      const ratePlanIds = [...picked];
      const r = await (
        step === "apply"
          ? applyAllSmartPricingAction({ ratePlanIds })
          : setSmartPricingModeAction({ ratePlanIds, mode: step })
      ).catch(() => null);
      const text = !r?.ok
        ? t("failed.other")
        : [
            step === "apply" || step === "automatic"
              ? t("done.applied", { n: r.nights })
              : t("bulk.done", { n: r.listings }),
            r.skipped > 0 ? t("bulk.skipped", { n: r.skipped }) : null,
          ]
            .filter(Boolean)
            .join(" ");
      setNote({ tone: r?.ok ? "success" : "error", text });
      announce(text);
      if (r?.ok) setPicked(new Set());
    });

  return (
    <div className="flex flex-col gap-3">
      {note ? (
        <Alert tone={note.tone} data-testid="smart-pricing-note">
          {note.text}
        </Alert>
      ) : null}
      <Table data-testid="smart-pricing-listings">
        <THead>
          <Tr className="hover:bg-transparent">
            {edits ? (
              <Th className="w-10 pe-0">
                <input
                  type="checkbox"
                  aria-label={t("bulk.all")}
                  checked={every}
                  disabled={able.length === 0}
                  onChange={() =>
                    setPicked(every ? new Set() : new Set(able.map((l) => l.ratePlanId)))
                  }
                  className="size-4.5 accent-accent"
                />
              </Th>
            ) : null}
            <Th>{t("overview.listing")}</Th>
            <Th>{t("overview.mode")}</Th>
            <Th className="hidden lg:table-cell">{t("overview.limits")}</Th>
            <Th className="hidden text-end sm:table-cell">{t("overview.next30")}</Th>
            <Th className="text-end">{t("overview.toReview")}</Th>
          </Tr>
        </THead>
        <TBody>
          {listings.map((l) => {
            const { settings: s, lastRun: r } = l;
            const href = `/calendar/smart-pricing/${l.ratePlanId}`;
            const m = (v: number | null) => money(v, l.currency, locale);
            const rough = (v: number | null) => roughMoney(v, l.currency, locale);
            const diff =
              r?.nowAverageMinor && r.rulesAverageMinor
                ? Math.round(
                    ((r.rulesAverageMinor - r.nowAverageMinor) * 100) / r.nowAverageMinor,
                  ) * 100
                : 0;
            return (
              <Tr key={l.ratePlanId} data-testid="smart-pricing-listing">
                {edits ? (
                  <Td className="pe-0">
                    <input
                      type="checkbox"
                      aria-label={l.name}
                      checked={picked.has(l.ratePlanId)}
                      disabled={!l.configured}
                      onChange={(e) => pick(l.ratePlanId, e.target.checked)}
                      className="size-4.5 accent-accent"
                    />
                  </Td>
                ) : null}
                <Td>
                  <Link href={href} className="font-semibold text-foreground hover:underline">
                    {l.name}
                  </Link>
                  {l.city ? <span className="block text-xs text-muted">{l.city}</span> : null}
                </Td>
                <Td>
                  <Chip
                    size="sm"
                    color={
                      s.mode === "automatic"
                        ? "success"
                        : s.mode === "suggest"
                          ? "accent"
                          : "default"
                    }
                  >
                    {l.configured ? t(`mode.${s.mode}`) : t("overview.notSetUp")}
                  </Chip>
                </Td>
                <Td className="hidden tabular-nums lg:table-cell">
                  {s.baseMinor === null ? (
                    <span className="text-muted">—</span>
                  ) : (
                    <>
                      <span className="text-muted">{m(s.minMinor)} · </span>
                      <strong>{m(s.baseMinor)}</strong>
                      <span className="text-muted"> · {m(s.maxMinor)}</span>
                    </>
                  )}
                </Td>
                <Td className="hidden text-end tabular-nums sm:table-cell">
                  {r && r.nowAverageMinor !== null && s.mode !== "off" ? (
                    <>
                      {s.mode === "suggest" && diff !== 0 ? (
                        <span className="text-muted">
                          {rough(r.nowAverageMinor)} {arrow(locale)}{" "}
                        </span>
                      ) : null}
                      <strong>{rough(r.rulesAverageMinor)}</strong>
                      {s.mode === "suggest" && diff !== 0 ? (
                        <span className="block text-xs text-muted">
                          {signedPercent(diff, locale)}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </Td>
                <Td className="text-end">
                  {s.mode === "suggest" && r && r.changed > 0 ? (
                    <Link
                      href={`${href}#changes`}
                      className="font-semibold whitespace-nowrap text-accent hover:underline"
                    >
                      {t("overview.nights", { n: r.changed })}
                    </Link>
                  ) : (
                    <span className="text-muted">
                      {s.mode === "automatic" ? t("overview.byItself") : "—"}
                    </span>
                  )}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
      {picked.size > 0 ? (
        <div
          role="region"
          aria-label={t("bulk.title", { n: picked.size })}
          data-testid="bulk-bar"
          className="sticky bottom-20 z-20 flex flex-wrap items-center gap-2 rounded-card border border-border bg-surface px-4 py-3 shadow-float lg:bottom-4"
        >
          <p className="min-w-0 flex-1 basis-40 text-sm font-semibold">
            {t("bulk.title", { n: picked.size })}
          </p>
          {STEPS.map((step) => (
            <Button
              key={step}
              size="sm"
              variant={step === "apply" ? "primary" : "secondary"}
              disabled={busy}
              onClick={() => run(step)}
              data-testid={`bulk-${step}`}
            >
              {t(`bulk.${step}`)}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
