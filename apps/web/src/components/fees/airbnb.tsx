"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  listingWithOurs,
  oursFromListing,
  sameListing,
  type LeftOut,
  type ListingPricing,
} from "@pms/core";
import Link from "@/components/link";
import { Alert, Button, Chip, Switch } from "@/components/ui";
import { feeWords } from "@/lib/fee-words";
import type { Charges, FeePlace, OnAirbnb } from "./types";
import { discountList, feeList, isPlain } from "./words";

/** The words for a failed sending that are ours; anything else is what Airbnb said. */
const WHY = new Set(["not_linked", "changed", "unreachable"]);

export function airbnbTrouble(error: string | null, t: (key: string) => string): string {
  return error !== null && WHY.has(error) ? t(`airbnb.why.${error}`) : (error ?? "");
}

/** Whether a place's Airbnb listing charges the same, for the list and the top of the panel. */
export function AirbnbChip({ at }: { at: NonNullable<FeePlace["airbnb"]> }) {
  const t = useTranslations("feesPage");
  const state = at.follows?.state ?? "own";
  const colour = { same: "success", sending: "info", refused: "danger", own: "default" } as const;
  return (
    <Chip size="sm" color={colour[state]} data-testid="airbnb-state" data-state={state}>
      {t(`airbnb.chip.${state}`)}
    </Chip>
  );
}

/**
 * The Airbnb half of the panel (spec 10 §10.2b): what the listing charges there now, taking it
 * over, and charging the same from here on, with what Airbnb has no place for said by name.
 */
export function AirbnbPart({
  place,
  listing,
  charges,
  follow,
  onFollow,
  onUse,
  onRetry,
  can,
}: {
  place: FeePlace;
  /** Null while Airbnb is being asked. */
  listing: OnAirbnb | null;
  /** What is typed on the left at this moment. */
  charges: Charges;
  follow: boolean;
  onFollow: (on: boolean) => void;
  onUse: (theirs: ReturnType<typeof oursFromListing>) => void;
  onRetry: () => void;
  can: { change: boolean; airbnb: boolean };
}) {
  const t = useTranslations("feesPage");
  const at = place.airbnb!;
  if (!at.active)
    return (
      <p className="text-sm text-muted">
        {t("airbnb.notLive")}{" "}
        <Link href="/channels" className="font-semibold text-accent hover:underline">
          {t("airbnb.goLive")}
        </Link>
      </p>
    );
  return (
    <div className="space-y-3.5">
      {at.follows?.state === "refused" ? (
        <Alert tone="error" live={false}>
          <p>{t("airbnb.refused", { why: airbnbTrouble(at.follows.error, t) })}</p>
          {can.change && can.airbnb ? (
            <Button variant="secondary" size="sm" className="mt-2" onClick={onRetry}>
              {t("airbnb.again")}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      <Now listing={listing} charges={charges} follow={follow} onUse={onUse} can={can.change} />
      <Switch
        checked={follow}
        onChange={onFollow}
        disabled={!can.change || !can.airbnb}
        description={t("airbnb.sameHint")}
        testId="airbnb-follow"
      >
        <span className="font-medium">{t("airbnb.same")}</span>
      </Switch>
      {follow && listing?.ok ? (
        <LeftOutList listing={listing.listing} charges={charges} currency={place.currency} />
      ) : null}
    </div>
  );
}

/** What guests pay on Airbnb today, in the words we use for our own fees. */
function Now({
  listing,
  charges,
  follow,
  onUse,
  can,
}: {
  listing: OnAirbnb | null;
  charges: Charges;
  follow: boolean;
  onUse: (theirs: ReturnType<typeof oursFromListing>) => void;
  can: boolean;
}) {
  const t = useTranslations("feesPage");
  const tf = useTranslations("fees");
  const locale = useLocale();
  if (listing === null)
    return (
      <p className="text-sm text-muted" role="status">
        {t("airbnb.asking")}
      </p>
    );
  if (!listing.ok) return <p className="text-sm text-muted">{t("airbnb.noAnswer")}</p>;
  const theirs = oursFromListing(listing.listing);
  const { next } = listingWithOurs(listing.listing, charges);
  const same = sameListing(listing.listing, next);
  const items = [
    ...feeList(theirs.fees, listing.listing.currency, (k, v) => tf(k, v), locale),
    ...discountList(theirs.discounts, (k, v) => t(k, v), locale),
  ];
  return (
    <div className="rounded-xl border border-border p-3.5 text-sm" data-testid="airbnb-now">
      <p className="font-medium">{t("airbnb.now")}</p>
      {items.length === 0 ? (
        <p className="mt-1 text-muted">{t("airbnb.nothing")}</p>
      ) : (
        <ul className="mt-1.5 space-y-1 text-muted">
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
        {same ? (
          <span className="font-semibold text-success-soft-foreground">{t("airbnb.isSame")}</span>
        ) : (
          <>
            {!isPlain(theirs) && can ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onUse(theirs)}
                data-testid="use-airbnb"
              >
                {t("airbnb.use")}
              </Button>
            ) : null}
            <span className="text-xs text-muted">
              {t(follow ? "airbnb.willChange" : "airbnb.differs")}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/** Each thing Airbnb cannot charge the way it is set here, and what to do about it. */
function LeftOutList({
  listing,
  charges,
  currency,
}: {
  listing: ListingPricing;
  charges: Charges;
  currency: string;
}) {
  const t = useTranslations("feesPage");
  const tf = useTranslations("fees");
  const locale = useLocale();
  const { left } = listingWithOurs(listing, charges);
  if (left.length === 0) return null;
  const what = (l: LeftOut): ReactNode => {
    const fee = charges.fees.find((f) => f.id === l.id);
    return fee
      ? feeWords(fee, currency, (k, v) => tf(k, v), locale)
      : t(l.id === "early_bird" ? "early" : "late");
  };
  return (
    <Alert tone="warning" live={false} title={t("airbnb.leftTitle")} data-testid="airbnb-left">
      <ul className="space-y-1.5">
        {left.map((l) => (
          <li key={l.id}>
            <span className="font-semibold">{what(l)}</span>: {t(`airbnb.left.${l.why}`)}
          </li>
        ))}
      </ul>
    </Alert>
  );
}
