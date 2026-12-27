import type {
  DemandBasis,
  NightState,
  PriceStep,
  SmartPlan,
  SmartPricingSettings,
} from "@pms/core";
import type { SmartPlanTotals } from "@pms/db";

/** Wire types of the smart pricing screens (spec 06 §6.5c), shared by the server and the browser. */

/** One base rate plan as the portfolio page lists it. */
export interface PlaceView {
  ratePlanId: string;
  propertyId: string;
  name: string;
  city: string | null;
  photoUrl: string | null;
  currency: string;
  units: number;
  settings: SmartPricingSettings;
  enabledAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  totals: SmartPlanTotals | null;
  earned: { netMinor: number; nights: number } | null;
}

/** One night ahead: date, state, price now, smart price, minimum stay to set, the limit that decided, why. */
export interface PreviewNight {
  d: string;
  s: NightState;
  c: number | null;
  p: number;
  m: number | null;
  r: "floor" | "ceiling" | "step" | null;
  w: PriceStep[];
}

export interface PricingPreview {
  baseMinor: number;
  baseFrom: SmartPlan["baseFrom"];
  basis: DemandBasis;
  ownNights: number;
  summary: SmartPlan["summary"];
  nights: PreviewNight[];
}

export interface ReplayView {
  from: string;
  soldNights: number;
  emptyNights: number;
  higher: number;
  lower: number;
  same: number;
  paidMinor: number;
  carefulMinor: number;
  hopefulMinor: number;
  examples: Array<{ d: string; paid: number | null; p: number; w: PriceStep[] }>;
}

export interface PricingDetail {
  place: PlaceView;
  today: string;
  preview: PricingPreview | null;
  replay: ReplayView | null;
  holidays: Array<{ d: string; code: string }>;
  others: Array<{ ratePlanId: string; name: string; currency: string }>;
}
