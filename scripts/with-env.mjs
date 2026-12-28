// Runs a command with the variables of .env, when there is one: `pnpm dev`, `pnpm db:migrate` and
// `pnpm showcase`. What the shell has set wins, and a line without a value counts as not written.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const file = new URL("../.env", import.meta.url);
const written = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
const env = { ...process.env };
for (const [name, value] of Object.entries(written))
  if (value !== "" && env[name] === undefined) env[name] = value;

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { env, stdio: "inherit", shell: process.platform === "win32" });
// Ctrl+C reaches the command as well as this script, which only waits for it to finish
process.on("SIGINT", () => {});
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 1));
