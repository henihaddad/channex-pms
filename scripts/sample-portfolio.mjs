#!/usr/bin/env node
/**
 * `pnpm sample [address] [--once]`: the product with a portfolio in it. Builds and starts the web app
 * on a database of its own in memory, fills it with ten places in Portugal and thirteen months of
 * stays, and prints who can sign in. It needs no Docker, no Postgres and no keys, and touches nothing
 * of yours. Everything in it is gone when you stop it.
 *
 * Where an app already answers at the address (http://localhost:3000 if none is given) it fills that
 * one. It has to run with PMS_ENV=test PMS_TEST_HOOKS=1 and without CHANNEX_API_KEY (docs/install.md).
 *
 * The channel is a pretend one that lives in the memory of the web app, where no worker can reach
 * it. So this keeps running and does the worker's part every few seconds until the app stops;
 * `--once` fills an app that runs and leaves the rest to you.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) ?? "http://localhost:3000").replace(/\/$/, "");
const once = args.includes("--once");
const EVERY_MS = 5_000;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HERE = ["localhost", "127.0.0.1", "[::1]"];
/** Nothing of yours: no database, no channel, no card processor and no mail server. */
const ALONE = {
  PMS_ENV: "test",
  PMS_TEST_HOOKS: "1",
  LOG_LEVEL: "error",
  MAIL_TRANSPORT: "console",
  NEXT_PUBLIC_APP_URL: base,
  NEXT_TELEMETRY_DISABLED: "1",
  ...Object.fromEntries(
    [
      "DATABASE_URL",
      "PGLITE_DATA_DIR",
      "REDIS_URL",
      "CHANNEX_API_KEY",
      "WHOP_API_KEY",
      "STRIPE_SECRET_KEY",
      "RESEND_API_KEY",
      "SMTP_URL",
      "OUTBOX_KICK_URL",
    ].map((name) => [name, ""]),
  ),
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whether anything listens there. */
const answers = () =>
  fetch(`${base}/login`, { redirect: "manual", signal: AbortSignal.timeout(60_000) }).then(
    () => true,
    () => false,
  );

/** A program of this repository, run by the Node that runs this. */
const node = (script, scriptArgs, options = {}) =>
  spawn(process.execPath, [`${ROOT}${script}`, ...scriptArgs], {
    cwd: ROOT,
    stdio: "inherit",
    ...options,
  });

async function start() {
  console.log(`Nothing runs at ${base}. Building the app and starting it there …\n`);
  const built = await new Promise((done, failed) =>
    node("node_modules/turbo/bin/turbo", [
      ...["run", "build", "--filter=@pms/web"],
      ...["--ui=stream", "--output-logs=errors-only"],
    ])
      .on("error", failed)
      .on("exit", done),
  );
  if (built !== 0) throw new Error("The build failed. Did `pnpm install` run?");

  const app = node(
    "apps/web/node_modules/next/dist/bin/next",
    ["start", "-p", new URL(base).port || "80"],
    { cwd: `${ROOT}apps/web`, env: { ...process.env, ...ALONE } },
  );
  let over = false;
  process.on("exit", () => {
    over = true;
    app.kill();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  app.on("exit", () => {
    if (over) return;
    console.error("\nThe app has stopped.");
    process.exit(1);
  });
  while (!(await answers())) await pause(300);
  console.log("");
}

async function post(path, body) {
  const res = await fetch(`${base}/api/v1/test/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15 * 60_000),
  }).catch((e) => {
    throw new Error(`No answer from ${base}: ${e.cause?.message ?? e.message}`);
  });
  const text = await res.text();
  if (res.ok) return JSON.parse(text);
  if (res.status === 404)
    throw new Error(
      `What runs at ${base} cannot be filled: it is another app, or runs without its test hooks or with a Channex key. ` +
        "Start it with PMS_ENV=test PMS_TEST_HOOKS=1 and without CHANNEX_API_KEY, " +
        "or name an address where nothing runs: pnpm sample http://localhost:3005",
    );
  throw Object.assign(new Error(`${path} answered ${res.status}: ${text.slice(0, 300)}`), {
    status: res.status,
  });
}

async function step(said, run) {
  process.stdout.write(`${said} … `);
  const from = Date.now();
  const out = await run();
  console.log(`${Math.round((Date.now() - from) / 1000)} s`);
  return out;
}

/** maya@example.com, or maya2@… where an earlier sample has that one. */
async function account() {
  for (let n = 1; ; n++)
    try {
      return await post("showcase", {
        step: "account",
        email: `maya${n === 1 ? "" : n}@example.com`,
      });
    } catch (e) {
      if (e.status !== 422 || n >= 50) throw e;
    }
}

async function main() {
  const own = !(await answers());
  if (own) {
    if (once || !HERE.includes(new URL(base).hostname)) throw new Error(`No answer from ${base}.`);
    await start();
  }

  const { orgId, email } = await step("An account", account);
  const drain = (more = {}) => post("drain", { orgId, ...more });
  await step("Ten places in Portugal", async () => {
    await post("showcase", { orgId, step: "places" });
    await drain();
  });
  await step("Thirteen months of stays, conversations, reviews, owners and crews", async () => {
    await post("showcase", { orgId, step: "people" });
    await drain();
  });
  const { logins, links } = await step("What came in this morning", async () => {
    const latest = await post("showcase", { orgId, step: "latest" });
    await drain({ rollups: true, statements: true });
    return latest;
  });

  // the one the sample gives everybody: `PASSWORD` in apps/web/src/server/showcase
  console.log(`\nReady: ${base}/login\nEverybody's password: correct horse battery staple\n`);
  for (const p of [{ name: "Maya Costa, who runs it", email }, ...logins])
    console.log(`  ${p.name.padEnd(26)} ${p.email}`);
  console.log(`\n  ${"The booking site".padEnd(26)} ${base}/book?org=${orgId}`);
  // whoever cleans without an account: made for a phone, and opens without a password
  for (const l of links) console.log(`  ${`${l.name}, by link`.padEnd(26)} ${base}${l.page}`);
  if (once) return;

  console.log(
    own
      ? "\nLeave this open: the app runs in it. Ctrl-C stops it, and what is in it is gone."
      : "\nLeave this open: it does the worker's part. Ctrl-C to stop.",
  );
  // an app that does not answer three times in a row has stopped, and has forgotten its channel
  let silent = 0;
  while (silent < 3) {
    await pause(EVERY_MS);
    try {
      await drain();
      silent = 0;
    } catch (e) {
      silent = e.status === undefined ? silent + 1 : 0;
      // the app answers "Internal error" and writes the reason into its own log
      console.error(
        silent ? `No answer from ${base}.` : "The worker's part failed: see the app's log.",
      );
    }
  }
  throw new Error("The app has stopped.");
}

main().catch((e) => {
  console.error(`\n${e.message}`);
  process.exit(1);
});
