import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
/** Unit tests only; Playwright specs under e2e/ are run by `pnpm test:e2e`. */
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["src/**/*.int.test.ts"],
  },
});
