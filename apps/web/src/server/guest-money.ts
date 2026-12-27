import { getTranslations } from "next-intl/server";
import { cardRefusal } from "@pms/core";
import { DrizzleReservationRepository, rawRows, sql } from "@pms/db";
import {
  GuestMoneyError,
  staffMoneyView,
  type GuestMoneyDeps,
  type MoneyActor,
  type StaffMoneyView,
  type TxRunner,
} from "@pms/jobs";
import { parsePrice } from "@/components/calendar-price";
import { engineDeps } from "./booking-engine";
import { HttpProblem } from "./errors";
import { outside, type Outside } from "./outside";
import { moneyActor } from "./reservations";
import type { ActorCtx } from "./with-permission";

/** What a button on a reservation's Money card answers: one sentence, good or bad. */
export interface MoneyAnswer {
  ok?: string;
  error?: string;
  /** A link to the guest's payment page, to send any way the person likes. */
  link?: string;
  /** More than is open was typed: say it is right and send it again. */
  unsure?: boolean;
}

/** The sentences of the Money card in the language of whoever pressed the button. */
export const sayMoney = (locale: string) =>
  getTranslations({ locale, namespace: "reservations.money" });

/** What every action on a stay's money starts from. */
export interface StayMoneyDesk {
  deps: GuestMoneyDeps;
  bookingId: string;
  currency: string;
  by: MoneyActor;
  say: Awaited<ReturnType<typeof sayMoney>>;
}

/** The booking named in the form, which has to be in the property the permission was checked for. */
export async function deskFor(ctx: ActorCtx, fd: FormData): Promise<StayMoneyDesk> {
  const bookingId = String(fd.get("bookingId"));
  const [b] = await rawRows<{ property_id: string; currency: string }>(
    ctx.tx,
    sql`select property_id, currency from booking where id = ${bookingId}`,
  );
  if (!b || b.property_id !== String(fd.get("propertyId")))
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return {
    deps: await engineDeps(),
    bookingId,
    currency: b.currency,
    by: moneyActor(ctx),
    say: await sayMoney(ctx.locale),
  };
}

/** Run it, and say in words what the person can put right; anything else is a bug and is thrown. */
export async function answer(
  desk: Pick<StayMoneyDesk, "say">,
  fn: () => Promise<MoneyAnswer>,
): Promise<MoneyAnswer> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GuestMoneyError) return { error: desk.say(`problem.${e.code}`) };
    throw e;
  }
}

/** The same for what has to wait for the card processor: done once the handler has committed. */
export const answerOutside = (
  desk: Pick<StayMoneyDesk, "say">,
  fn: (run: TxRunner) => Promise<MoneyAnswer>,
): Outside<MoneyAnswer> => outside((run) => answer(desk, () => fn(run)));

/** Why a bank said no, in words for whoever has to tell the guest. */
export const refusedBecause = (desk: Pick<StayMoneyDesk, "say">, reason: string): string =>
  desk.say(`refusal.${cardRefusal(reason)}`);

/** An amount above zero as typed in the form, in the stay's currency; null when it is not one. */
export const amountIn = (fd: FormData, name: string, currency: string): number | null =>
  parsePrice(String(fd.get(name) ?? ""), currency) || null;

/** What a page about one stay's money opens with. */
export interface MoneyPage {
  money: StaffMoneyView;
  propertyId: string;
  /** The guest's first name, and with an initial for the crumbs; null when nobody is named. */
  guest: { first: string; short: string } | null;
}

export async function moneyPage(ctx: ActorCtx, bookingId: string): Promise<MoneyPage> {
  const deps = await engineDeps();
  const [b] = await rawRows<{ property_id: string }>(
    ctx.tx,
    sql`select property_id from booking where id = ${bookingId}`,
  );
  const money = b && (await staffMoneyView(deps, ctx.tx, ctx.orgId, bookingId));
  if (!money) throw new HttpProblem(404, "not_found", "Reservation not found");
  const names = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, deps.crypto).shortNames([
    bookingId,
  ]);
  return { money, propertyId: b.property_id, guest: names.get(bookingId) ?? null };
}

/** A stay's money for the people who work here (spec 08 §8.9). */
export async function moneyOf(ctx: ActorCtx, bookingId: string): Promise<StaffMoneyView | null> {
  return staffMoneyView(await engineDeps(), ctx.tx, ctx.orgId, bookingId);
}
