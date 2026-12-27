import { agreeHoursAction, houseAnswerAction } from "./inbox.actions";
import type { HouseAnswers } from "@pms/core";
import type { Promises } from "./reply-text";

/**
 * What a reply promised is written down (spec 09 §9.2a): the agreed hour on the booking, which the
 * cleaning and the door code follow, and an answer that holds for every guest. Returns the way back.
 */
export async function keepPromises(
  at: { propertyId: string; bookingId: string | null; known: HouseAnswers },
  x: Promises,
): Promise<{ hours: boolean; undo: () => Promise<void> }> {
  const { propertyId, bookingId } = at;
  for (const h of x.house) await houseAnswerAction({ propertyId, ...h });
  const agreed = bookingId !== null && (x.checkIn !== undefined || x.checkOut !== undefined);
  const was = agreed
    ? await agreeHoursAction({
        propertyId,
        bookingId,
        ...(x.checkIn ? { checkIn: x.checkIn } : {}),
        ...(x.checkOut ? { checkOut: x.checkOut } : {}),
      })
    : null;
  return {
    hours: agreed,
    undo: async () => {
      for (const h of x.house)
        await houseAnswerAction({ propertyId, ask: h.ask, answer: at.known[h.ask] ?? null });
      if (was && bookingId)
        await agreeHoursAction({
          propertyId,
          bookingId,
          ...(x.checkIn ? { checkIn: was.checkIn } : {}),
          ...(x.checkOut ? { checkOut: was.checkOut } : {}),
        });
    },
  };
}
