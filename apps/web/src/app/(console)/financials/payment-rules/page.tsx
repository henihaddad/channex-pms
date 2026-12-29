import { redirect } from "next/navigation";

/** The rules are payment plans now (spec 10 §10.4c); old links still land. */
export default function PaymentRulesMoved() {
  redirect("/financials/payment-plans");
}
