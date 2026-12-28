import type { AutopilotLanguage, AutopilotPhrases, StayOffer } from "@pms/core";
import { GUEST_LOCALES, guestDay, guestMoney, guestTime } from "./guest-format.js";
import { stayExtraPhrases } from "./stay-extra-phrases.js";

/**
 * What can be added to a stay, in words a guest can act on (spec 10 §10.5a): the hours with
 * their prices, or why not and which time applies. Used by the autopilot's answer and by
 * `{{stay.offers}}`. No word of advertising in it: it goes out on the channels too (AUTO-7).
 */
interface OfferWords {
  early: (day: string, options: string) => string;
  late: (day: string, options: string) => string;
  before: (options: string) => string;
  after: (options: string) => string;
  /** One choice, with its price or without one. */
  from: (time: string, price: string | null) => string;
  until: (time: string, price: string | null) => string;
  fromDay: (day: string, price: string) => string;
  untilDay: (day: string, price: string) => string;
  /** The link, where a choice is confirmed at once, and where the host still says yes. */
  choose: (page: string) => string;
  ask: (page: string) => string;
  tellUs: string;
  /** Other guests are in the way: the time they leave or arrive. */
  leave: (day: string, at: string, standard: string) => string;
  arrive: (day: string, at: string, standard: string) => string;
  notEarly: (day: string, standard: string) => string;
  notLate: (day: string, standard: string) => string;
  earlyLater: (opens: string, standard: string) => string;
  lateLater: (opens: string, standard: string) => string;
}

const EN: OfferWords = {
  early: (day, options) => `An early check-in is possible on ${day}: ${options}.`,
  late: (day, options) => `A late check-out is possible on ${day}: ${options}.`,
  before: (options) => `You can arrive on an earlier day: ${options}.`,
  after: (options) => `You can stay longer: ${options}.`,
  from: (time, price) => `from ${time} ${price ? `for ${price}` : "at no extra cost"}`,
  until: (time, price) => `until ${time} ${price ? `for ${price}` : "at no extra cost"}`,
  fromDay: (day, price) => `from ${day} for ${price}`,
  untilDay: (day, price) => `until ${day} for ${price}`,
  choose: (page) => `You can choose it here, and it is confirmed at once: ${page}`,
  ask: (page) => `You can ask for it here, and we will confirm: ${page}`,
  tellUs: "Tell us what suits you, and we will arrange it here.",
  leave: (day, at, standard) =>
    `Other guests leave at ${at} on ${day} and we clean after them, so an early check-in is not possible. You can come in from ${standard}.`,
  arrive: (day, at, standard) =>
    `Other guests arrive at ${at} on ${day} and we clean before them, so a late check-out is not possible. Please check out by ${standard}.`,
  notEarly: (day, standard) =>
    `An early check-in is not possible on ${day}. You can come in from ${standard}.`,
  notLate: (day, standard) =>
    `A late check-out is not possible on ${day}. Please check out by ${standard}.`,
  earlyLater: (opens, standard) =>
    `From ${opens} we can tell you whether an early check-in is possible. Until then, please plan to arrive from ${standard}.`,
  lateLater: (opens, standard) =>
    `From ${opens} we can tell you whether a late check-out is possible. Until then, please plan to leave by ${standard}.`,
};

