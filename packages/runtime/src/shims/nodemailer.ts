/** `nodemailer` stand-in for Workers bundles: there are no sockets to a mail server there; mail leaves over HTTPS. */
export function createTransport(): never {
  throw new Error("SMTP is not available on this runtime; set MAIL_TRANSPORT=resend");
}
export default { createTransport };
