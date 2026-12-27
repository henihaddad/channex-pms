import { AUTOPILOT_LANGUAGES, type AutopilotLanguage } from "@pms/core";
import { guestDay } from "./guest-format.js";

/**
 * The letter nobody likes to write (spec 08 §8.11a): two guests have booked the same nights, and
 * one of them has to hear it. It says so, says that it is the host's mistake, and offers a way
 * out. It is only ever a draft: a person reads it, changes it and sends it.
 */
export interface RebookingFacts {
  /** The guest's language; anything we have no words for gets English. */
  language: string | null;
  guest: string;
  property: string;
  /** First night. */
  from: string;
  /** Departure. */
  to: string;
  /** The home that is kept free for them; null when there is none to offer. */
  other: {
    title: string;
    near: "same_house" | "same_town" | "elsewhere";
    city: string | null;
    sleeps: number;
  } | null;
}

type Other = NonNullable<RebookingFacts["other"]>;
interface Phrases {
  hello: (name: string) => string;
  sorry: (property: string, from: string, to: string) => string;
  offer: (other: Other) => string;
  ask: string;
  noOffer: string;
}

const PHRASES: Record<AutopilotLanguage, Phrases> = {
  en: {
    hello: (name) => (name ? `Hello ${name},` : "Hello,"),
    sorry: (property, from, to) =>
      `I am sorry to write with bad news. ${property} was booked twice from ${from} to ${to}, by you and by another guest. The mistake is ours, not yours.`,
    offer: (o) =>
      `I am keeping ${o.title} free for you on the same dates. It ${
        o.near === "same_house"
          ? "is in the same house"
          : o.near === "same_town" && o.city
            ? `is in ${o.city} too`
            : o.city
              ? `is in ${o.city}`
              : "is another of our homes"
      } and sleeps ${String(o.sleeps)}. You would pay the price you already have.`,
    ask: "Would that suit you? If not, please tell me, and I will help you find another solution or cancel at no cost to you.",
    noOffer:
      "Could you come on other dates? If not, please tell me, and I will help you cancel at no cost to you.",
  },
  fr: {
    hello: (name) => (name ? `Bonjour ${name},` : "Bonjour,"),
    sorry: (property, from, to) =>
      `J'ai une mauvaise nouvelle, et je vous prie de nous en excuser : ${property} a été réservé deux fois du ${from} au ${to}, par vous et par un autre voyageur. L'erreur vient de nous, pas de vous.`,
    offer: (o) =>
      `Je garde ${o.title} pour vous aux mêmes dates. ${
        o.near === "same_house"
          ? "C'est dans la même maison"
          : o.near === "same_town" && o.city
            ? `C'est aussi à ${o.city}`
            : o.city
              ? `C'est à ${o.city}`
              : "C'est un autre de nos logements"
      }, pour ${String(o.sleeps)} personnes au plus. Vous gardez le prix de votre réservation.`,
    ask: "Est-ce que cela vous convient ? Sinon, dites-le-moi : je vous aiderai à trouver une autre solution ou à annuler sans frais pour vous.",
    noOffer:
      "Pourriez-vous venir à d'autres dates ? Sinon, dites-le-moi et je vous aiderai à annuler sans frais pour vous.",
  },
  es: {
    hello: (name) => (name ? `Hola ${name}:` : "Hola:"),
    sorry: (property, from, to) =>
      `Siento escribirle con una mala noticia: ${property} se ha reservado dos veces del ${from} al ${to}, por usted y por otro huésped. El error es nuestro, no suyo.`,
    offer: (o) =>
      `Le reservo ${o.title} para las mismas fechas. ${
        o.near === "same_house"
          ? "Está en la misma casa"
          : o.near === "same_town" && o.city
            ? `También está en ${o.city}`
            : o.city
              ? `Está en ${o.city}`
              : "Es otro de nuestros alojamientos"
      } y tiene sitio para ${String(o.sleeps)} personas. Pagaría el mismo precio que ya tiene.`,
    ask: "¿Le parece bien? Si no, dígamelo y le ayudaré a encontrar otra solución o a cancelar sin ningún coste para usted.",
    noOffer:
      "¿Podría venir en otras fechas? Si no, dígamelo y le ayudaré a cancelar sin ningún coste para usted.",
  },
  pt: {
    hello: (name) => (name ? `Olá ${name},` : "Olá,"),
    sorry: (property, from, to) =>
      `Lamento escrever com uma má notícia: ${property} foi reservado duas vezes de ${from} a ${to}, por si e por outro hóspede. O erro é nosso, não seu.`,
    offer: (o) =>
      `Estou a guardar ${o.title} para si nas mesmas datas. ${
        o.near === "same_house"
          ? "Fica na mesma casa"
          : o.near === "same_town" && o.city
            ? `Também fica em ${o.city}`
            : o.city
              ? `Fica em ${o.city}`
              : "É outro dos nossos alojamentos"
      } e tem lugar para ${String(o.sleeps)} pessoas. Pagaria o preço que já tem.`,
    ask: "Parece-lhe bem? Se não, diga-me e ajudo a encontrar outra solução ou a cancelar sem qualquer custo para si.",
    noOffer:
      "Poderia vir noutras datas? Se não, diga-me e ajudo a cancelar sem qualquer custo para si.",
  },
  ar: {
    hello: (name) => (name ? `مرحبًا ${name}،` : "مرحبًا،"),
    sorry: (property, from, to) =>
      `يؤسفني أن أكتب إليكم بخبر غير سار: حُجز ${property} مرتين من ${from} إلى ${to}، من طرفكم ومن طرف ضيف آخر. الخطأ منا وليس منكم.`,
    offer: (o) =>
      `أحتفظ لكم بـ${o.title} في التواريخ نفسها. ${
        o.near === "same_house"
          ? "يقع في المنزل نفسه"
          : o.near === "same_town" && o.city
            ? `يقع أيضًا في ${o.city}`
            : o.city
              ? `يقع في ${o.city}`
              : "إنه مسكن آخر من مساكننا"
      } ويتسع لـ${String(o.sleeps)}. تدفعون السعر الذي حجزتم به.`,
    ask: "هل يناسبكم ذلك؟ إن لم يناسبكم فأخبروني، وسأساعدكم في إيجاد حل آخر أو في الإلغاء دون أي تكلفة عليكم.",
    noOffer:
      "هل يمكنكم القدوم في تواريخ أخرى؟ إن لم يكن ذلك ممكنًا فأخبروني، وسأساعدكم في الإلغاء دون أي تكلفة عليكم.",
  },
};

export function rebookingText(f: RebookingFacts): string {
  const wanted = (f.language ?? "").slice(0, 2).toLowerCase();
  const language = AUTOPILOT_LANGUAGES.find((l) => l === wanted) ?? "en";
  const p = PHRASES[language];
  return [
    p.hello(f.guest.trim()),
    p.sorry(f.property, guestDay(language, f.from), guestDay(language, f.to)),
    ...(f.other ? [`${p.offer(f.other)} ${p.ask}`] : [p.noOffer]),
  ].join("\n\n");
}
