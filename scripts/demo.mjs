/**
 * `pnpm demo`: the product with its sample portfolio (spec 12 §12.3b), for whoever wants to look
 * before they install anything. Node is enough: the database runs inside the web app, and no channel,
 * bank or mail server is reached. What only the worker does stays undone here (spec 14 §14.6).
 *
 *   pnpm demo           opens it, as it was left
 *   pnpm demo --fresh   starts over with a new sample
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const data = join(root, "data", "demo");
const port = process.env.PORT ?? "3000";
const email = "demo@example.com";

const env = {
  ...process.env,
  PMS_ENV: "development",
  LOG_LEVEL: "error",
  PGLITE_DATA_DIR: join(data, "db"),
  SAMPLE_EMAIL: email,
  SAMPLE_ONLY: "1",
  NEXT_PUBLIC_APP_URL: `http://localhost:${port}`,
};
// whatever this shell is set up for: the demo has a database of its own, and reaches nobody
for (const key of ["DATABASE_URL", "REDIS_URL", "CHANNEX_API_KEY", "WHOP_API_KEY"]) delete env[key];
for (const key of ["STRIPE_SECRET_KEY", "RESEND_API_KEY", "SMTP_URL"]) delete env[key];
delete env.MAIL_TRANSPORT;

const pnpm = (args, options) => ({
  command: process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  args,
  options: { cwd: root, env, shell: process.platform === "win32", ...options },
});

function run(says, args, stdio = "inherit") {
  console.log(says);
  const { command, options } = pnpm(args, { stdio });
  const done = spawnSync(command, args, options);
  if (done.status === 0) return;
  if (stdio !== "inherit") console.error(String(done.stderr || done.stdout || done.error));
  process.exit(done.status ?? 1);
}

run("Building (a minute or two the first time) …", [
  ...["exec", "turbo", "run", "build", "--filter=@pms/web", "--filter=@pms/testkit"],
  ...["--output-logs=errors-only"],
]);

const made = join(data, "sample-is-in");
if (process.argv.includes("--fresh") || !existsSync(made)) {
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  const seed = ["--filter", "@pms/testkit", "seed:sample"];
  run("Making a portfolio: eleven listings, a year of bookings …", seed, "pipe");
  mkdirSync(made);
}

const { command, args, options } = pnpm(
  ["--filter", "@pms/web", "exec", "next", "start", "-p", port],
  { stdio: ["ignore", "ignore", "inherit"] },
);
const web = spawn(command, args, options);
web.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => web.kill(signal));

const answers = () =>
  fetch(`http://localhost:${port}/api/health`).then(
    (r) => r.ok,
    () => false,
  );
while (!(await answers())) await new Promise((later) => setTimeout(later, 500));
console.log(`
  Open      http://localhost:${port}
  Sign in   ${email}
  Password  demo-password-change-me

  Nothing you do here reaches a channel, a guest or a bank. Ctrl+C stops it; pnpm demo --fresh
  starts over. To work on the code, or with real channels: README, "Quick start".
`);
