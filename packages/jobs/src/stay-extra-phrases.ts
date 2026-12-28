import { AUTOPILOT_LANGUAGES, type AutopilotLanguage } from "@pms/core";
import { guestDay, guestTime } from "./guest-format.js";

/**
 * What a guest reads when an extra was agreed, declined or called off (spec 10 §10.5a), in
 * the languages a guide can be written in.
 */
export interface StayExtraPhrases {
  early: (time: string, day: string) => string;
  late: (time: string, day: string) => string;
  nights: (arrival: string, departure: string) => string;
  /** The channel changes the dates of its own bookings: the host sends the change there. */
  nightsOnChannel: (channel: string) => string;
  extra: (name: string) => string;
  onTheBill: (amount: string) => string;
  /** Airbnb wants payments for extras asked for on Airbnb. */
  askedOnChannel: (amount: string, channel: string) => string;
  declined: (what: string) => string;
  cancelled: (what: string) => string;
  what: { early_check_in: string; late_check_out: string; extra_night: string };
}

const EN: StayExtraPhrases = {
  early: (time, day) =>
    `Your early check-in is confirmed: you can arrive from ${guestTime("en", time)} on ${guestDay("en", day)}.`,
  late: (time, day) =>
    `Your late check-out is confirmed: you can stay until ${guestTime("en", time)} on ${guestDay("en", day)}.`,
  nights: (arrival, departure) =>
    `Your stay is longer now: ${guestDay("en", arrival)} to ${guestDay("en", departure)}.`,
  nightsOnChannel: (channel) =>
    `Yes, you can stay longer. We will send you the new dates on ${channel}; please accept them there.`,
  extra: (name) => `${name} is added to your stay.`,
  onTheBill: (amount) => `${amount} is added to your bill.`,
  askedOnChannel: (amount, channel) => `We will ask for the ${amount} on ${channel}.`,
  declined: (what) => `Thank you for asking. Unfortunately ${what} is not possible for this stay.`,
  cancelled: (what) =>
    `We are sorry: ${what} can no longer be done. You will not be charged for it.`,
  what: {
    early_check_in: "an early check-in",
    late_check_out: "a late check-out",
    extra_night: "a longer stay",
  },
};

const FR: StayExtraPhrases = {
  early: (time, day) =>
    `Votre arrivée anticipée est confirmée : vous pouvez arriver à partir de ${guestTime("fr", time)} le ${guestDay("fr", day)}.`,
  late: (time, day) =>
    `Votre départ tardif est confirmé : vous pouvez rester jusqu'à ${guestTime("fr", time)} le ${guestDay("fr", day)}.`,
  nights: (arrival, departure) =>
    `Votre séjour est prolongé : du ${guestDay("fr", arrival)} au ${guestDay("fr", departure)}.`,
  nightsOnChannel: (channel) =>
    `Oui, vous pouvez rester plus longtemps. Nous vous envoyons les nouvelles dates sur ${channel} ; merci de les accepter là-bas.`,
  extra: (name) => `${name} est ajouté à votre séjour.`,
  onTheBill: (amount) => `${amount} sont ajoutés à votre facture.`,
  askedOnChannel: (amount, channel) => `Nous vous demanderons ${amount} sur ${channel}.`,
  declined: (what) =>
    `Merci pour votre demande. Malheureusement, ${what} n'est pas possible pour ce séjour.`,
  cancelled: (what) =>
    `Nous sommes désolés : ${what} n'est plus possible. Rien ne vous sera facturé pour cela.`,
  what: {
    early_check_in: "une arrivée anticipée",
    late_check_out: "un départ tardif",
    extra_night: "un séjour plus long",
  },
};

