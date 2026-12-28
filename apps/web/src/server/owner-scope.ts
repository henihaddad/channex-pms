import { cookies } from "next/headers";
import { OWNER_SCOPE_COOKIE } from "./auth-flows";

/**
 * Portal permission checks target the owner's own group (set at magic-link sign-in), so the
 * `owner` role's group-scoped grant satisfies them and nothing wider does. Every handler then
 * narrows again to the owner record linked to this login (OWN-3).
 */
async function ownerGroupScope(): Promise<{ kind: "group"; id: string }> {
  const id = (await cookies()).get(OWNER_SCOPE_COOKIE)?.value ?? "";
  return { kind: "group", id };
}

export const ownScope = {
  scope: "group" as const,
  resolveScope: ownerGroupScope,
  narrows: ["own", "limited"] as const,
  audit: false,
};
