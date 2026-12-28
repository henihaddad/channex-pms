import {
  guestDay,
  guestLanguage,
  guestMoney,
  helloTo,
  type GuestLanguage,
} from "../messaging/guest-words.js";
import type { PlanLine } from "./stay-money.js";

/**
 * The letters a direct guest gets (spec 10 §10.2 step 6, §10.5, §10.6), in their own language: the
 * booking confirmed, a booking they did not finish, and a message of the host. Plain text, because
 * that is what every mail program shows as it was meant.
 */
export interface GuestMail {
  subject: string;
  text: string;
}

interface Words {
  booked: (place: string) => string;
  bookedLine: (place: string, reference: string) => string;
  arrival: (day: string, time: string) => string;
  departure: (day: string, time: string) => string;
  address: (address: string) => string;
  price: (amount: string) => string;
  paid: (amount: string) => string;
  /** Taken from the kept card when its day comes. */
  fromCard: (amount: string, day: string, card: string) => string;
  /** The guest pays it on their own page. */
  onPage: (amount: string, day: string) => string;
  /** No card is taken here: the host says how. */
  dueOn: (amount: string, day: string) => string;
  onArrival: (amount: string) => string;
  howToPay: string;
  deposit: (amount: string, day: string) => string;
  page: string;
  stay: (place: string) => string;
  reply: string;
  free: (place: string) => string;
  freeLine: (place: string, arrival: string, departure: string) => string;
  finishHere: string;
  onlyOnce: string;
}