const FR: OfferWords = {
  early: (day, options) => `Une arrivée anticipée est possible le ${day} : ${options}.`,
  late: (day, options) => `Un départ tardif est possible le ${day} : ${options}.`,
  before: (options) => `Vous pouvez arriver un autre jour, plus tôt : ${options}.`,
  after: (options) => `Vous pouvez rester plus longtemps : ${options}.`,
  from: (time, price) => `à partir de ${time} ${price ? `pour ${price}` : "sans supplément"}`,
  until: (time, price) => `jusqu'à ${time} ${price ? `pour ${price}` : "sans supplément"}`,
  fromDay: (day, price) => `dès le ${day} pour ${price}`,
  untilDay: (day, price) => `jusqu'au ${day} pour ${price}`,
  choose: (page) => `Vous pouvez choisir ici, la confirmation est immédiate : ${page}`,
  ask: (page) => `Vous pouvez faire la demande ici, et nous vous confirmerons : ${page}`,
  tellUs: "Dites-nous ce qui vous convient, et nous nous en occupons ici.",
  leave: (day, at, standard) =>
    `D'autres voyageurs partent à ${at} le ${day} et nous faisons le ménage après leur départ : une arrivée anticipée n'est donc pas possible. Vous pouvez entrer à partir de ${standard}.`,
  arrive: (day, at, standard) =>
    `D'autres voyageurs arrivent à ${at} le ${day} et nous faisons le ménage avant leur arrivée : un départ tardif n'est donc pas possible. Merci de partir avant ${standard}.`,
  notEarly: (day, standard) =>
    `Une arrivée anticipée n'est pas possible le ${day}. Vous pouvez entrer à partir de ${standard}.`,
  notLate: (day, standard) =>
    `Un départ tardif n'est pas possible le ${day}. Merci de partir avant ${standard}.`,
  earlyLater: (opens, standard) =>
    `À partir du ${opens}, nous pourrons vous dire si une arrivée anticipée est possible. D'ici là, prévoyez d'arriver à partir de ${standard}.`,
  lateLater: (opens, standard) =>
    `À partir du ${opens}, nous pourrons vous dire si un départ tardif est possible. D'ici là, prévoyez de partir avant ${standard}.`,
};

const ES: OfferWords = {
  early: (day, options) => `La entrada anticipada es posible el ${day}: ${options}.`,
  late: (day, options) => `La salida tardía es posible el ${day}: ${options}.`,
  before: (options) => `Puede llegar un día antes: ${options}.`,
  after: (options) => `Puede quedarse más tiempo: ${options}.`,
  from: (time, price) => `a partir de las ${time} ${price ? `por ${price}` : "sin coste"}`,
  until: (time, price) => `hasta las ${time} ${price ? `por ${price}` : "sin coste"}`,
  fromDay: (day, price) => `desde el ${day} por ${price}`,
  untilDay: (day, price) => `hasta el ${day} por ${price}`,
  choose: (page) => `Puede elegir aquí y queda confirmado al momento: ${page}`,
  ask: (page) => `Puede pedirlo aquí y se lo confirmaremos: ${page}`,
  tellUs: "Díganos qué le conviene y lo organizamos por aquí.",
  leave: (day, at, standard) =>
    `Otros huéspedes salen a las ${at} el ${day} y limpiamos después, así que la entrada anticipada no es posible. Puede entrar a partir de las ${standard}.`,
  arrive: (day, at, standard) =>
    `Otros huéspedes llegan a las ${at} el ${day} y limpiamos antes, así que la salida tardía no es posible. La salida es antes de las ${standard}.`,
  notEarly: (day, standard) =>
    `La entrada anticipada no es posible el ${day}. Puede entrar a partir de las ${standard}.`,
  notLate: (day, standard) =>
    `La salida tardía no es posible el ${day}. La salida es antes de las ${standard}.`,
  earlyLater: (opens, standard) =>
    `A partir del ${opens} podremos decirle si la entrada anticipada es posible. Hasta entonces, cuente con llegar a partir de las ${standard}.`,
  lateLater: (opens, standard) =>
    `A partir del ${opens} podremos decirle si la salida tardía es posible. Hasta entonces, cuente con salir antes de las ${standard}.`,
};

