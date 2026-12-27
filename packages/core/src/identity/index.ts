export type * from "./types.js";
export type * from "./ports.js";
export {
  IdentityService,
  normaliseEmail,
  type IdentityDeps,
  type IdentityConfig,
  type SignUpInput,
  type LoginResult,
} from "./service.js";
export { passwordCountsFor } from "./step-up.js";
