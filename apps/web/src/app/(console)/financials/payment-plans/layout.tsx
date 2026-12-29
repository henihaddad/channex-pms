import type { ReactNode } from "react";
import { ClientMessages } from "@/components/client-messages";
import { PAYMENT_SENTENCE_KEYS } from "@/lib/payment-sentences";

/** The editor runs in the browser with the section's words, and shows the checkout's own sentences. */
export default function PaymentPlansLayout({ children }: { children: ReactNode }) {
  return (
    <ClientMessages
      namespaces={["paymentPlans", ...PAYMENT_SENTENCE_KEYS.map((key) => `book.${key}`)]}
    >
      {children}
    </ClientMessages>
  );
}
