import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { dayInLondon } from "../../eslint.today.mjs";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The kit (src/components/ui) owns every control (ADR-0011): pages compose the kit, never a component library.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/ui/**", "src/components/link.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@heroui/react",
              message: "Removed (ADR-0011). Import from @/components/ui.",
            },
            {
              name: "next/link",
              message:
                "Import Link from @/components/link: no prefetch of per-request pages (ADR-0013).",
            },
          ],
          patterns: [
            {
              group: [
                "@heroui/*",
                "react-aria-components",
                "react-aria",
                "@react-aria/*",
                "@radix-ui/*",
                "cmdk",
              ],
              message: "Import from @/components/ui; the kit owns every control (ADR-0011).",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    // the operator's pages and the test hooks are about no place in particular
    ignores: ["src/**/*.test.{ts,tsx}", "src/app/ops/**", "src/app/api/v1/test/**"],
    rules: { "no-restricted-syntax": ["error", ...dayInLondon] },
  },
  globalIgnores([
    ".next/**",
    "dist/**",
    ".vinext/**",
    ".wrangler/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);
