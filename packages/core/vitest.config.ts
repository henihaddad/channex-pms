import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // the property tests count, they don't wait: a busy machine takes three times as long for them
    testTimeout: 20_000,
  },
});
