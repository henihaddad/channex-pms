import { redirect } from "next/navigation";

/** Payment rules became payment plans (spec 10 §10.4c); old links still land. */
export default function PaymentRulesMoved() {
  redirect("/financials/payment-plans");
}
