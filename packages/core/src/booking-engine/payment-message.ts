import {
  guestDay,
  guestLanguage,
  guestMoney,
  helloTo,
  type GuestLanguage,
} from "../messaging/guest-words.js";

/**
 * What we write to a guest about money (spec 10 §10.4d), in their own language: that something is
 * due, that their card was refused, that it will be charged, that a deposit is needed. Each says
 * the amount, what it is for and where to do it. Never a threat: what happens to a guest who does
 * not pay is for the host to say.
 */
interface Words {
  /** For which stay: the first line of every message. */
  stay: (place: string, arrival: string, departure: string) => string;
  due: (amount: string) => string;
  /** Asked for before the day it was agreed for. */
  open: (amount: string) => string;
  /** Asked before: since when it has been due. */
  still: (amount: string, since: string) => string;
  /** The kept card said no. */
  refused: (amount: string, card: string) => string;
  payHere: string;
  /** The payment and this message may have crossed. */
  crossed: string;
  notice: (day: string, amount: string, card: string) => string;
  nothingToDo: string;
  otherWay: string;
  deposit: (amount: string) => string;
  /** The card is only blocked. */
  held: string;
  /** It is taken and given back. */
  taken: string;
  /** Days after departure; 0 on the day itself. */
  back: (days: number) => string;
  leaveHere: string;
  /** Their card was charged while they were away. */
  received: (amount: string, card: string) => string;
  seeHere: string;
  /** The block on the card is gone. */
  letGo: (amount: string) => string;
  /** The deposit is on its way back to the card. */
  sentBack: (amount: string) => string;
}