const WORDS: Record<GuestLanguage, Words> = {
  en: {
    booked: (p) => `Your stay at ${p} is booked`,
    bookedLine: (p, r) => `Your stay at ${p} is booked. Your reference is ${r}.`,
    arrival: (d, t) => `Arrival: ${d}, from ${t}`,
    departure: (d, t) => `Departure: ${d}, by ${t}`,
    address: (a) => `Address: ${a}`,
    price: (x) => `Price: ${x}`,
    paid: (x) => `Paid: ${x}`,
    fromCard: (x, d, c) =>
      `On ${d} we take ${x} from your card ${c}. You do not have to do anything.`,
    onPage: (x, d) => `${x} is due on ${d}. You can pay it on your page, sooner if you like.`,
    dueOn: (x, d) => `${x} is due on ${d}.`,
    onArrival: (x) => `${x} is paid when you arrive.`,
    howToPay: "How to pay:",
    deposit: (x, d) =>
      `Before you arrive you leave a deposit of ${x} against damage. You can do that on your page from ${d}, and you get it back after you leave.`,
    page: "Everything about your stay is on your page: what is paid, the door code when it is time, how to write to us or cancel:",
    stay: (p) => `Your stay at ${p}`,
    reply: "To answer, open your page:",
    free: (p) => `Still free: ${p}`,
    freeLine: (p, a, d) =>
      `You started to book ${p} from ${a} to ${d}, and those nights are still free.`,
    finishHere: "You can finish here:",
    onlyOnce: "This is the only message we send about it.",
  },
  fr: {
    booked: (p) => `Votre séjour à ${p} est réservé`,
    bookedLine: (p, r) => `Votre séjour à ${p} est réservé. Votre référence est ${r}.`,
    arrival: (d, t) => `Arrivée\u00a0: ${d}, à partir de ${t}`,
    departure: (d, t) => `Départ\u00a0: ${d}, avant ${t}`,
    address: (a) => `Adresse\u00a0: ${a}`,
    price: (x) => `Prix\u00a0: ${x}`,
    paid: (x) => `Payé\u00a0: ${x}`,
    fromCard: (x, d, c) =>
      `Le ${d}, nous prélevons ${x} sur votre carte ${c}. Vous n’avez rien à faire.`,
    onPage: (x, d) =>
      `${x} sont à régler le ${d}. Vous pouvez payer sur votre page, plus tôt si vous voulez.`,
    dueOn: (x, d) => `${x} sont à régler le ${d}.`,
    onArrival: (x) => `${x} se règlent à votre arrivée.`,
    howToPay: "Comment payer\u00a0:",
    deposit: (x, d) =>
      `Avant votre arrivée, vous déposez une caution de ${x}. Vous pouvez le faire sur votre page à partir du ${d}, et elle vous est rendue après votre départ.`,
    page: "Tout sur votre séjour se trouve sur votre page\u00a0: ce qui est payé, le code de la porte le moment venu, comment nous écrire ou annuler\u00a0:",
    stay: (p) => `Votre séjour à ${p}`,
    reply: "Pour répondre, ouvrez votre page\u00a0:",
    free: (p) => `Toujours libre\u00a0: ${p}`,
    freeLine: (p, a, d) =>
      `Vous avez commencé à réserver ${p} du ${a} au ${d}, et ces nuits sont toujours libres.`,
    finishHere: "Vous pouvez terminer ici\u00a0:",
    onlyOnce: "C’est le seul message que nous envoyons à ce sujet.",
  },
  es: {
    booked: (p) => `Su estancia en ${p} está reservada`,
    bookedLine: (p, r) => `Su estancia en ${p} está reservada. Su referencia es ${r}.`,
    arrival: (d, t) => `Llegada: ${d}, desde las ${t}`,
    departure: (d, t) => `Salida: ${d}, antes de las ${t}`,
    address: (a) => `Dirección: ${a}`,
    price: (x) => `Precio: ${x}`,
    paid: (x) => `Pagado: ${x}`,
    fromCard: (x, d, c) => `El ${d} cobramos ${x} de su tarjeta ${c}. No tiene que hacer nada.`,
    onPage: (x, d) =>
      `El ${d} hay que pagar ${x}. Puede hacerlo en su página, también antes si lo prefiere.`,
    dueOn: (x, d) => `El ${d} hay que pagar ${x}.`,
    onArrival: (x) => `Al llegar se pagan ${x}.`,
    howToPay: "Cómo pagar:",
    deposit: (x, d) =>
      `Antes de su llegada deja una fianza de ${x}. Puede hacerlo en su página desde el ${d}, y se le devuelve después de su salida.`,
    page: "Todo sobre su estancia está en su página: lo que está pagado, el código de la puerta cuando llegue el momento, cómo escribirnos o cancelar:",
    stay: (p) => `Su estancia en ${p}`,
    reply: "Para responder, abra su página:",
    free: (p) => `Todavía libre: ${p}`,
    freeLine: (p, a, d) => `Empezó a reservar ${p} del ${a} al ${d}, y esas noches siguen libres.`,
    finishHere: "Puede terminar aquí:",
    onlyOnce: "Es el único mensaje que enviamos sobre esto.",
  },
  pt: {
    booked: (p) => `A sua estadia em ${p} está reservada`,
    bookedLine: (p, r) => `A sua estadia em ${p} está reservada. A sua referência é ${r}.`,
    arrival: (d, t) => `Chegada: ${d}, a partir das ${t}`,
    departure: (d, t) => `Saída: ${d}, até às ${t}`,
    address: (a) => `Morada: ${a}`,
    price: (x) => `Preço: ${x}`,
    paid: (x) => `Pago: ${x}`,
    fromCard: (x, d, c) => `A ${d} cobramos ${x} do seu cartão ${c}. Não precisa de fazer nada.`,
    onPage: (x, d) => `A ${d} há ${x} a pagar. Pode fazê-lo na sua página, mais cedo se preferir.`,
    dueOn: (x, d) => `A ${d} há ${x} a pagar.`,
    onArrival: (x) => `À chegada pagam-se ${x}.`,
    howToPay: "Como pagar:",
    deposit: (x, d) =>
      `Antes da sua chegada deixa uma caução de ${x}. Pode fazê-lo na sua página a partir de ${d}, e é devolvida depois da sua saída.`,
    page: "Tudo sobre a sua estadia está na sua página: o que está pago, o código da porta quando for altura, como nos escrever ou cancelar:",
    stay: (p) => `A sua estadia em ${p}`,
    reply: "Para responder, abra a sua página:",
    free: (p) => `Ainda livre: ${p}`,
    freeLine: (p, a, d) =>
      `Começou a reservar ${p} de ${a} a ${d}, e essas noites ainda estão livres.`,
    finishHere: "Pode terminar aqui:",
    onlyOnce: "É a única mensagem que enviamos sobre isto.",
  },
  de: {
    booked: (p) => `Ihr Aufenthalt in ${p} ist gebucht`,
    bookedLine: (p, r) => `Ihr Aufenthalt in ${p} ist gebucht. Ihre Buchungsnummer ist ${r}.`,
    arrival: (d, t) => `Anreise: ${d}, ab ${t}`,
    departure: (d, t) => `Abreise: ${d}, bis ${t}`,
    address: (a) => `Adresse: ${a}`,
    price: (x) => `Preis: ${x}`,
    paid: (x) => `Bezahlt: ${x}`,
    fromCard: (x, d, c) =>
      `Am ${d} buchen wir ${x} von Ihrer Karte ${c} ab. Sie müssen nichts tun.`,
    onPage: (x, d) =>
      `Am ${d} sind ${x} fällig. Sie können auf Ihrer Seite bezahlen, gern auch früher.`,
    dueOn: (x, d) => `Am ${d} sind ${x} fällig.`,
    onArrival: (x) => `${x} bezahlen Sie bei der Anreise.`,
    howToPay: "So bezahlen Sie:",
    deposit: (x, d) =>
      `Vor der Anreise hinterlegen Sie eine Kaution von ${x}. Das geht ab ${d} auf Ihrer Seite, und nach der Abreise bekommen Sie sie zurück.`,
    page: "Alles zu Ihrem Aufenthalt steht auf Ihrer Seite: was bezahlt ist, der Türcode, sobald es so weit ist, und wie Sie uns schreiben oder stornieren:",
    stay: (p) => `Ihr Aufenthalt in ${p}`,
    reply: "Zum Antworten öffnen Sie Ihre Seite:",
    free: (p) => `Noch frei: ${p}`,
    freeLine: (p, a, d) =>
      `Sie wollten ${p} von ${a} bis ${d} buchen, und diese Nächte sind noch frei.`,
    finishHere: "Hier können Sie die Buchung abschließen:",
    onlyOnce: "Das ist die einzige Nachricht, die wir dazu schicken.",
  },
  it: {
    booked: (p) => `Il suo soggiorno presso ${p} è prenotato`,
    bookedLine: (p, r) => `Il suo soggiorno presso ${p} è prenotato. Il suo riferimento è ${r}.`,
    arrival: (d, t) => `Arrivo: ${d}, dalle ${t}`,
    departure: (d, t) => `Partenza: ${d}, entro le ${t}`,
    address: (a) => `Indirizzo: ${a}`,
    price: (x) => `Prezzo: ${x}`,
    paid: (x) => `Pagato: ${x}`,
    fromCard: (x, d, c) => `${d} addebitiamo ${x} sulla sua carta ${c}. Non deve fare nulla.`,
    onPage: (x, d) => `${d} sono da pagare ${x}. Può farlo sulla sua pagina, anche prima.`,
    dueOn: (x, d) => `${d} sono da pagare ${x}.`,
    onArrival: (x) => `All’arrivo si pagano ${x}.`,
    howToPay: "Come pagare:",
    deposit: (x, d) =>
      `Prima dell’arrivo lascia una cauzione di ${x}. Può farlo sulla sua pagina da ${d}, e le viene restituita dopo la partenza.`,
    page: "Tutto sul suo soggiorno è sulla sua pagina: quanto è pagato, il codice della porta al momento giusto, come scriverci o annullare:",
    stay: (p) => `Il suo soggiorno presso ${p}`,
    reply: "Per rispondere, apra la sua pagina:",
    free: (p) => `Ancora libero: ${p}`,
    freeLine: (p, a, d) =>
      `Ha iniziato a prenotare ${p} da ${a} a ${d}, e quelle notti sono ancora libere.`,
    finishHere: "Può finire qui:",
    onlyOnce: "È l’unico messaggio che mandiamo a questo proposito.",
  },
  nl: {
    booked: (p) => `Uw verblijf in ${p} is geboekt`,
    bookedLine: (p, r) => `Uw verblijf in ${p} is geboekt. Uw boekingsnummer is ${r}.`,
    arrival: (d, t) => `Aankomst: ${d}, vanaf ${t}`,
    departure: (d, t) => `Vertrek: ${d}, uiterlijk ${t}`,
    address: (a) => `Adres: ${a}`,
    price: (x) => `Prijs: ${x}`,
    paid: (x) => `Betaald: ${x}`,
    fromCard: (x, d, c) =>
      `Op ${d} schrijven wij ${x} af van uw kaart ${c}. U hoeft niets te doen.`,
    onPage: (x, d) =>
      `Op ${d} moet ${x} betaald zijn. Dat kan op uw pagina, ook eerder als u wilt.`,
    dueOn: (x, d) => `Op ${d} moet ${x} betaald zijn.`,
    onArrival: (x) => `${x} betaalt u bij aankomst.`,
    howToPay: "Zo betaalt u:",
    deposit: (x, d) =>
      `Voor uw aankomst laat u een borg van ${x} achter. Dat kan vanaf ${d} op uw pagina, en na uw vertrek krijgt u die terug.`,
    page: "Alles over uw verblijf staat op uw pagina: wat betaald is, de deurcode als het zover is, en hoe u ons schrijft of annuleert:",
    stay: (p) => `Uw verblijf in ${p}`,
    reply: "Open uw pagina om te antwoorden:",
    free: (p) => `Nog vrij: ${p}`,
    freeLine: (p, a, d) =>
      `U was begonnen met het boeken van ${p} van ${a} tot ${d}, en die nachten zijn nog vrij.`,
    finishHere: "U kunt de boeking hier afronden:",
    onlyOnce: "Dit is het enige bericht dat wij hierover sturen.",
  },
  ar: {
    booked: (p) => `تم حجز إقامتك في \u2068${p}\u2069`,
    bookedLine: (p, r) => `تم حجز إقامتك في \u2068${p}\u2069. رقم حجزك هو \u2068${r}\u2069.`,
    arrival: (d, t) => `الوصول: ${d}، ابتداءً من \u2068${t}\u2069`,
    departure: (d, t) => `المغادرة: ${d}، قبل \u2068${t}\u2069`,
    address: (a) => `العنوان: \u2068${a}\u2069`,
    price: (x) => `السعر: \u2068${x}\u2069`,
    paid: (x) => `المدفوع: \u2068${x}\u2069`,
    fromCard: (x, d, c) =>
      `في ${d} نخصم \u2068${x}\u2069 من بطاقتك \u2068${c}\u2069. لا يلزمك القيام بأي شيء.`,
    onPage: (x, d) =>
      `يُستحق مبلغ \u2068${x}\u2069 في ${d}. يمكنك دفعه من صفحتك، وقبل ذلك إن أردت.`,
    dueOn: (x, d) => `يُستحق مبلغ \u2068${x}\u2069 في ${d}.`,
    onArrival: (x) => `يُدفع مبلغ \u2068${x}\u2069 عند وصولك.`,
    howToPay: "طريقة الدفع:",
    deposit: (x, d) =>
      `قبل وصولك تترك مبلغ تأمين قدره \u2068${x}\u2069. يمكنك ذلك من صفحتك ابتداءً من ${d}، ويُعاد إليك بعد مغادرتك.`,
    page: "كل ما يخص إقامتك موجود في صفحتك: ما دُفع، ورمز الباب عندما يحين الوقت، وكيف تكتب إلينا أو تلغي الحجز:",
    stay: (p) => `إقامتك في \u2068${p}\u2069`,
    reply: "للرد، افتح صفحتك:",
    free: (p) => `ما زال متاحًا: \u2068${p}\u2069`,
    freeLine: (p, a, d) =>
      `بدأت حجز \u2068${p}\u2069 من ${a} إلى ${d}، وما زالت هذه الليالي متاحة.`,
    finishHere: "يمكنك إكمال الحجز هنا:",
    onlyOnce: "هذه هي الرسالة الوحيدة التي نرسلها بهذا الشأن.",
  },
};

