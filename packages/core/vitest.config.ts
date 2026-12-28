import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // a property test tries a hundred cases, and the build machine is ten times slower than a laptop
    testTimeout: 20_000,
  },
});
