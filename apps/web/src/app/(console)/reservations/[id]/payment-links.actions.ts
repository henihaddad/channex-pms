"use server";

import { revalidatePath } from "next/cache";
import {
  askGuest,
  paymentPanel,
  previewAsk,
  sendAgain,
  takeBack,
  type Ask,
  type AskAnswer,
  type PaymentPanel,
  type StayRef,
} from "@/server/payment-links";
import { withPermission } from "@/server/with-permission";

const atProperty = {
  scope: "property" as const,
  resolveScope: (i: StayRef) => ({ kind: "property" as const, id: i.propertyId }),
  subject: (i: StayRef) => ({ kind: "booking", id: i.bookingId }),
};
const stayIn = (fd: FormData): StayRef => ({
  propertyId: String(fd.get("propertyId")),
  bookingId: String(fd.get("bookingId")),
});
const fromForm = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: stayIn(fd).propertyId }),
  subject: (fd: FormData) => ({ kind: "payment_request", id: String(fd.get("linkId")) }),
};

/** Payment links of one stay (spec 10 §10.4c), for whoever may put something on its bill. */
export const loadPaymentPanel = withPermission<[StayRef], PaymentPanel>(
  "charge:create",
  { ...atProperty, audit: false },
  (ctx, i) => paymentPanel(ctx, i),
);

/** What the guest would read, or what is wrong, while it is being typed. */
export const previewAskAction = withPermission<[StayRef & Ask], AskAnswer<{ text: string }>>(
  "charge:create",
  { ...atProperty, audit: false },
  (ctx, i) => previewAsk(ctx, i),
);

/** Makes a link, and sends it in the conversation when that was the button. */
export const askForPaymentAction = withPermission<[StayRef & Ask & { send: boolean }], AskAnswer>(
  "charge:create",
  { ...atProperty, redact: ["note"] },
  async (ctx, i) => {
    const answer = await askGuest(ctx, i);
    revalidatePath(`/reservations/${i.bookingId}`);
    return answer;
  },
);

export const sendLinkAction = withPermission<[FormData], void>(
  "charge:create",
  fromForm,
  async (ctx, fd) => {
    await sendAgain(ctx, stayIn(fd), String(fd.get("linkId")));
    revalidatePath(`/reservations/${stayIn(fd).bookingId}`);
  },
);

export const withdrawLinkAction = withPermission<[FormData], void>(
  "charge:create",
  fromForm,
  async (ctx, fd) => {
    await takeBack(ctx, stayIn(fd), String(fd.get("linkId")));
    revalidatePath(`/reservations/${stayIn(fd).bookingId}`);
  },
);