const WORDS: Record<GuestLanguage, Words> = {
  en: {
    stay: (p, a, d) => `This is about your stay at ${p} from ${a} to ${d}.`,
    due: (x) => `${x} is due now.`,
    open: (x) => `There is ${x} left to pay.`,
    still: (x, s) => `${x} has been due since ${s} and has not reached us yet.`,
    refused: (x, c) => `Your bank did not accept the payment of ${x} from your card ${c}.`,
    payHere: "You can pay here, it takes a minute:",
    crossed: "If you have paid in the meantime, thank you, and please ignore this message.",
    notice: (d, x, c) =>
      `On ${d} we will take ${x} from your card ${c}, as agreed when you booked.`,
    nothingToDo: "You do not have to do anything.",
    otherWay: "If you would rather pay sooner or with another card, you can do it here:",
    deposit: (x) => `Before you arrive we need a deposit of ${x} against damage.`,
    held: "The amount is only blocked on your card, not taken.",
    taken: "The amount is taken from your card and given back.",
    back: (n) =>
      n === 0
        ? "You get it back on the day you leave."
        : n === 1
          ? "You get it back the day after you leave."
          : `You get it back ${String(n)} days after you leave.`,
    leaveHere: "You can leave it here:",
    received: (x, c) => `We have received ${x} from your card ${c}. Thank you.`,
    seeHere: "What is paid and what is still to come is always here:",
    letGo: (x) => `The ${x} we blocked on your card as a deposit is available again.`,
    sentBack: (x) =>
      `Your deposit of ${x} is on its way back to your card. Banks take a few days to show it.`,
  },
  fr: {
    stay: (p, a, d) => `Ce message concerne votre séjour à ${p} du ${a} au ${d}.`,
    due: (x) => `Il reste ${x} à régler maintenant.`,
    open: (x) => `Il reste ${x} à régler.`,
    still: (x, s) => `${x} sont à régler depuis le ${s} et ne nous sont pas encore parvenus.`,
    refused: (x, c) => `Votre banque n’a pas accepté le paiement de ${x} avec votre carte ${c}.`,
    payHere: "Vous pouvez payer ici, cela prend une minute\u00a0:",
    crossed: "Si vous avez payé entre-temps, merci, et ne tenez pas compte de ce message.",
    notice: (d, x, c) =>
      `Le ${d}, nous prélèverons ${x} sur votre carte ${c}, comme convenu lors de la réservation.`,
    nothingToDo: "Vous n’avez rien à faire.",
    otherWay: "Pour payer plus tôt ou avec une autre carte, c’est ici\u00a0:",
    deposit: (x) => `Avant votre arrivée, nous avons besoin d’une caution de ${x}.`,
    held: "Le montant est seulement bloqué sur votre carte, il n’est pas débité.",
    taken: "Le montant est débité de votre carte puis remboursé.",
    back: (n) =>
      n === 0
        ? "Elle vous est rendue le jour de votre départ."
        : n === 1
          ? "Elle vous est rendue le lendemain de votre départ."
          : `Elle vous est rendue ${String(n)} jours après votre départ.`,
    leaveHere: "Vous pouvez la déposer ici\u00a0:",
    received: (x, c) => `Nous avons bien reçu ${x} de votre carte ${c}. Merci.`,
    seeHere: "Ce qui est payé et ce qui reste à venir se trouve toujours ici\u00a0:",
    letGo: (x) => `Les ${x} bloqués sur votre carte pour la caution sont de nouveau disponibles.`,
    sentBack: (x) =>
      `Votre caution de ${x} est en route vers votre carte. Les banques mettent quelques jours à l’afficher.`,
  },
  es: {
    stay: (p, a, d) => `Este mensaje es sobre su estancia en ${p} del ${a} al ${d}.`,
    due: (x) => `Ahora quedan por pagar ${x}.`,
    open: (x) => `Quedan por pagar ${x}.`,
    still: (x, s) => `${x} están pendientes de pago desde el ${s} y aún no nos han llegado.`,
    refused: (x, c) => `Su banco no aceptó el pago de ${x} con su tarjeta ${c}.`,
    payHere: "Puede pagar aquí, tarda un minuto:",
    crossed: "Si ya ha pagado, muchas gracias, y no tenga en cuenta este mensaje.",
    notice: (d, x, c) =>
      `El ${d} cobraremos ${x} de su tarjeta ${c}, como acordamos al hacer la reserva.`,
    nothingToDo: "No tiene que hacer nada.",
    otherWay: "Si prefiere pagar antes o con otra tarjeta, puede hacerlo aquí:",
    deposit: (x) => `Antes de su llegada necesitamos una fianza de ${x}.`,
    held: "El importe solo se bloquea en su tarjeta, no se cobra.",
    taken: "El importe se cobra en su tarjeta y después se devuelve.",
    back: (n) =>
      n === 0
        ? "Se le devuelve el día de su salida."
        : n === 1
          ? "Se le devuelve el día después de su salida."
          : `Se le devuelve ${String(n)} días después de su salida.`,
    leaveHere: "Puede dejarla aquí:",
    received: (x, c) => `Hemos recibido ${x} de su tarjeta ${c}. Muchas gracias.`,
    seeHere: "Lo que está pagado y lo que falta lo encuentra siempre aquí:",
    letGo: (x) => `Los ${x} que bloqueamos en su tarjeta como fianza vuelven a estar disponibles.`,
    sentBack: (x) =>
      `Su fianza de ${x} ya va de vuelta a su tarjeta. Los bancos tardan unos días en mostrarla.`,
  },
  pt: {
    stay: (p, a, d) => `Esta mensagem é sobre a sua estadia em ${p} de ${a} a ${d}.`,
    due: (x) => `Falta pagar agora ${x}.`,
    open: (x) => `Falta pagar ${x}.`,
    still: (x, s) => `${x} estão por pagar desde ${s} e ainda não chegaram até nós.`,
    refused: (x, c) => `O seu banco não aceitou o pagamento de ${x} com o seu cartão ${c}.`,
    payHere: "Pode pagar aqui, demora um minuto:",
    crossed: "Se entretanto já pagou, obrigado, e ignore por favor esta mensagem.",
    notice: (d, x, c) =>
      `A ${d} vamos cobrar ${x} do seu cartão ${c}, como combinado quando reservou.`,
    nothingToDo: "Não precisa de fazer nada.",
    otherWay: "Se preferir pagar antes ou com outro cartão, pode fazê-lo aqui:",
    deposit: (x) => `Antes da sua chegada precisamos de uma caução de ${x}.`,
    held: "O valor fica apenas bloqueado no seu cartão, não é cobrado.",
    taken: "O valor é cobrado no seu cartão e depois devolvido.",
    back: (n) =>
      n === 0
        ? "É devolvida no dia da sua saída."
        : n === 1
          ? "É devolvida no dia a seguir à sua saída."
          : `É devolvida ${String(n)} dias depois da sua saída.`,
    leaveHere: "Pode deixá-la aqui:",
    received: (x, c) => `Recebemos ${x} do seu cartão ${c}. Obrigado.`,
    seeHere: "O que está pago e o que falta está sempre aqui:",
    letGo: (x) => `Os ${x} que bloqueámos no seu cartão como caução estão de novo disponíveis.`,
    sentBack: (x) =>
      `A sua caução de ${x} já vai a caminho do seu cartão. Os bancos demoram alguns dias a mostrá-la.`,
  },
  de: {
    stay: (p, a, d) => `Es geht um Ihren Aufenthalt in ${p} von ${a} bis ${d}.`,
    due: (x) => `Jetzt sind ${x} fällig.`,
    open: (x) => `Es sind noch ${x} offen.`,
    still: (x, s) => `${x} sind seit ${s} fällig und noch nicht bei uns angekommen.`,
    refused: (x, c) => `Ihre Bank hat die Zahlung von ${x} mit Ihrer Karte ${c} nicht angenommen.`,
    payHere: "Hier können Sie bezahlen, es dauert eine Minute:",
    crossed: "Falls Sie inzwischen bezahlt haben, vielen Dank, dann ist alles erledigt.",
    notice: (d, x, c) =>
      `Am ${d} buchen wir ${x} von Ihrer Karte ${c} ab, wie bei der Buchung vereinbart.`,
    nothingToDo: "Sie müssen nichts tun.",
    otherWay: "Wenn Sie lieber früher oder mit einer anderen Karte bezahlen, geht das hier:",
    deposit: (x) => `Vor Ihrer Anreise brauchen wir eine Kaution von ${x}.`,
    held: "Der Betrag wird auf Ihrer Karte nur vorgemerkt, nicht abgebucht.",
    taken: "Der Betrag wird von Ihrer Karte abgebucht und wieder zurückgezahlt.",
    back: (n) =>
      n === 0
        ? "Sie bekommen sie am Tag Ihrer Abreise zurück."
        : n === 1
          ? "Sie bekommen sie am Tag nach Ihrer Abreise zurück."
          : `Sie bekommen sie ${String(n)} Tage nach Ihrer Abreise zurück.`,
    leaveHere: "Hier können Sie sie hinterlegen:",
    received: (x, c) => `Wir haben ${x} von Ihrer Karte ${c} erhalten. Vielen Dank.`,
    seeHere: "Was bezahlt ist und was noch kommt, sehen Sie jederzeit hier:",
    letGo: (x) => `Die ${x}, die als Kaution auf Ihrer Karte vorgemerkt waren, sind wieder frei.`,
    sentBack: (x) =>
      `Ihre Kaution von ${x} ist auf dem Weg zurück auf Ihre Karte. Bis die Bank sie anzeigt, dauert es ein paar Tage.`,
  },
  it: {
    stay: (p, a, d) => `Le scriviamo per il suo soggiorno presso ${p} da ${a} a ${d}.`,
    due: (x) => `Ora restano da pagare ${x}.`,
    open: (x) => `Restano da pagare ${x}.`,
    still: (x, s) => `${x} sono da pagare da ${s} e non ci sono ancora arrivati.`,
    refused: (x, c) => `La sua banca non ha accettato il pagamento di ${x} con la sua carta ${c}.`,
    payHere: "Può pagare qui, ci vuole un minuto:",
    crossed: "Se nel frattempo ha pagato, grazie, e ignori pure questo messaggio.",
    notice: (d, x, c) =>
      `${d} addebiteremo ${x} sulla sua carta ${c}, come concordato al momento della prenotazione.`,
    nothingToDo: "Non deve fare nulla.",
    otherWay: "Se preferisce pagare prima o con un’altra carta, può farlo qui:",
    deposit: (x) => `Prima del suo arrivo abbiamo bisogno di una cauzione di ${x}.`,
    held: "L’importo viene solo bloccato sulla sua carta, non addebitato.",
    taken: "L’importo viene addebitato sulla sua carta e poi restituito.",
    back: (n) =>
      n === 0
        ? "Le viene restituita il giorno della partenza."
        : n === 1
          ? "Le viene restituita il giorno dopo la partenza."
          : `Le viene restituita ${String(n)} giorni dopo la partenza.`,
    leaveHere: "Può lasciarla qui:",
    received: (x, c) => `Abbiamo ricevuto ${x} dalla sua carta ${c}. Grazie.`,
    seeHere: "Quanto è pagato e quanto manca lo trova sempre qui:",
    letGo: (x) => `I ${x} bloccati sulla sua carta come cauzione sono di nuovo disponibili.`,
    sentBack: (x) =>
      `La sua cauzione di ${x} sta tornando sulla sua carta. Le banche impiegano qualche giorno a mostrarla.`,
  },
  nl: {
    stay: (p, a, d) => `Dit gaat over uw verblijf in ${p} van ${a} tot ${d}.`,
    due: (x) => `Er staat nu ${x} open.`,
    open: (x) => `Er staat nog ${x} open.`,
    still: (x, s) => `Er staat sinds ${s} ${x} open en het is nog niet bij ons binnen.`,
    refused: (x, c) => `Uw bank heeft de betaling van ${x} met uw kaart ${c} niet geaccepteerd.`,
    payHere: "U kunt hier betalen, het duurt een minuut:",
    crossed: "Heeft u intussen betaald, dan bedankt, en u kunt dit bericht negeren.",
    notice: (d, x, c) =>
      `Op ${d} schrijven wij ${x} af van uw kaart ${c}, zoals afgesproken bij het boeken.`,
    nothingToDo: "U hoeft niets te doen.",
    otherWay: "Wilt u liever eerder of met een andere kaart betalen, dan kan dat hier:",
    deposit: (x) => `Voor uw aankomst hebben wij een borg van ${x} nodig.`,
    held: "Het bedrag wordt alleen gereserveerd op uw kaart, niet afgeschreven.",
    taken: "Het bedrag wordt van uw kaart afgeschreven en weer teruggestort.",
    back: (n) =>
      n === 0
        ? "U krijgt de borg terug op de dag van vertrek."
        : n === 1
          ? "U krijgt de borg terug op de dag na uw vertrek."
          : `U krijgt de borg ${String(n)} dagen na uw vertrek terug.`,
    leaveHere: "U kunt de borg hier achterlaten:",
    received: (x, c) => `Wij hebben ${x} van uw kaart ${c} ontvangen. Dank u wel.`,
    seeHere: "Wat betaald is en wat nog komt, vindt u altijd hier:",
    letGo: (x) => `De ${x} die als borg op uw kaart gereserveerd stond, is weer vrij.`,
    sentBack: (x) =>
      `Uw borg van ${x} is onderweg naar uw kaart. Het duurt een paar dagen voordat de bank die laat zien.`,
  },
  ar: {
    stay: (p, a, d) => `هذه الرسالة بخصوص إقامتك في \u2068${p}\u2069 من ${a} إلى ${d}.`,
    due: (x) => `المبلغ المستحق الآن هو \u2068${x}\u2069.`,
    open: (x) => `بقي مبلغ \u2068${x}\u2069 للدفع.`,
    still: (x, s) => `مبلغ \u2068${x}\u2069 مستحق منذ ${s} ولم يصلنا بعد.`,
    refused: (x, c) => `لم يقبل بنكك دفع مبلغ \u2068${x}\u2069 ببطاقتك \u2068${c}\u2069.`,
    payHere: "يمكنك الدفع هنا، ولن يستغرق الأمر أكثر من دقيقة:",
    crossed: "إذا كنت قد دفعت في هذه الأثناء فشكرًا لك، ويمكنك تجاهل هذه الرسالة.",
    notice: (d, x, c) =>
      `في ${d} سنخصم \u2068${x}\u2069 من بطاقتك \u2068${c}\u2069 كما اتفقنا عند الحجز.`,
    nothingToDo: "لا يلزمك القيام بأي شيء.",
    otherWay: "إذا كنت تفضّل الدفع قبل ذلك أو ببطاقة أخرى، فيمكنك ذلك هنا:",
    deposit: (x) => `قبل وصولك نحتاج إلى مبلغ تأمين قدره \u2068${x}\u2069.`,
    held: "يُحجز المبلغ على بطاقتك فقط ولا يُخصم منها.",
    taken: "يُخصم المبلغ من بطاقتك ثم يُعاد إليك.",
    back: (n) =>
      n === 0
        ? "يُعاد إليك في يوم مغادرتك."
        : n === 1
          ? "يُعاد إليك في اليوم التالي لمغادرتك."
          : n === 2
            ? "يُعاد إليك بعد يومين من مغادرتك."
            : `يُعاد إليك بعد ${String(n)} ${n <= 10 ? "أيام" : "يومًا"} من مغادرتك.`,
    leaveHere: "يمكنك تركه هنا:",
    received: (x, c) => `استلمنا \u2068${x}\u2069 من بطاقتك \u2068${c}\u2069. شكرًا لك.`,
    seeHere: "ما دُفع وما تبقّى تجده دائمًا هنا:",
    letGo: (x) => `مبلغ التأمين \u2068${x}\u2069 الذي حجزناه على بطاقتك أصبح متاحًا لك من جديد.`,
    sentBack: (x) =>
      `مبلغ التأمين \u2068${x}\u2069 في طريقه إلى بطاقتك. قد يستغرق ظهوره لدى البنك بضعة أيام.`,
  },
};