// the long date begins with the weekday, which takes no article: it stands in brackets
const PT: OfferWords = {
  early: (day, options) => `A entrada antecipada é possível (${day}): ${options}.`,
  late: (day, options) => `A saída tardia é possível (${day}): ${options}.`,
  before: (options) => `Pode chegar num dia anterior: ${options}.`,
  after: (options) => `Pode ficar mais tempo: ${options}.`,
  from: (time, price) => `a partir das ${time} ${price ? `por ${price}` : "sem custo"}`,
  until: (time, price) => `até às ${time} ${price ? `por ${price}` : "sem custo"}`,
  fromDay: (day, price) => `a partir de ${day}, por ${price}`,
  untilDay: (day, price) => `até ${day}, por ${price}`,
  choose: (page) => `Pode escolher aqui, com confirmação imediata: ${page}`,
  ask: (page) => `Pode pedir aqui, e nós confirmamos: ${page}`,
  tellUs: "Diga-nos o que lhe convém, e tratamos de tudo por aqui.",
  leave: (day, at, standard) =>
    `Outros hóspedes saem às ${at} nesse dia (${day}) e limpamos a seguir, por isso a entrada antecipada não é possível. Pode entrar a partir das ${standard}.`,
  arrive: (day, at, standard) =>
    `Outros hóspedes chegam às ${at} nesse dia (${day}) e limpamos antes, por isso a saída tardia não é possível. O check-out é até às ${standard}.`,
  notEarly: (day, standard) =>
    `A entrada antecipada não é possível nesse dia (${day}). Pode entrar a partir das ${standard}.`,
  notLate: (day, standard) =>
    `A saída tardia não é possível nesse dia (${day}). O check-out é até às ${standard}.`,
  earlyLater: (opens, standard) =>
    `A partir de ${opens} já podemos dizer se a entrada antecipada é possível. Até lá, conte com a chegada a partir das ${standard}.`,
  lateLater: (opens, standard) =>
    `A partir de ${opens} já podemos dizer se a saída tardia é possível. Até lá, conte com a saída até às ${standard}.`,
};

const AR: OfferWords = {
  early: (day, options) => `الدخول المبكر ممكن يوم ${day}: ${options}.`,
  late: (day, options) => `الخروج المتأخر ممكن يوم ${day}: ${options}.`,
  before: (options) => `يمكنكم الوصول في يوم أبكر: ${options}.`,
  after: (options) => `يمكنكم البقاء مدة أطول: ${options}.`,
  from: (time, price) => `ابتداءً من الساعة ${time} ${price ? `مقابل ${price}` : "دون مقابل"}`,
  until: (time, price) => `حتى الساعة ${time} ${price ? `مقابل ${price}` : "دون مقابل"}`,
  fromDay: (day, price) => `من يوم ${day} مقابل ${price}`,
  untilDay: (day, price) => `حتى يوم ${day} مقابل ${price}`,
  choose: (page) => `يمكنكم الاختيار هنا ويتم التأكيد فورًا: ${page}`,
  ask: (page) => `يمكنكم تقديم الطلب هنا وسنؤكده لكم: ${page}`,
  tellUs: "أخبرونا بما يناسبكم وسنرتب الأمر هنا.",
  leave: (day, at, standard) =>
    `يغادر ضيوف آخرون الساعة ${at} يوم ${day} وننظف المكان بعدهم، لذلك لا يمكن الدخول المبكر. يمكنكم الدخول ابتداءً من الساعة ${standard}.`,
  arrive: (day, at, standard) =>
    `يصل ضيوف آخرون الساعة ${at} يوم ${day} وننظف المكان قبلهم، لذلك لا يمكن الخروج المتأخر. نرجو المغادرة قبل الساعة ${standard}.`,
  notEarly: (day, standard) =>
    `الدخول المبكر غير ممكن يوم ${day}. يمكنكم الدخول ابتداءً من الساعة ${standard}.`,
  notLate: (day, standard) =>
    `الخروج المتأخر غير ممكن يوم ${day}. نرجو المغادرة قبل الساعة ${standard}.`,
  earlyLater: (opens, standard) =>
    `ابتداءً من يوم ${opens} يمكننا إخباركم إن كان الدخول المبكر ممكنًا. حتى ذلك الحين، الوصول ابتداءً من الساعة ${standard}.`,
  lateLater: (opens, standard) =>
    `ابتداءً من يوم ${opens} يمكننا إخباركم إن كان الخروج المتأخر ممكنًا. حتى ذلك الحين، المغادرة قبل الساعة ${standard}.`,
};