const letter = (...paragraphs: Array<string | null>): string =>
  paragraphs.filter((p) => p !== null && p !== "").join("\n\n");

/** A sentence that begins with a day begins with a capital, whatever the language says of days. */
const sentence = (l: GuestLanguage, s: string): string =>
  s.charAt(0).toLocaleUpperCase(l) + s.slice(1);

export interface ConfirmationMail {
  /** The language they booked in; one we have no words for reads English. */
  language: string | null;
  firstName: string;
  place: string;
  reference: string;
  arrivalDate: string;
  departureDate: string;
  /** `HH:MM`, as the house does it. */
  checkIn: string;
  checkOut: string;
  address: string | null;
  currency: string;
  billMinor: number;
  paidMinor: number;
  /** What is agreed for later (`Owed.lines`), and what is paid on arrival. */
  lines: ReadonlyArray<Pick<PlanLine, "dueOn" | "openMinor">>;
  onArrivalMinor: number;
  /** The card that pays the later parts by itself, as `•••• 4242`. */
  card: string | null;
  /** The guest can pay by card on their page. */
  online: boolean;
  /** The host's own words on other ways to pay. */
  howToPay: string | null;
  deposit: { amountMinor: number; opensOn: string } | null;
  link: string;
}

/** The booking is made: when, where, what is paid, what comes next, and the page for the rest. */
export function confirmationMail(i: ConfirmationMail): GuestMail {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  const cash = (minor: number) => guestMoney(l, minor, i.currency);
  const later = i.lines.filter((x) => x.openMinor > 0);
  const how = i.card ? null : i.howToPay?.trim() || null;
  return {
    subject: w.booked(i.place),
    text: letter(
      helloTo(l, i.firstName),
      w.bookedLine(i.place, i.reference),
      [
        w.arrival(guestDay(l, i.arrivalDate), i.checkIn),
        w.departure(guestDay(l, i.departureDate), i.checkOut),
        ...(i.address ? [w.address(i.address)] : []),
        w.price(cash(i.billMinor)),
        ...(i.paidMinor > 0 ? [w.paid(cash(i.paidMinor))] : []),
      ].join("\n"),
      [
        ...later.map((x) => {
          const day = guestDay(l, x.dueOn);
          return sentence(
            l,
            i.card
              ? w.fromCard(cash(x.openMinor), day, i.card)
              : i.online
                ? w.onPage(cash(x.openMinor), day)
                : w.dueOn(cash(x.openMinor), day),
          );
        }),
        ...(i.onArrivalMinor > 0 ? [sentence(l, w.onArrival(cash(i.onArrivalMinor)))] : []),
      ].join("\n"),
      how && (later.length > 0 || i.onArrivalMinor > 0) ? `${w.howToPay}\n${how}` : null,
      i.deposit ? w.deposit(cash(i.deposit.amountMinor), guestDay(l, i.deposit.opensOn)) : null,
      `${w.page}\n${i.link}`,
    ),
  };
}

/** A message the host wrote, as it is, and where to answer it: this mailbox reads no replies. */
export function guestMessageMail(i: {
  language: string | null;
  place: string;
  body: string;
  /** The guest's page; left out when the message already has a link to it. */
  link: string | null;
}): GuestMail {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  return {
    subject: w.stay(i.place),
    text: letter(i.body.trim(), i.link ? `${w.reply}\n${i.link}` : null),
  };
}

/** Somebody left the payment page and agreed to hear from us: once, and only while it is free. */
export function unfinishedBookingMail(i: {
  language: string | null;
  firstName: string;
  place: string;
  arrivalDate: string;
  departureDate: string;
  link: string;
}): GuestMail {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  return {
    subject: w.free(i.place),
    text: letter(
      helloTo(l, i.firstName),
      w.freeLine(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate)),
      `${w.finishHere}\n${i.link}`,
      w.onlyOnce,
    ),
  };
}
