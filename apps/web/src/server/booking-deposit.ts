import { LocalDate, type DepositTerms } from "@pms/core";
import { DrizzleDepositRepository, type Deposit } from "@pms/db";
import { askDeposit, depositLink } from "@pms/jobs";
import { assertBookingInProperty } from "./booking-scope";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/** The deposit a form is about, of the booking it names and no other (spec 08 §8.9b). */
export async function depositOf(ctx: ActorCtx, fd: FormData): Promise<Deposit> {
  const bookingId = await assertBookingInProperty(ctx, fd);
  const d = await new DrizzleDepositRepository(ctx.tx, ctx.orgId).get(String(fd.get("id")));
  if (d?.bookingId !== bookingId)
    throw new HttpProblem(404, "not_found", "This deposit belongs to another reservation");
  return d;
}

/** Ask for one, or change what was asked for. An answer that is not an id says why it can't be. */
export async function askThisGuest(
  ctx: ActorCtx,
  r: { bookingId: string } & DepositTerms,
): Promise<{ id: string } | "airbnb" | "over" | "left" | "terms"> {
  const { bookingId, ...terms } = r;
  return askDeposit(await container(), ctx.tx, ctx.orgId, { bookingId, terms, by: ctx.userId });
}

export async function linkToDeposit(ctx: ActorCtx, id: string): Promise<string> {
  const c = await container();
  return depositLink(
    { crypto: c.crypto, appUrl: c.config.NEXT_PUBLIC_APP_URL },
    ctx.tx,
    ctx.orgId,
    id,
  );
}

/** A day as a form sends it; null for anything else. */
export function typedDay(raw: string): string | null {
  try {
    return LocalDate.parse(raw).toString();
  } catch {
    return null;
  }
}
