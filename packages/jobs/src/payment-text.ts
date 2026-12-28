import type { AutopilotLanguage } from "@pms/core";
import { autopilotPhrases } from "./autopilot-phrases.js";
import { guestDay, guestMoney } from "./guest-format.js";

/**
 * What a guest is written about money (spec 10 §10.4c), in the languages a guide can be written
 * in: the link that asks, the one reminder, and the receipt.
 */
export interface PaymentMessage {
  /** `instalment`: a payment rule asks, on the day it said it would. */
  what: "ask" | "instalment" | "remind";
  firstName: string;
  property: string;
  arrival: string;
  departure: string;
  cancelled: boolean;
  amountMinor: number;
  currency: string;
  /** What it is for, in the host's words; without it, the bill of the stay. */
  label: string | null;
  link: string;
  /** A line that whoever sends it has added. */
  note?: string | null;
}

interface Words {
  /** "your stay at Lagos Cliff Villa", or the booking that was cancelled. */
  stay: (property: string, cancelled: boolean) => string;
  ask: (amount: string, stay: string, from: string, to: string) => string;
  askFor: (label: string, amount: string, stay: string) => string;
  instalment: (amount: string, stay: string, from: string, to: string) => string;
  remind: (amount: string, stay: string) => string;
  here: string;
  otherwise: string;
  thanks: string;
  received: (amount: string, stay: string) => string;
  left: (amount: string) => string;
  allPaid: string;
}

const WORDS: Record<AutopilotLanguage, Words> = {
  en: {
    stay: (p, cancelled) => `your ${cancelled ? "cancelled booking" : "stay"} at ${p}`,
    ask: (amount, stay, from, to) => `${amount} is still open for ${stay}, ${from} to ${to}.`,
    askFor: (label, amount, stay) => `For ${stay}: ${label}, ${amount}.`,
    instalment: (amount, stay, from, to) =>
      `The next payment for ${stay}, ${from} to ${to}, is due: ${amount}.`,
    remind: (amount, stay) => `A short reminder: ${amount} is still open for ${stay}.`,
    here: "You can pay online here:",
    otherwise: "If you have already paid another way, please tell us.",
    thanks: "Thank you!",
    received: (amount, stay) => `Thank you, we have received ${amount} for ${stay}.`,
    left: (amount) => `${amount} is still open.`,
    allPaid: "Everything is paid.",
  },
  fr: {
    stay: (p, cancelled) => `votre ${cancelled ? "réservation annulée" : "séjour"} à ${p}`,
    ask: (amount, stay, from, to) =>
      `Il reste ${amount} à régler pour ${stay}, du ${from} au ${to}.`,
    askFor: (label, amount, stay) => `Pour ${stay} : ${label}, ${amount}.`,
    instalment: (amount, stay, from, to) =>
      `Le prochain paiement pour ${stay}, du ${from} au ${to}, est à régler : ${amount}.`,
    remind: (amount, stay) => `Un petit rappel : il reste ${amount} à régler pour ${stay}.`,
    here: "Vous pouvez payer en ligne ici :",
    otherwise: "Si vous avez déjà payé autrement, dites-le-nous.",
    thanks: "Merci !",
    received: (amount, stay) => `Merci, nous avons bien reçu ${amount} pour ${stay}.`,
    left: (amount) => `Il reste ${amount} à régler.`,
    allPaid: "Tout est réglé.",
  },
  es: {
    stay: (p, cancelled) => `su ${cancelled ? "reserva cancelada" : "estancia"} en ${p}`,
    ask: (amount, stay, from, to) => `Quedan ${amount} por pagar de ${stay}, del ${from} al ${to}.`,
    askFor: (label, amount, stay) => `Para ${stay}: ${label}, ${amount}.`,
    instalment: (amount, stay, from, to) =>
      `Corresponde ahora el siguiente pago de ${stay}, del ${from} al ${to}: ${amount}.`,
    remind: (amount, stay) => `Un breve recordatorio: quedan ${amount} por pagar de ${stay}.`,
    here: "Puede pagar en línea aquí:",
    otherwise: "Si ya ha pagado de otra forma, díganoslo.",
    thanks: "¡Gracias!",
    received: (amount, stay) => `Gracias, hemos recibido ${amount} por ${stay}.`,
    left: (amount) => `Quedan ${amount} por pagar.`,
    allPaid: "Está todo pagado.",
  },
  pt: {
    stay: (p, cancelled) => `sua ${cancelled ? "reserva cancelada" : "estadia"} em ${p}`,
    ask: (amount, stay, from, to) => `Faltam pagar ${amount} da ${stay}, de ${from} a ${to}.`,
    askFor: (label, amount, stay) => `Para a ${stay}: ${label}, ${amount}.`,
    instalment: (amount, stay, from, to) =>
      `Chegou a data do próximo pagamento da ${stay}, de ${from} a ${to}: ${amount}.`,
    remind: (amount, stay) => `Um breve lembrete: faltam pagar ${amount} da ${stay}.`,
    here: "Pode pagar online aqui:",
    otherwise: "Se já pagou de outra forma, avise-nos.",
    thanks: "Agradecemos!",
    received: (amount, stay) => `Recebemos ${amount} pela ${stay}. Agradecemos!`,
    left: (amount) => `Faltam pagar ${amount}.`,
    allPaid: "Está tudo pago.",
  },
  ar: {
    stay: (p, cancelled) => `${cancelled ? "حجزك الملغى" : "إقامتك"} في ${p}`,
    ask: (amount, stay, from, to) =>
      `ما زال مبلغ ${amount} مستحقًا عن ${stay}، من ${from} إلى ${to}.`,
    askFor: (label, amount, stay) => `بخصوص ${stay}: ${label}، ${amount}.`,
    instalment: (amount, stay, from, to) =>
      `حان موعد الدفعة التالية عن ${stay}، من ${from} إلى ${to}: ${amount}.`,
    remind: (amount, stay) => `تذكير قصير: ما زال مبلغ ${amount} مستحقًا عن ${stay}.`,
    here: "يمكنك الدفع عبر الإنترنت من هنا:",
    otherwise: "إذا دفعت بطريقة أخرى فأخبرنا بذلك من فضلك.",
    thanks: "شكرًا لك!",
    received: (amount, stay) => `شكرًا لك، وصلنا مبلغ ${amount} عن ${stay}.`,
    left: (amount) => `ما زال ${amount} مستحقًا.`,
    allPaid: "تم دفع كل شيء.",
  },
};

