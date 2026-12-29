import { setArrivalHourAction } from "../reservations/[id]/notes.actions";
import { agreeHoursAction, houseAnswerAction } from "./inbox.actions";
import type { HouseAnswers } from "@pms/core";
import type { Promises } from "./reply-text";

/**
 * What a reply promised is written down (spec 09 §9.2a): the agreed hour on the booking, which the
 * cleaning and the door code follow, when the guest says they come, and an answer that holds for
 * every guest. Returns the way back.
 */
export async function keepPromises(
  at: { propertyId: string; bookingId: string | null; known: HouseAnswers },
  x: Promises,
): Promise<() => Promise<void>> {
  const { propertyId, bookingId } = at;
  for (const h of x.house) await houseAnswerAction({ propertyId, ...h });
  const back: Array<() => Promise<unknown>> = x.house.map(
    (h) => () => houseAnswerAction({ propertyId, ask: h.ask, answer: at.known[h.ask] ?? null }),
  );
  if (bookingId !== null && (x.checkIn !== undefined || x.checkOut !== undefined)) {
    const stay = { propertyId, bookingId };
    const was = await agreeHoursAction({
      ...stay,
      ...(x.checkIn ? { checkIn: x.checkIn } : {}),
      ...(x.checkOut ? { checkOut: x.checkOut } : {}),
    });
    back.push(() =>
      agreeHoursAction({
        ...stay,
        ...(x.checkIn ? { checkIn: was.checkIn } : {}),
        ...(x.checkOut ? { checkOut: was.checkOut } : {}),
      }),
    );
  }
  if (bookingId !== null && x.expect !== undefined) {
    const stay = { propertyId, bookingId };
    const was = await setArrivalHourAction({ ...stay, hour: x.expect });
    back.push(() => setArrivalHourAction({ ...stay, hour: was }));
  }
  return async () => {
    for (const step of back) await step();
  };
}