export interface PaymentMessageStay {
  /** The guest's language as the channel gave it (`pt-BR`, `en`), or null. */
  language: string | null;
  firstName: string;
  place: string;
  arrivalDate: string;
  departureDate: string;
  amountMinor: number;
  currency: string;
  link: string;
}

const paragraphs = (...parts: Array<string | null>): string =>
  parts.filter((p) => p !== null).join("\n\n");

/** Something is due and has to be paid by the guest, or somebody here asks for it before its day. */
export function payNowMessage(
  i: PaymentMessageStay & {
    /** The day it fell due, when they were asked before; null the first time. */
    since: string | null;
    /** Nothing is due yet by what was agreed: then the message does not say that it is. */
    early?: boolean;
    /** The kept card that was just refused. */
    refusedCard?: string | null;
  },
): string {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  const amount = guestMoney(l, i.amountMinor, i.currency);
  const what = i.refusedCard
    ? w.refused(amount, i.refusedCard)
    : i.since
      ? w.still(amount, guestDay(l, i.since))
      : i.early
        ? w.open(amount)
        : w.due(amount);
  return paragraphs(
    helloTo(l, i.firstName),
    `${w.stay(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate))} ${what}`,
    `${w.payHere}\n${i.link}`,
    i.since || i.refusedCard ? w.crossed : null,
  );
}

