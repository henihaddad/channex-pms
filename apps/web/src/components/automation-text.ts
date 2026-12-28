/** `useTranslations("inbox")`, on the server or in the browser. */
export type SayInbox = (key: string, values?: Record<string, string | number>) => string;

const PLAIN: Record<string, string> = {
  "rule disabled": "off",
  "property kill switch (AUTO-6)": "stopped",
  "guest replied; handed over to a human (AUTO-3)": "replied",
  "no access credential yet": "noCode",
  "before the access window": "tooEarly",
  "template missing": "noText",
  "template or booking missing": "noText",
  "nothing to offer for this stay": "nothing",
  "no link to the guest page on this channel": "noPage",
  "the door code waits for the online check-in": "waits",
  "no online check-in for this stay": "noCheckIn",
  "nothing to pay by a link for this stay": "noPay",
};

/**
 * Why a rule sent nothing (spec 09 §9.5), in the host's language: the run log keeps a short
 * English reason, and one this version does not know yet is shown as it was written.
 */
export function runReason(reason: string | null, t: SayInbox): string | null {
  if (!reason) return null;
  const plain = PLAIN[reason];
  if (plain) return t(`auto.why.${plain}`);
  const missing = /^missing variables: (.+)$/.exec(reason)?.[1];
  if (missing) return t("auto.why.missing", { fields: missing });
  const limit = /^(daily|stay) limit (\d+) reached/.exec(reason);
  if (limit) return t(`auto.why.${limit[1] ?? ""}`, { n: Number(limit[2]) });
  return reason;
}
