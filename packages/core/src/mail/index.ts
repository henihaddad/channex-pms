export { writeMail, letterFor, MAIL_TEMPLATES, type MailRequest, type MailHouse } from "./write.js";
export { GUEST_TEMPLATES, type GuestTemplate, type LetterPayment } from "./guest-letters.js";
export { letterAsMessage } from "./message.js";
export { exampleLetter, type ExamplePlace } from "./example.js";
export { linkChat, type LinkWork } from "./link-words.js";
export { accountLanguage, guestLanguage, linkLanguage } from "./fill.js";
export { DEFAULT_COLOUR, webAddress } from "./html.js";
export { hexColour, hostPalette, inkOn, type HostPalette } from "./colour.js";
export {
  isMailAddress,
  isPhone,
  letterheadParams,
  NO_CONTACT,
  parseHostContact,
  type HostContact,
  type Letterhead,
} from "./letterhead.js";
export {
  ACCOUNT_LANGUAGES,
  GUEST_LANGUAGES,
  LINK_LANGUAGES,
  type AccountLanguage,
  type GuestLanguage,
  type Letter,
  type LetterFact,
  type LetterFile,
  type LetterTable,
  type LinkLanguage,
  type WrittenMail,
} from "./types.js";
