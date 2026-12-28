/** Why a payout did not reach an owner, for the reasons this product gives itself. */
export const PAYOUT_REASON = {
  noDestination: "owner has no payout destination",
  tooLate: "not sent in time; start it again if it is still owed",
} as const;

const WORDS: Readonly<Record<string, { en: string; fr: string; ar: string }>> = {
  [PAYOUT_REASON.noDestination]: {
    en: "the owner’s bank details are missing",
    fr: "les coordonnées bancaires du propriétaire manquent",
    ar: "البيانات البنكية للمالك غير موجودة",
  },
  [PAYOUT_REASON.tooLate]: {
    en: "it was not sent in time, and nobody knows whether you have paid by hand since",
    fr: "il n’est pas parti à temps, et vous avez peut-être payé vous-même depuis",
    ar: "لم تُرسل في وقتها، وربما دفعتم بأنفسكم بعد ذلك",
  },
  "automatic payouts are not available; pay by bank transfer and record it": {
    en: "automatic payouts are not available here. Pay by bank transfer and record it on the statement",
    fr: "les versements automatiques ne sont pas disponibles ici. Payez par virement et notez-le sur le relevé",
    ar: "الدفع التلقائي غير متاح هنا. ادفعوا بحوالة بنكية وسجّلوها على الكشف",
  },
  account_closed: {
    en: "the owner’s account is closed",
    fr: "le compte du propriétaire est clos",
    ar: "حساب المالك مغلق",
  },
  reversed: {
    en: "the bank sent the money back",
    fr: "la banque a renvoyé l’argent",
    ar: "أعاد البنك المبلغ",
  },
};

/** The reason in the reader's language; what a payment provider wrote stays as it wrote it. */
export function payoutReason(raw: string, locale: string): string {
  const words = WORDS[raw];
  if (!words) return raw;
  const lang = locale.slice(0, 2);
  return lang === "fr" || lang === "ar" ? words[lang] : words.en;
}
