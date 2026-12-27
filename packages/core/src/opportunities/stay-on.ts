/** "The place is free after your stay": a message the host reads before it goes, in the guest's language. */
interface Words {
  hello: (name: string) => string;
  /** `until` is the day the guest would leave if they took every free night. */
  free: (until: string) => string;
  one: string;
  more: (nights: number) => string;
  how: string;
}

const WORDS: Record<string, Words> = {
  en: {
    hello: (n) => (n ? `Hi ${n},` : "Hello,"),
    free: (until) => `The place is free right after your stay, until ${until}.`,
    one: "Would you like to stay one night longer?",
    more: (n) => `Would you like to stay up to ${String(n)} nights longer?`,
    how: "Tell me how long and I will send you the change to confirm.",
  },
  fr: {
    hello: (n) => (n ? `Bonjour ${n},` : "Bonjour,"),
    free: (until) => `Le logement est libre juste après votre séjour, jusqu’au ${until}.`,
    one: "Souhaitez-vous rester une nuit de plus ?",
    more: (n) => `Souhaitez-vous rester jusqu’à ${String(n)} nuits de plus ?`,
    how: "Dites-moi combien de temps et je vous envoie la modification à confirmer.",
  },
  es: {
    hello: (n) => (n ? `Hola, ${n}:` : "Hola:"),
    free: (until) => `El alojamiento está libre justo después de su estancia, hasta el ${until}.`,
    one: "¿Le gustaría quedarse una noche más?",
    more: (n) => `¿Le gustaría quedarse hasta ${String(n)} noches más?`,
    how: "Dígame cuánto tiempo y le envío el cambio para que lo confirme.",
  },
  pt: {
    hello: (n) => (n ? `Olá ${n},` : "Olá,"),
    free: (until) => `O alojamento está livre logo a seguir à sua estadia, até ${until}.`,
    one: "Gostaria de ficar mais uma noite?",
    more: (n) => `Gostaria de ficar até mais ${String(n)} noites?`,
    how: "Diga-me quanto tempo e envio-lhe a alteração para confirmar.",
  },
  de: {
    hello: (n) => (n ? `Hallo ${n},` : "Hallo,"),
    free: (until) => `die Unterkunft ist direkt nach Ihrem Aufenthalt frei, bis ${until}.`,
    one: "Möchten Sie eine Nacht länger bleiben?",
    more: (n) => `Möchten Sie bis zu ${String(n)} Nächte länger bleiben?`,
    how: "Sagen Sie mir, wie lange, dann schicke ich Ihnen die Änderung zur Bestätigung.",
  },
  it: {
    hello: (n) => (n ? `Buongiorno ${n},` : "Buongiorno,"),
    free: (until) => `l’alloggio è libero subito dopo il suo soggiorno, fino a ${until}.`,
    one: "Le piacerebbe restare una notte in più?",
    more: (n) => `Le piacerebbe restare fino a ${String(n)} notti in più?`,
    how: "Mi dica quanto e le invio la modifica da confermare.",
  },
  nl: {
    hello: (n) => (n ? `Hallo ${n},` : "Hallo,"),
    free: (until) => `De accommodatie is direct na uw verblijf vrij, tot ${until}.`,
    one: "Wilt u een nacht langer blijven?",
    more: (n) => `Wilt u tot ${String(n)} nachten langer blijven?`,
    how: "Laat me weten hoe lang, dan stuur ik u de wijziging ter bevestiging.",
  },
  ar: {
    hello: (n) => (n ? `مرحبًا ${n}،` : "مرحبًا،"),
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
  const language = (i.language ?? "en").toLowerCase().split(/[-_]/)[0]!;
  const words = WORDS[language] ?? WORDS.en!;
  const locale = WORDS[language] ? (language === "en" ? "en-GB" : language) : "en-GB";
  const until = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${i.until}T00:00:00Z`));
  const ask = i.nights === 1 ? words.one : words.more(i.nights);
  return `${words.hello(i.firstName.trim())}\n\n${words.free(until)} ${ask} ${words.how}`;
}
