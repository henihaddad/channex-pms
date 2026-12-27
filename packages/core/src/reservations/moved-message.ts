import { filler, guestLanguage, weekDay } from "../mail/fill.js";
import { GUEST_WORDS } from "../mail/guest-words.js";
import type { GuestLanguage } from "../mail/types.js";

/** "Your stay is somewhere else now": the host reads it before it goes, in the guest's language. */
interface Words {
  moved: (place: string, from: string, arrival: string, departure: string) => string;
  same: string;
  address: (address: string) => string;
  /** To the guest who is there already. */
  now: string;
  /** To the guest who has yet to come. */
  later: string;
}

const WORDS: Record<GuestLanguage, Words> = {
  en: {
    moved: (p, f, a, d) =>
      `Your stay from ${a} to ${d} is now at ${p} instead of ${f}. I am sorry for the change.`,
    same: "Your dates and your price stay the same.",
    address: (x) => `The address is ${x}.`,
    now: "Tell me when it suits you to change over and I will help you with everything.",
    later: "I will send you everything you need to get in before you arrive.",
  },
  fr: {
    moved: (p, f, a, d) =>
      `Votre séjour du ${a} au ${d} aura lieu à ${p} au lieu de ${f}. Veuillez nous excuser pour ce changement.`,
    same: "Vos dates et votre prix restent les mêmes.",
    address: (x) => `L’adresse est ${x}.`,
    now: "Dites-moi quand le changement vous convient et je vous aiderai pour tout.",
    later: "Je vous enverrai toutes les informations d’accès avant votre arrivée.",
  },
  es: {
    moved: (p, f, a, d) =>
      `Su estancia del ${a} al ${d} será en ${p} en lugar de ${f}. Lamento el cambio.`,
    same: "Las fechas y el precio siguen siendo los mismos.",
    address: (x) => `La dirección es ${x}.`,
    now: "Dígame cuándo le viene bien el cambio y le ayudaré con todo.",
    later: "Antes de su llegada le enviaré todo lo necesario para entrar.",
  },
  pt: {
    moved: (p, f, a, d) =>
      `A sua estadia de ${a} a ${d} será em ${p} em vez de ${f}. Lamento a alteração.`,
    same: "As datas e o preço mantêm-se.",
    address: (x) => `A morada é ${x}.`,
    now: "Diga-me quando lhe convém mudar e ajudo com tudo.",
    later: "Antes da sua chegada envio-lhe tudo o que precisa para entrar.",
  },
  de: {
    moved: (p, f, a, d) =>
      `Ihr Aufenthalt von ${a} bis ${d} ist jetzt in ${p} statt in ${f}. Die Änderung tut mir leid.`,
    same: "Ihre Reisedaten und der Preis bleiben gleich.",
    address: (x) => `Die Adresse ist ${x}.`,
    now: "Sagen Sie mir, wann Ihnen der Umzug passt, ich helfe Ihnen bei allem.",
    later: "Vor der Anreise schicke ich Ihnen alles, was Sie für den Zugang brauchen.",
  },
  it: {
    moved: (p, f, a, d) =>
      `Il suo soggiorno da ${a} a ${d} sarà presso ${p} invece di ${f}. Mi dispiace per il cambiamento.`,
    same: "Le date e il prezzo restano gli stessi.",
    address: (x) => `L’indirizzo è ${x}.`,
    now: "Mi dica quando le va bene spostarsi e l’aiuterò in tutto.",
    later: "Prima dell’arrivo le invierò tutto il necessario per entrare.",
  },
  nl: {
    moved: (p, f, a, d) =>
      `Uw verblijf van ${a} tot ${d} is nu in ${p} in plaats van ${f}. Mijn excuses voor de wijziging.`,
    same: "Uw data en uw prijs blijven hetzelfde.",
    address: (x) => `Het adres is ${x}.`,
    now: "Laat me weten wanneer het u uitkomt om te verhuizen, dan help ik u met alles.",
    later: "Voor uw aankomst stuur ik u alles wat u nodig hebt om binnen te komen.",
  },
  ar: {
    moved: (p, f, a, d) =>
      `إقامتك من ${a} إلى ${d} ستكون الآن في \u2068${p}\u2069 بدلًا من \u2068${f}\u2069. نعتذر عن هذا التغيير.`,
    same: "تبقى تواريخك وسعرك كما هي.",
    address: (x) => `العنوان: \u2068${x}\u2069.`,
    now: "أخبرني بالوقت المناسب للانتقال وسأساعدك في كل شيء.",
    later: "سأرسل إليك كل ما تحتاجه للدخول قبل وصولك.",
  },
};

export interface StayMoved {
  /** The guest's language as the channel gave it (`pt-BR`, `en`), or null. */
  language: string | null;
  firstName: string;
  place: string;
  from: string;
  /** Where the new place is; left out when it is the same house or nobody wrote it down. */
  address: string | null;
  arrivalDate: string;
  departureDate: string;
  /** The guest is in the house already. */
  staying: boolean;
}

export function stayMovedMessage(i: StayMoved): string {
  const language = guestLanguage(i.language);
  const w = WORDS[language];
  const name = i.firstName.trim();
  const { hello, helloAnyone } = GUEST_WORDS[language];
  const greeting = name ? filler(language)(hello, { name }) : helloAnyone;
  const moved = w.moved(
    i.place,
    i.from,
    weekDay(i.arrivalDate, language),
    weekDay(i.departureDate, language),
  );
  const where = i.address ? ` ${w.address(i.address)}` : "";
  return `${greeting}\n\n${moved} ${w.same}${where}\n\n${i.staying ? w.now : w.later}`;
}
