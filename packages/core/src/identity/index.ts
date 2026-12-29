export type * from "./types.js";
export type * from "./ports.js";
export {
  IdentityService,
  normaliseEmail,
  signsInByLink,
  onTheLink,
  personalPage,
  worksByLink,
  type IdentityDeps,
  type IdentityConfig,
  type SignUpInput,
  type LoginResult,
  type SignInPurpose,
  type InvitationLetter,
} from "./service.js";
export { passwordCountsFor } from "./step-up.js";
