import { headers } from "next/headers";
import { z } from "zod";
import {
  deviceName,
  isTimeZone,
  NEW_PHONE,
  pushAddress,
  type PhoneSetting,
  type PushOutcome,
  type PushSubscriptionKeys,
} from "@pms/core";
import {
  DrizzleBriefRepository,
  DrizzlePhoneRepository,
  type PhoneDevice,
  type PhonePerson,
  type RingLogRow,
  type Tx,
} from "@pms/db";
import { ringOnce } from "@pms/jobs";
import type { BrowserSubscription } from "@/lib/phone-browser";
import { keepLanguage } from "./brief";
import { container } from "./container";
import { badRequest } from "./errors";
import { thisBrowser } from "./session";
import type { ActorCtx } from "./with-permission";

/**
 * The phones of whoever is signed in (spec 09 §9.13; personas: the owner-operator, the property
 * manager, guest relations and the operations coordinator): which ones ring, what for, and what
 * they were asked about lately.
 */
export interface PhonePage {
  setting: PhoneSetting;
  /** The clock of the first listing: what the form offers beside the reader's own. */
  homeZone: string;
  devices: (PhoneDevice & { here: boolean })[];
  log: RingLogRow[];
  publicKey: string;
  /** Names this person in this organization, for the browser to remember whose phone it is. */
  who: string;
  /** Where a phone opens this page. */
  url: string;
}

/** What a browser hands over, as it comes in. */
export const subscriptionShape = z.object({
  endpoint: z.string().min(1).max(2_000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

/** on: it rings from now on, and whether the first message was taken. Off: we can't reach it. */
export type SwitchedOn = { on: true; rang: PushOutcome } | { on: false };

export const phoneKey = async (): Promise<string> => (await container()).push.publicKey();

export const whoIs = (orgId: string, personId: string): string => `${orgId}:${personId}`;

async function repoOf(tx: Tx, orgId: string): Promise<DrizzlePhoneRepository> {
  return new DrizzlePhoneRepository(tx, orgId, (await container()).crypto);
}

/** An address at a push service we know, a key on the curve and a secret; null for anything else. */
function reachable({ endpoint, keys }: BrowserSubscription): PushSubscriptionKeys | null {
  const address = pushAddress(endpoint);
  const [key, secret] = [
    Buffer.from(keys.p256dh, "base64url"),
    Buffer.from(keys.auth, "base64url"),
  ];
  if (address === null || key.length !== 65 || key[0] !== 4 || secret.length !== 16) return null;
  return {
    endpoint: address,
    p256dh: key.toString("base64url"),
    auth: secret.toString("base64url"),
  };
}

const appUrl = async () => (await container()).config.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");

/** One message to one phone, to hear that it works. */
async function ring(tx: Tx, orgId: string, person: PhonePerson, deviceId: string) {
  const { clock, crypto, push } = await container();
  return ringOnce({ clock, crypto, push, appUrl: await appUrl() }, tx, orgId, person, deviceId);
}

async function register(
  tx: Tx,
  orgId: string,
  person: PhonePerson,
  raw: BrowserSubscription,
  again: boolean,
): Promise<string | null> {
  const to = reachable(raw);
  if (!to) return null;
  return (await repoOf(tx, orgId)).register(person, to, {
    label: deviceName((await headers()).get("user-agent") ?? ""),
    // nobody signs in on a cleaner's page: there its address alone tells one phone from another
    browser: person.kind === "user" ? await thisBrowser() : null,
    nowIso: (await container()).clock.now().toString(),
    again,
  });
}

/**
 * This browser rings for them from now on, and says so at once: whoever switches it on hears that
 * it works, or reads that it does not.
 */
export async function switchOn(
  tx: Tx,
  orgId: string,
  person: PhonePerson,
  raw: BrowserSubscription,
): Promise<SwitchedOn> {
  const id = await register(tx, orgId, person, raw, false);
  if (id === null) return { on: false };
  return { on: true, rang: (await ring(tx, orgId, person, id)) ?? "refused" };
}

/**
 * A browser that was on says where it is now, without a sound. False when its owner took it off
 * the list in the meantime; a cleaner has no list, and whoever has their address is them.
 */
export async function keepOn(
  tx: Tx,
  orgId: string,
  person: PhonePerson,
  raw: BrowserSubscription,
): Promise<boolean> {
  return (await register(tx, orgId, person, raw, person.kind === "user")) !== null;
}

export async function switchOff(
  tx: Tx,
  orgId: string,
  personId: string,
  endpoint: string,
): Promise<void> {
  await (await repoOf(tx, orgId)).forgetAddress(personId, endpoint);
}

export const mine = (ctx: ActorCtx): PhonePerson => ({ kind: "user", id: ctx.userId });

export async function phonePage(ctx: ActorCtx): Promise<PhonePage> {
  const repo = await repoOf(ctx.tx, ctx.orgId);
  const homeZone = await new DrizzleBriefRepository(ctx.tx, ctx.orgId).clockOfHomes();
  const saved = (await repo.settings([ctx.userId])).get(ctx.userId);
  const browser = await thisBrowser();
  const devices = await repo.devices(ctx.userId);
  return {
    setting: saved ?? { ...NEW_PHONE, timezone: homeZone },
    homeZone,
    devices: devices.map((d) => ({ ...d, here: d.browser !== null && d.browser === browser })),
    log: await repo.log(ctx.userId),
    publicKey: await phoneKey(),
    who: whoIs(ctx.orgId, ctx.userId),
    url: `${await appUrl()}/phone`,
  };
}

/** The first phone brings its owner's clock along: quiet hours are theirs, wherever the homes are. */
export async function switchOnMine(
  ctx: ActorCtx,
  raw: BrowserSubscription,
  timezone: string,
): Promise<SwitchedOn> {
  const repo = await repoOf(ctx.tx, ctx.orgId);
  if (isTimeZone(timezone) && !(await repo.settings([ctx.userId])).has(ctx.userId))
    await repo.saveSetting(ctx.userId, { ...NEW_PHONE, timezone });
  // the words on it are those of the account, and this is the language they read
  await keepLanguage(ctx);
  return switchOn(ctx.tx, ctx.orgId, mine(ctx), raw);
}

export async function savePhone(ctx: ActorCtx, wanted: PhoneSetting): Promise<void> {
  if (!isTimeZone(wanted.timezone)) throw badRequest("no such time zone");
  await (await repoOf(ctx.tx, ctx.orgId)).saveSetting(ctx.userId, wanted);
  await keepLanguage(ctx);
}

export const tryMine = (ctx: ActorCtx, deviceId: string): Promise<PushOutcome | null> =>
  ring(ctx.tx, ctx.orgId, mine(ctx), deviceId);

export async function forgetMine(ctx: ActorCtx, deviceId: string): Promise<void> {
  await (await repoOf(ctx.tx, ctx.orgId)).forget(ctx.userId, deviceId);
}
