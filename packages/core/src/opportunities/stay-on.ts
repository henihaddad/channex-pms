import { filler, guestLanguage, weekDay } from "../mail/fill.js";
import { GUEST_WORDS } from "../mail/guest-words.js";
import type { GuestLanguage } from "../mail/types.js";

/** "The place is free after your stay": the host reads it before it goes, in the guest's language. */
interface Words {
  /** `until` is the day the guest would leave if they took every free night. */
  free: (until: string) => string;
  one: string;
  more: (nights: number) => string;
  how: string;
}

const WORDS: Record<GuestLanguage, Words> = {
  en: {
    free: (until) => `The place is free right after your stay, until ${until}.`,
    one: "Would you like to stay one night longer?",
    more: (n) => `Would you like to stay up to ${String(n)} nights longer?`,
    how: "Tell me how long and I will send you the change to confirm.",
  },
  fr: {
    free: (until) => `Le logement est libre juste après votre séjour, jusqu’au ${until}.`,
    one: "Souhaitez-vous rester une nuit de plus\u00a0?",
    more: (n) => `Souhaitez-vous rester jusqu’à ${String(n)} nuits de plus\u00a0?`,
    how: "Dites-moi combien de temps et je vous envoie la modification à confirmer.",
  },
  es: {
    free: (until) => `El alojamiento está libre justo después de su estancia, hasta el ${until}.`,
    one: "¿Le gustaría quedarse una noche más?",
    more: (n) => `¿Le gustaría quedarse hasta ${String(n)} noches más?`,
    how: "Dígame cuánto tiempo y le envío el cambio para que lo confirme.",
  },
  pt: {
    free: (until) => `O alojamento está livre logo a seguir à sua estadia, até ${until}.`,
    one: "Gostaria de ficar mais uma noite?",
    more: (n) => `Gostaria de ficar até mais ${String(n)} noites?`,
    how: "Diga-me quanto tempo e envio-lhe a alteração para confirmar.",
  },
  de: {
    free: (until) => `direkt nach Ihrem Aufenthalt ist die Unterkunft frei, bis ${until}.`,
    one: "Möchten Sie eine Nacht länger bleiben?",
    more: (n) => `Möchten Sie bis zu ${String(n)} Nächte länger bleiben?`,
    how: "Sagen Sie mir, wie lange, dann schicke ich Ihnen die Änderung zur Bestätigung.",
  },
  it: {
    free: (until) => `l’alloggio è libero subito dopo il suo soggiorno, fino a ${until}.`,
    one: "Le piacerebbe restare una notte in più?",
    more: (n) => `Le piacerebbe restare fino a ${String(n)} notti in più?`,
    how: "Mi dica quanto e le invio la modifica da confermare.",
  },
  nl: {
    free: (until) => `De accommodatie is direct na uw verblijf vrij, tot ${until}.`,
    one: "Wilt u een nacht langer blijven?",
    more: (n) => `Wilt u tot ${String(n)} nachten langer blijven?`,
    how: "Laat me weten hoe lang, dan stuur ik u de wijziging ter bevestiging.",
  },
  ar: {
    free: (until) => `المكان متاح مباشرة بعد إقامتك، حتى ${until}.`,
    one: "هل ترغب في البقاء ليلة إضافية؟",
    more: (n) =>
      n === 2
        ? "هل ترغب في البقاء ليلتين إضافيتين؟"
        : `هل ترغب في البقاء حتى ${String(n)} ليالٍ إضافية؟`,
    how: "أخبرني بالمدة وسأرسل إليك التعديل لتأكيده.",
  },
};

export interface StayOn {
  /** The guest's language as the channel gave it (`pt-BR`, `en`), or null. */
  language: string | null;
  firstName: string;
  /** Free nights after the stay. */
  nights: number;
  /** The day the guest would leave then, `YYYY-MM-DD`. */
  until: string;
}

export function stayOnMessage(i: StayOn): string {
  const language = guestLanguage(i.language);
  const words = WORDS[language];
  const name = i.firstName.trim();
  const { hello, helloAnyone } = GUEST_WORDS[language];
  const greeting = name ? filler(language)(hello, { name }) : helloAnyone;
  const ask = i.nights === 1 ? words.one : words.more(i.nights);
  return `${greeting}\n\n${words.free(weekDay(i.until, language))} ${ask} ${words.how}`;
}
