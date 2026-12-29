import { redirect } from "next/navigation";

/** How guests pay is set under Financials; old links still land. */
export default function PaymentRulesMoved() {
  redirect("/financials/payment-plans");
}
