import type { WentBack } from "@pms/db";
import type { EngineDeps } from "./booking-engine.js";
import type { TxRunner } from "./channels.js";
import { seeToPayment } from "./checkout.js";
import { seeToDeposit } from "./deposits.js";
import type { SeeTo, StuckEnd } from "./money-back.js";
import { seeToRefund } from "./refunds.js";

/**
 * Somebody sees to money that did not reach a guest's card (spec 10 §10.4b, PAY-9), whichever of
 * those that `moneyStuck` lists it is. However many press at once, it goes back one time.
 */
export function seeToMoney(
  deps: EngineDeps,
  orgId: string,
  what: WentBack,
  m: SeeTo,
  run: TxRunner,
): Promise<StuckEnd> {
  const see = { refund: seeToRefund, deposit: seeToDeposit, payment: seeToPayment }[what];
  return see(deps, orgId, m, run);
}
