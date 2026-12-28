import { describe, expect, it } from "vitest";
import { FakeClock } from "@pms/core";
import { createLogger, loadConfig } from "@pms/runtime";
import { workerWiring } from "./wiring.js";

const PRODUCTION = {
  PMS_ENV: "production",
  DATABASE_URL: "postgres://unused",
  PMS_MASTER_KEY: "0f".repeat(32),
  PMS_SESSION_KEY: "a-session-key-of-thirty-two-characters",
  CHANNEX_API_KEY: "key",
};

const wired = (env: NodeJS.ProcessEnv) =>
  workerWiring(
    {
      config: loadConfig(env),
      log: createLogger({ level: "silent", service: "test" }),
      clock: new FakeClock("2026-10-01T09:00:00Z"),
      // nothing of these is touched while wiring
      db: { db: {} } as never,
      redis: {} as never,
      crypto: {} as never,
      sha256Hex: (s) => s,
    },
    env,
  );
const kinds = (env: NodeJS.ProcessEnv) => {
  const { wiring: w, processor } = wired(env);
  return [processor, w.payments.kind, w.billing.kind, w.payouts.kind];
};

/**
 * The worker collects instalments, sends refunds and pays owners. It has to do so with the
 * processor the guest paid with, and must never report money as moved when nothing moves it.
 */
describe("the processors of the self-hosted worker (ADR-0014)", () => {
  it("follow the keys the web app follows", () => {
    expect(kinds({ ...PRODUCTION, WHOP_API_KEY: "key" })).toEqual([
      "whop",
      "whop",
      "whop",
      "unconfigured",
    ]);
    expect(kinds({ ...PRODUCTION, STRIPE_SECRET_KEY: "key" })).toEqual([
      "stripe",
      "stripe",
      "stripe_billing",
      "stripe_connect",
    ]);
  });

  it("are the fakes in development only", () => {
    expect(kinds({})).toEqual(["fake", "fake", "fake", "fake"]);
    expect(kinds({ ...PRODUCTION, STRIPE_SECRET_KEY: "", WHOP_API_KEY: "" })).toEqual([
      "none",
      "unconfigured",
      "unconfigured",
      "unconfigured",
    ]);
  });
});

describe("plans (spec 12 §12.5)", () => {
  it("are sold by the hosted service only", () => {
    expect(wired(PRODUCTION).wiring.hosted).toBe(false);
    expect(wired({ ...PRODUCTION, PMS_MODE: "hosted" }).wiring.hosted).toBe(true);
  });
});