/** The message that carries a payment link. */
export function paymentMessage(language: AutopilotLanguage, m: PaymentMessage): string {
  const w = WORDS[language];
  const amount = guestMoney(language, m.amountMinor, m.currency);
  const stay = w.stay(m.property, m.cancelled);
  const [from, to] = [guestDay(language, m.arrival), guestDay(language, m.departure)];
  const sentence =
    m.what === "remind"
      ? w.remind(amount, stay)
      : m.label
        ? w.askFor(m.label, amount, stay)
        : w[m.what](amount, stay, from, to);
  return [
    autopilotPhrases(language).greeting(m.firstName),
    ...(m.note ? [m.note] : []),
    `${sentence} ${w.here}\n${m.link}`,
    ...(m.what === "remind" ? [w.otherwise] : []),
    w.thanks,
  ].join("\n\n");
}

/** What a guest reads once a payment has arrived. */
export function receiptMessage(
  language: AutopilotLanguage,
  m: Pick<PaymentMessage, "firstName" | "property" | "cancelled" | "currency"> & {
    paidMinor: number;
    leftMinor: number;
  },
): string {
  const w = WORDS[language];
  const cur = (minor: number) => guestMoney(language, minor, m.currency);
  return [
    autopilotPhrases(language).greeting(m.firstName),
    `${w.received(cur(m.paidMinor), w.stay(m.property, m.cancelled))} ${
      m.leftMinor > 0 ? w.left(cur(m.leftMinor)) : w.allPaid
    }`,
  ].join("\n\n");
}
