import { describe, expect, it } from "vitest";
import {
  FakePaymentProvider,
  SystemClock,
  UnconfiguredPaymentProvider,
  UnconfiguredPayoutProvider,
} from "@pms/core";
import { createCrypto, createLogger, DEV_MASTER_KEY, loadConfig } from "@pms/runtime";
import { wire } from "./wiring.js";

/** What the worker of a self-hosted install works with, by what its `.env` says (docs/install.md). */
function wiredWith(env: Record<string, string>) {
  const full: NodeJS.ProcessEnv = {
    ...{ PMS_ENV: "production", DATABASE_URL: "postgres://x", CHANNEX_API_KEY: "k" },
    ...{ PMS_MASTER_KEY: DEV_MASTER_KEY, PMS_SESSION_KEY: "s".repeat(40), ...env },
  };
  const parts = {
    config: loadConfig(full),
    log: createLogger({ level: "silent", service: "test" }),
    clock: new SystemClock(),
    crypto: createCrypto(DEV_MASTER_KEY),
    sha256Hex: (s: string) => s,
    // nothing here is called while the worker is put together
    ...({ db: {}, redis: {} } as Pick<Parameters<typeof wire>[0], "db" | "redis">),
  };
  return wire(parts, full);
}

describe("who takes the money on a self-hosted install (ADR-0014)", () => {
  it("nobody, when nothing is configured: no payment is ever reported that was not made", () => {
    const { processor, wiring } = wiredWith({});
    expect(processor).toBe("none");
    expect(wiring.payments).toBeInstanceOf(UnconfiguredPaymentProvider);
    expect(wiring.payouts).toBeInstanceOf(UnconfiguredPayoutProvider);
  });

  it("the processor whose key is there, as in the web app", () => {
    expect(wiredWith({ STRIPE_SECRET_KEY: "sk" }).processor).toBe("stripe");
    expect(wiredWith({ STRIPE_SECRET_KEY: "sk", WHOP_API_KEY: "w" }).processor).toBe("whop");
    // an empty line in the .env is no key
    expect(wiredWith({ STRIPE_SECRET_KEY: "", WHOP_API_KEY: "" }).processor).toBe("none");
  });

  it("the pretended one only where nobody's money is at stake", () => {
    const { wiring, processor } = wiredWith({ PMS_ENV: "development" });
    expect(processor).toBe("fake");
    expect(wiring.payments).toBeInstanceOf(FakePaymentProvider);
  });
});