const ES: StayExtraPhrases = {
  early: (time, day) =>
    `La entrada anticipada está confirmada: puede llegar a partir de las ${guestTime("es", time)} el ${guestDay("es", day)}.`,
  late: (time, day) =>
    `La salida tardía está confirmada: puede quedarse hasta las ${guestTime("es", time)} el ${guestDay("es", day)}.`,
  nights: (arrival, departure) =>
    `La estancia es más larga: del ${guestDay("es", arrival)} al ${guestDay("es", departure)}.`,
  nightsOnChannel: (channel) =>
    `Sí, puede quedarse más tiempo. Le enviaremos las nuevas fechas en ${channel}; acéptelas allí, por favor.`,
  extra: (name) => `Hemos añadido a la estancia: ${name}.`,
  onTheBill: (amount) => `Se añaden ${amount} a la cuenta.`,
  askedOnChannel: (amount, channel) => `Le pediremos ${amount} en ${channel}.`,
  declined: (what) =>
    `Gracias por preguntar. Lamentablemente, ${what} no es posible en esta estancia.`,
  cancelled: (what) => `Lo sentimos: ${what} ya no es posible. No se le cobrará nada por ello.`,
  what: {
    early_check_in: "una entrada anticipada",
    late_check_out: "una salida tardía",
    extra_night: "una estancia más larga",
  },
};

const PT: StayExtraPhrases = {
  early: (time, day) =>
    `A entrada antecipada está confirmada: pode chegar a partir das ${guestTime("pt", time)} de ${guestDay("pt", day)}.`,
  late: (time, day) =>
    `A saída tardia está confirmada: pode ficar até às ${guestTime("pt", time)} de ${guestDay("pt", day)}.`,
  nights: (arrival, departure) =>
    `A estadia é mais longa: de ${guestDay("pt", arrival)} a ${guestDay("pt", departure)}.`,
  nightsOnChannel: (channel) =>
    `Sim, pode ficar mais tempo. Vamos enviar-lhe as novas datas no ${channel}; aceite-as lá, por favor.`,
  extra: (name) => `Acrescentámos à estadia: ${name}.`,
  onTheBill: (amount) => `Acrescentámos ${amount} à conta.`,
  askedOnChannel: (amount, channel) => `Vamos pedir-lhe ${amount} no ${channel}.`,
  declined: (what) => `Obrigado por perguntar. Infelizmente, ${what} não é possível nesta estadia.`,
  cancelled: (what) => `Lamentamos: ${what} já não é possível. Não lhe será cobrado nada por isso.`,
  what: {
    early_check_in: "uma entrada antecipada",
    late_check_out: "uma saída tardia",
    extra_night: "uma estadia mais longa",
  },
};

const AR: StayExtraPhrases = {
  early: (time, day) =>
    `تم تأكيد الدخول المبكر: يمكنكم الوصول ابتداءً من الساعة ${guestTime("ar", time)} يوم ${guestDay("ar", day)}.`,
  late: (time, day) =>
    `تم تأكيد المغادرة المتأخرة: يمكنكم البقاء حتى الساعة ${guestTime("ar", time)} يوم ${guestDay("ar", day)}.`,
  nights: (arrival, departure) =>
    `أصبحت إقامتكم أطول: من ${guestDay("ar", arrival)} إلى ${guestDay("ar", departure)}.`,
  nightsOnChannel: (channel) =>
    `نعم، يمكنكم البقاء مدة أطول. سنرسل إليكم التواريخ الجديدة على ${channel}، ونرجو قبولها هناك.`,
  extra: (name) => `أضفنا إلى إقامتكم: ${name}.`,
  onTheBill: (amount) => `أُضيف ${amount} إلى فاتورتكم.`,
  askedOnChannel: (amount, channel) => `سنطلب ${amount} عبر ${channel}.`,
  declined: (what) => `شكرًا على سؤالكم. للأسف ${what} غير ممكن في هذه الإقامة.`,
  cancelled: (what) => `نعتذر: ${what} لم يعد ممكنًا. لن يُحتسب عليكم أي مبلغ مقابله.`,
  what: {
    early_check_in: "الدخول المبكر",
    late_check_out: "الخروج المتأخر",
    extra_night: "تمديد الإقامة",
  },
};

const ALL: Record<AutopilotLanguage, StayExtraPhrases> = { en: EN, fr: FR, es: ES, pt: PT, ar: AR };

/** The guest's language when it is one of ours, else English. */
export function guestLanguageOf(language: string | null | undefined): AutopilotLanguage {
  const l = (language ?? "").slice(0, 2).toLowerCase();
  return AUTOPILOT_LANGUAGES.find((x) => x === l) ?? "en";
}

export const stayExtraPhrases = (language: AutopilotLanguage): StayExtraPhrases => ALL[language];
