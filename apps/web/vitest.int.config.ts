import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
/** What the web app asks the database itself, against a database with its real tables. */
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.int.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
