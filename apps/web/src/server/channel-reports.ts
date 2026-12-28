import { getTranslations } from "next-intl/server";
import type { BookingReport } from "@pms/core";
import { DrizzleBillingRepository, rawRows, sql, type ChannelReportRow } from "@pms/db";
import { askChannel, talkAbout, tellChannel, type TxRunner } from "@pms/jobs";
import { channelName } from "@/lib/channels";
import { container } from "./container";
import { noShowFee } from "./no-shows";
import { orgProvider } from "./org-provider";
import type { ActorCtx } from "./with-permission";

/**
 * Tells the channel that sold a stay something about it (spec 05 BK-13). It is written down in the
 * handler's transaction; `tell` says it once that is committed, and answers with what came of it.
 * `error` when it cannot be told now: the page is an old one, or somebody else was faster.
 */
export async function channelTeller(
  ctx: ActorCtx,
  bookingId: string,
  report: BookingReport,
): Promise<{ error: string } | { tell: (run: TxRunner) => Promise<string> }> {
  const c = await container();
  const say = await getTranslations({ locale: ctx.locale, namespace: "reservations.tell" });
  const [b] = await rawRows<{ name: string | null }>(
    ctx.tx,
    sql`select ota_name as name from booking where id = ${bookingId}`,
  );
  const channel = channelName(b?.name);
  const asked = await askChannel(c, ctx.tx, ctx.orgId, { bookingId, report, by: ctx.userId });
  if (!asked.ok) return { error: say(`why.${asked.why}`, { channel }) };
  const { clock, crypto, log } = c;
  const deps = { clock, crypto, log, provider: await orgProvider(ctx) };
  return {
    tell: async (run) => {
      const said = await tellChannel(deps, ctx.orgId, asked.id, run).catch((e: unknown) => {
        // it is written down, and goes out with the next round whatever went wrong here
        c.log.error({ err: e, orgId: ctx.orgId, reportId: asked.id }, "channel_report.failed");
        return null;
      });
      const state = said?.state ?? "waiting";
      return state === "refused"
        ? say("no", { channel, answer: said?.answer ?? "" })
        : say(`outcome.${state}`, { channel });
    },
  };
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const heard = (r: ChannelReportRow) => ({
  state: r.state,
  toldAt: iso(r.toldAt),
  answer: r.answer,
});

/** What the channel knows of a stay it sold, as the API says it; null for one that does not listen. */
export async function knownThere(ctx: ActorCtx, bookingId: string) {
  const talk = await talkAbout(await container(), ctx.tx, ctx.orgId, bookingId);
  if (!talk) return null;
  const { last, why, until } = talk.noShow;
  const card = talk.card?.last ?? null;
  return {
    noShow: last && { ...heard(last), feeWaived: last.waivedFees === true },
    // while nobody came and it does not know
    noShowCanBeToldUntil: why === null ? iso(until) : null,
    badCard: card && {
      ...heard(card),
      guestHasUntil: iso(card.otherCardBy),
      anotherCame: talk.card?.anotherCame === true,
    },
    endedForCard: talk.card?.end ? heard(talk.card.end) : null,
  };
}

/**
 * Whether the guest pays nothing for not coming: the channel then takes no commission. A property
 * that collects has its fee on the bill, or none; a channel that collects asks for its own, unless
 * the host waives it.
 */
export async function feeWaived(
  ctx: ActorCtx,
  bookingId: string,
  waivedThere: boolean,
): Promise<boolean> {
  const [b] = await rawRows<{ collects: boolean | null }>(
    ctx.tx,
    sql`select payment_collect = 'ota' as collects from booking where id = ${bookingId}`,
  );
  if (b?.collects) return waivedThere;
  const billing = new DrizzleBillingRepository(ctx.tx, ctx.orgId);
  return noShowFee(await billing.foliosForBooking(bookingId)) === 0;
}