/** The kept card will be charged in a few days: never a surprise on a bank statement. */
export function chargeNoticeMessage(i: PaymentMessageStay & { on: string; card: string }): string {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  const notice = w.notice(guestDay(l, i.on), guestMoney(l, i.amountMinor, i.currency), i.card);
  return paragraphs(
    helloTo(l, i.firstName),
    `${w.stay(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate))} ${
      notice.charAt(0).toLocaleUpperCase(l) + notice.slice(1)
    } ${w.nothingToDo}`,
    `${w.otherWay}\n${i.link}`,
  );
}

/** A damage deposit can be left from today on. */
export function depositMessage(
  i: PaymentMessageStay & { how: "hold" | "charge"; returnDaysAfter: number },
): string {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  return paragraphs(
    helloTo(l, i.firstName),
    `${w.stay(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate))} ${w.deposit(
      guestMoney(l, i.amountMinor, i.currency),
    )} ${i.how === "hold" ? w.held : w.taken} ${w.back(i.returnDaysAfter)}`,
    `${w.leaveHere}\n${i.link}`,
  );
}

/** The kept card was charged: what the guest needs to know is that it worked. */
export function receiptMessage(i: PaymentMessageStay & { card: string }): string {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  return paragraphs(
    helloTo(l, i.firstName),
    `${w.stay(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate))} ${w.received(
      guestMoney(l, i.amountMinor, i.currency),
      i.card,
    )}`,
    `${w.seeHere}\n${i.link}`,
  );
}

/** The deposit has gone back, whole. One that was partly kept is told by a person. */
export function depositBackMessage(
  i: Omit<PaymentMessageStay, "link"> & { how: "hold" | "charge" },
): string {
  const l = guestLanguage(i.language);
  const w = WORDS[l];
  const amount = guestMoney(l, i.amountMinor, i.currency);
  return paragraphs(
    helloTo(l, i.firstName),
    `${w.stay(i.place, guestDay(l, i.arrivalDate), guestDay(l, i.departureDate))} ${
      i.how === "hold" ? w.letGo(amount) : w.sentBack(amount)
    }`,
  );
}
