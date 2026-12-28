import { createHash } from "node:crypto";
import { Id, IdentityService, SystemClock } from "@pms/core";
import {
  connect,
  DrizzleIdentityRepository,
  DrizzleOperatorRepository,
  withoutTenant,
  withTenant,
} from "@pms/db";
import { argon2Hasher, createCrypto, totpVerifier, DEV_MASTER_KEY } from "@pms/runtime";
import { createSampleWorkspace } from "@pms/jobs";
import { DEMO_PASSWORD } from "./demo.js";

/** `pnpm --filter @pms/testkit seed:sample`: a user with the sample portfolio, for local work. */
const handle = await connect();
if (handle.driver === "pglite") await handle.migrate();
const crypto = createCrypto(process.env.PMS_MASTER_KEY || DEV_MASTER_KEY);
const clock = new SystemClock();
const stamp = createHash("sha256").update(String(Date.now())).digest("hex").slice(0, 6);
const email = process.env.SAMPLE_EMAIL ?? `sample-${stamp}@example.com`;
const ownOrg = Id.next();
const silent = { info() {}, warn() {}, error() {}, debug() {}, child: () => silent } as never;
const user = await withTenant(
  handle.db,
  { orgId: ownOrg, actor: { type: "system", id: "seed" } },
  async (tx) => {
    const r = await new IdentityService({
      repo: new DrizzleIdentityRepository(tx),
      hasher: argon2Hasher,
      totp: totpVerifier,
      crypto,
      mailer: { send: async () => {} },
      clock,
    }).signUp({
      orgId: ownOrg,
      email,
      password: DEMO_PASSWORD,
      name: "Sofia Marques",
      deviceFingerprint: "seed",
      organization: {
        name: "My company",
        slug: `own-${stamp}`,
        country: "PT",
        defaultCurrency: "EUR",
      },
    });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.user;
  },
);
const started = Date.now();
const made = await createSampleWorkspace(
  { db: handle.db, clock, crypto, log: silent, mailer: { send: async () => {} } },
  { userId: user.id },
);
// the demo opens on the portfolio, not on the empty company that signing up made
if (process.env.SAMPLE_ONLY === "1")
  await withoutTenant(handle.db, (tx) => new DrizzleOperatorRepository(tx).purgeTenant(ownOrg));
console.log(
  JSON.stringify({ email, password: DEMO_PASSWORD, ms: Date.now() - started, ...made }, null, 2),
);
await handle.close();
