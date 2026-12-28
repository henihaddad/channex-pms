"use server";

import { revalidatePath } from "next/cache";
import { answerRequest, RequestAnswer, requestDesk, type RequestDesk } from "@/server/requests";
import { withPermission } from "@/server/with-permission";

/** The Airbnb guests who wait for an answer, and what became of the latest others (spec 09 §9.12). */
export const loadRequests = withPermission<[], RequestDesk>(
  "booking:read",
  { scope: "organization", audit: false },
  (ctx) => requestDesk(ctx),
);

export type Answered = { ok: true } | { ok: false; words: string };

/** Answer one: recorded here, carried to Airbnb by the worker. */
export const answerRequestAction = withPermission<[RequestAnswer], Answered>(
  "booking:modify",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    subject: (i) => ({ kind: "booking_request", id: i.requestId }),
    schema: RequestAnswer,
    redact: ["message"],
    refused: (words) => ({ ok: false, words }),
  },
  async (ctx, i) => {
    await answerRequest(ctx, i);
    revalidatePath("/reservations/requests");
    revalidatePath("/inbox");
    revalidatePath("/");
    return { ok: true };
  },
);