const WORDS: Record<AutopilotLanguage, OfferWords> = { en: EN, fr: FR, es: ES, pt: PT, ar: AR };

const either = (language: AutopilotLanguage, options: readonly string[]): string =>
  new Intl.ListFormat(GUEST_LOCALES[language], { type: "disjunction" }).format(options);

type OpenOffer = Extract<StayOffer, { state: "open" }>;

/** The possibilities of one offer, without where to take it. */
function openText(language: AutopilotLanguage, offer: OpenOffer, currency: string): string {
  const w = WORDS[language];
  const price = (minor: number): string | null =>
    minor > 0 ? guestMoney(language, minor, currency) : null;
  if (offer.kind === "extra_night") {
    const side = (which: "before" | "after") =>
      offer.options
        .filter((o) => o.side === which)
        .map((o) =>
          which === "before"
            ? w.fromDay(guestDay(language, o.arrivalDate), guestMoney(language, o.minor, currency))
            : w.untilDay(
                guestDay(language, o.departureDate),
                guestMoney(language, o.minor, currency),
              ),
        );
    const before = side("before");
    const after = side("after");
    return [
      ...(before.length > 0 ? [w.before(either(language, before))] : []),
      ...(after.length > 0 ? [w.after(either(language, after))] : []),
    ].join("\n");
  }
  const early = offer.kind === "early_check_in";
  const options = offer.options.map((o) =>
    (early ? w.from : w.until)(guestTime(language, o.time), price(o.minor)),
  );
  return (early ? w.early : w.late)(guestDay(language, offer.day), either(language, options));
}

/** Where the guest takes it: their own page, or an answer in the conversation. */
function howText(language: AutopilotLanguage, ask: boolean, page: string | null): string {
  const w = WORDS[language];
  return page === null ? w.tellUs : ask ? w.ask(page) : w.choose(page);
}

/** The answer to "can we come earlier?": `null` when a person has to give it. */
export function offerText(
  language: AutopilotLanguage,
  offer: Parameters<AutopilotPhrases["offer"]>[0],
  how: Parameters<AutopilotPhrases["offer"]>[1],
): string | null {
  const w = WORDS[language];
  if (offer.state === "open")
    return `${openText(language, offer, how.currency)}\n${howText(language, offer.ask, how.page)}`;
  if (offer.kind === "extra_night") return null;
  const early = offer.kind === "early_check_in";
  const day = guestDay(language, how.day);
  const standard = guestTime(language, how.standard);
  switch (offer.why.kind) {
    case "agreed": {
      const agreed = stayExtraPhrases(language);
      return (early ? agreed.early : agreed.late)(offer.why.at, how.day);
    }
    case "guests_leave":
      return w.leave(day, guestTime(language, offer.why.at), standard);
    case "guests_arrive":
      return w.arrive(day, guestTime(language, offer.why.at), standard);
    case "blocked":
      return (early ? w.notEarly : w.notLate)(day, standard);
    case "too_early":
      return (early ? w.earlyLater : w.lateLater)(guestDay(language, offer.why.opens), standard);
    default:
      return null;
  }
}

/** Everything open for a stay, for a message that offers it: `null` when nothing is. */
export function offersText(
  language: AutopilotLanguage,
  offers: readonly StayOffer[],
  how: { currency: string; page: string | null },
): string | null {
  const open = offers.filter((o): o is OpenOffer => o.state === "open");
  if (open.length === 0) return null;
  const ask = open.some((o) => o.ask);
  return [
    ...open.map((o) => openText(language, o, how.currency)),
    howText(language, ask, how.page),
  ].join("\n");
}
