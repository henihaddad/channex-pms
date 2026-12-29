import type { LinkLanguage } from "../mail/types.js";
import type { NoticeTopic } from "./types.js";
import { es, pt } from "./words-es-pt.js";

/** One form per plural of a language; Arabic has six. */
export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/** What notices say to whoever works here, however they come in: on the bell, on a phone and in a mail. */
export interface NoticeWords {
  /** A guest nobody can name here. */
  someone: string;
  direct: string;
  nights: Plural;
  bookingNew: string;
  bookingsNew: Plural;
  bookingChanged: { title: string; dates: string; amount: string };
  bookingCancelled: { title: string; free: string };
  bookingUnplaced: { title: string; act: string };
  /** `look`: what to do about a change, and about one whose nights could not be read either. */
  bookingUnread: Record<
    "title" | "changed" | "cancelled" | "act" | "look" | "cancelledAct" | "again",
    string
  >;
  /** `elsewhere`: one of the guests is in the calendar of another site; `bothElsewhere`: neither is ours. */
  doubleBooked: Record<
    "title" | "act" | "elsewhere" | "bothElsewhere" | "closed" | "closedAct",
    string
  >;
  /** `maybe`: only the name is the same. Neither says who it is, nor why. */
  barredGuest: Record<"title" | "act" | "maybe" | "compare", string>;
  requestNew: { inquiry: string; request: string; change: string; until: string };
  requestEnding: { title: string; body: string };
  /** `goes`: the place answers it by itself. `covered`: others can see the screen it stands on. */
  message: Record<"title" | "file" | "goes" | "covered", string>;
  waiting: { title: string; since: string };
  review: { hidden: string; hiddenBody: string };
  paymentIn: string;
  cardRefused: { title: string; link: string; again: string; last: string; deposit: string };
  /** `gone`: the room was somebody else's by then. `refused` tells who has to send it by hand how. */
  paymentReturned: Record<"title" | "byHand" | "gone" | "twice" | "refused", string>;
  /** `silent`: the processor never said whether it went, so somebody has to look there. */
  refundRefused: Record<"title" | "deposit" | "silent" | "act" | "look", string>;
  /** `why`: the reasons that come as a code; a provider's own sentence is shown as it wrote it. */
  payoutFailed: { title: string; why: Record<string, string> };
  channelStopped: { title: string; off: string; listing: string; refused: string; gone: string };
  channelEnding: { channel: string; channelBody: string; place: string; placeBody: string };
  syncRefused: { title: string; body: string };
  calendarUnreadable: { title: string; body: string };
  changeoverOpen: { title: string; body: string };
  cleanDeclined: { title: string; nobody: string };
  placeReady: { title: string; done: string; next: string };
  problem: { title: string; said: string };
  repairDone: string;
  ownerBlocked: { title: string; body: string };
  ownerDispute: string;
  cleanGiven: { title: string; sameDay: string };
  cleansGiven: Plural;
  cleansFirst: string;
  /** Nobody comes that day: an hour to begin at, none to be done by. */
  cleanFrom: string;
  /** What the office asks in a chat; the address comes after it, on a line of its own. */
  cleanAsk: string;
  cleanChanged: { title: string; body: string };
  cleanGone: { title: string; unneeded: string; other: string };
  cleansGone: Plural;
  /** All the cleans of one day, told the evening before. */
  dayAhead: { tomorrow: string; today: string; on: string; answer: string };
  dayCleans: Plural;
  /** Some of them have no answer yet; `dayAhead.answer` is for the only one of a day. */
  dayAnswers: Plural;
  /** The same for a chat: the cleans follow the greeting, a line each, then the address. */
  cleanDay: { hello: string; answer: string; more: string };
  repairGiven: string;
  topics: Record<NoticeTopic, string>;
  /** Several at once: on a phone, and in the subject of a mail. */
  many: Plural;
  more: Plural;
  mail: { title: string; lead: string; open: string; see: string; why: string; choose: string };
  test: { title: string; body: string };
}

export const NOTICE_WORDS: Record<LinkLanguage, NoticeWords> = {
  es,
  pt,
  en: {
    someone: "A guest",
    direct: "direct",
    nights: { one: "{n} night", other: "{n} nights" },
    bookingNew: "New booking: {place}",
    bookingsNew: { one: "{n} new booking", other: "{n} new bookings" },
    bookingChanged: {
      title: "Booking changed: {place}",
      dates: "{dates} instead of {was}",
      amount: "{amount} instead of {was}",
    },
    bookingCancelled: {
      title: "Booking cancelled: {place}",
      free: "These nights are free again.",
    },
    bookingUnplaced: {
      title: "Booking without a room: {place}",
      act: "Choose its room, or these nights can be sold twice.",
    },
    bookingUnread: {
      title: "A booking is missing here: {place}",
      changed: "A changed booking is missing here: {place}",
      cancelled: "A cancellation is missing here: {place}",
      act: "We could not read it. Keep these nights closed until it is in.",
      look: "We could not read it. Look it up on the channel.",
      cancelledAct: "We could not read it, so the nights still look booked here.",
      again: "We try again every minute.",
    },
    doubleBooked: {
      title: "Booked twice: {place}",
      act: "Move one of the stays before the guests arrive.",
      elsewhere: "One of the guests booked on {who}. Move the other one, or cancel the stay there.",
      bothElsewhere: "Two other sites sold the same nights. Cancel one of the stays there.",
      closed: "Booked while it was closed: {place}",
      closedAct: "The guest is still coming. Move the stay, or open the nights again.",
    },
    barredGuest: {
      title: "Booked by a guest you do not want back: {place}",
      act: "The reservation says why, and what you can do now.",
      maybe: "Booked under the name of a guest you do not want back: {place}",
      compare: "It may be somebody else. Compare the two on the reservation.",
    },
    requestNew: {
      inquiry: "Question before booking: {place}",
      request: "Booking request: {place}",
      change: "Wants to change a booking: {place}",
      until: "Answer by {until}.",
    },
    requestEnding: {
      title: "Answer by {time}: {place}",
      body: "{guest}, {dates}. After that the request is lost.",
    },
    message: {
      title: "{guest} · {place}",
      file: "Sent a picture or a file.",
      goes: "The answer goes out by itself at {time}.",
      covered: "Wrote a message.",
    },
    waiting: {
      title: "{guest} is still waiting for an answer",
      since: "{place}, since {time}",
    },
    review: {
      hidden: "{guest} reviewed {place}",
      hiddenBody: "You can read it once you have written your own review of the guest.",
    },
    paymentIn: "{amount} paid",
    cardRefused: {
      title: "Card refused: {amount}",
      link: "The guest has a link to pay with another card.",
      again: "We try again tomorrow.",
      last: "We do not try it again. Ask for another card.",
      deposit: "The damage deposit is still open: they can leave it with another card.",
    },
    paymentReturned: {
      title: "Payment sent back: {amount}",
      byHand: "Payment to send back: {amount}",
      gone: "It came when the room had gone to somebody else, so nothing is booked.",
      twice: "The stay had been paid for twice. The booking stands.",
      refused:
        "The card processor would not return it: do it in your account there, or another way.",
    },
    refundRefused: {
      title: "Refund did not go through: {amount}",
      deposit: "Deposit did not go back: {amount}",
      silent: "Refund to check: {amount}",
      act: "The guest still has it to come. Try again, or give it back another way.",
      look: "The card processor never said whether it went back. Look there first.",
    },
    payoutFailed: {
      title: "The payout to {who} failed",
      why: {
        never_sent: "It was never sent, so nothing was paid.",
        no_destination: "There are no bank details for this owner.",
        account_closed: "The owner's bank account is closed.",
        reversed: "The transfer came back.",
        balance_insufficient: "There is not enough money in your payment account yet.",
      },
    },
    channelStopped: {
      title: "{place} is not selling on {channel}",
      off: "The connection was switched off there. Connect it again to take bookings.",
      listing: "The listing was disconnected. Connect it again to take bookings.",
      refused:
        "{channel} refuses our sign-in, so prices and free nights no longer arrive there. Connect it again.",
      gone: "The connection no longer exists on the channel manager. Connect it again.",
    },
    channelEnding: {
      channel: "{place}: the connection to {channel} ends on {day}",
      channelBody:
        "It has been off for weeks and will be deleted. Switch it on if you still sell there.",
      place: "{place} leaves the channel manager on {day}",
      placeBody: "No channel is on for it. Connect one, or archive the place.",
    },
    syncRefused: {
      title: "Not up to date on the channels: {place}",
      body: "Refused changes: {n}. Sync health shows which nights and why.",
    },
    calendarUnreadable: {
      title: "The {who} calendar cannot be read: {place}",
      body: "The nights we know of stay closed. New bookings there do not close nights here.",
    },
    changeoverOpen: {
      title: "Nobody to clean {place}",
      body: "{day}: one guest leaves, the next comes at {time}.",
    },
    cleanDeclined: { title: "{who} cannot clean {place}", nobody: "Nobody has it now." },
    placeReady: {
      title: "{place} is ready",
      done: "{who} finished at {time}",
      next: "next guest {day}, {time}",
    },
    problem: { title: "Problem: {place}", said: "{who}: {words}" },
    repairDone: "Repaired: {place}",
    ownerBlocked: {
      title: "{who} blocked nights: {place}",
      body: "{dates}. They are off sale.",
    },
    ownerDispute: "{who} questions a statement",
    cleanGiven: { title: "New clean: {place}", sameDay: "The next guest comes the same day." },
    cleansGiven: { one: "{n} new clean", other: "{n} new cleans" },
    cleansFirst: "First: {place}, {when}",
    cleanFrom: "from {time}",
    cleanAsk: "Hello {name}, can you clean {place} on {day}, {hours}? Please say yes or no here:",
    cleanChanged: { title: "Clean changed: {place}", body: "Now {now}. It was {was}." },
    cleanGone: {
      title: "No longer yours: {place}",
      unneeded: "{when}. This clean is not needed any more.",
      other: "{when}. Somebody else does this clean.",
    },
    cleansGone: { one: "{n} clean is no longer yours", other: "{n} cleans are no longer yours" },
    dayAhead: {
      tomorrow: "Tomorrow: {what}",
      today: "Today: {what}",
      on: "{day}: {what}",
      answer: "Please say yes or no.",
    },
    dayCleans: { one: "{n} clean", other: "{n} cleans" },
    dayAnswers: {
      one: "{n} still needs your yes or no.",
      other: "{n} still need your yes or no.",
    },
    cleanDay: {
      hello: "Hello {name}, your cleans on {day}:",
      answer: "Please say yes or no here:",
      more: "Everything about them is here:",
    },
    repairGiven: "Repair for you: {place}",
    topics: {
      bookings: "Bookings",
      requests: "Requests",
      messages: "Messages",
      reviews: "Reviews",
      money: "Money",
      channels: "Channels",
      cleaning: "Cleaning",
      ready: "Places ready",
      problems: "Problems",
      owners: "Owners",
      my_work: "Your work",
    },
    many: { one: "{n} new thing", other: "{n} new things" },
    more: { other: "{first}, and {n} more" },
    mail: {
      title: "New for you",
      lead: "You have not opened these yet.",
      open: "Open",
      see: "Open {product}",
      why: "You get this email because you had not seen this in {product} yet.",
      choose: "Choose what reaches you",
    },
    test: {
      title: "It works",
      body: "Notifications will reach you like this on this device.",
    },
  },
  fr: {
    someone: "Un client",
    direct: "en direct",
    nights: { one: "{n} nuit", other: "{n} nuits" },
    bookingNew: "Nouvelle réservation : {place}",
    bookingsNew: { one: "{n} nouvelle réservation", other: "{n} nouvelles réservations" },
    bookingChanged: {
      title: "Réservation modifiée : {place}",
      dates: "{dates} au lieu de {was}",
      amount: "{amount} au lieu de {was}",
    },
    bookingCancelled: {
      title: "Réservation annulée : {place}",
      free: "Ces nuits sont de nouveau libres.",
    },
    bookingUnplaced: {
      title: "Réservation sans chambre : {place}",
      act: "Choisissez sa chambre, sinon ces nuits peuvent être vendues deux fois.",
    },
    bookingUnread: {
      title: "Une réservation manque ici : {place}",
      changed: "Une modification de réservation manque ici : {place}",
      cancelled: "Une annulation manque ici : {place}",
      act: "Nous n'avons pas pu la lire. Gardez ces nuits fermées jusqu'à ce qu'elle arrive.",
      look: "Nous n'avons pas pu la lire. Vérifiez-la sur le canal.",
      cancelledAct: "Nous n'avons pas pu la lire : ces nuits semblent encore réservées ici.",
      again: "Nous réessayons chaque minute.",
    },
    doubleBooked: {
      title: "Réservé deux fois : {place}",
      act: "Déplacez l'un des séjours avant l'arrivée des clients.",
      elsewhere:
        "L'un des clients a réservé sur {who}. Déplacez l'autre, ou annulez le séjour là-bas.",
      bothElsewhere:
        "Deux autres sites ont vendu les mêmes nuits. Annulez l'un des séjours là-bas.",
      closed: "Réservé alors que c'était fermé : {place}",
      closedAct: "Le client vient quand même. Déplacez le séjour, ou rouvrez les nuits.",
    },
    barredGuest: {
      title: "Réservé par un client à ne plus accueillir : {place}",
      act: "La réservation rappelle la raison et ce que vous pouvez faire.",
      maybe: "Réservé au nom d'un client à ne plus accueillir : {place}",
      compare: "C'est peut-être quelqu'un d'autre. Comparez les deux sur la réservation.",
    },
    requestNew: {
      inquiry: "Question avant de réserver : {place}",
      request: "Demande de réservation : {place}",
      change: "Demande de modification : {place}",
      until: "Répondez avant : {until}.",
    },
    requestEnding: {
      title: "Répondre avant {time} : {place}",
      body: "{guest}, {dates}. Après, la demande est perdue.",
    },
    message: {
      title: "{guest} · {place}",
      file: "Une photo ou un fichier.",
      goes: "La réponse part d'elle-même à {time}.",
      covered: "Un nouveau message.",
    },
    waiting: {
      title: "{guest} attend toujours une réponse",
      since: "{place}, depuis {time}",
    },
    review: {
      hidden: "Nouvel avis de {guest} : {place}",
      hiddenBody: "Vous pourrez le lire après avoir écrit votre propre avis sur ce client.",
    },
    paymentIn: "Paiement reçu : {amount}",
    cardRefused: {
      title: "Carte refusée : {amount}",
      link: "Le client a un lien pour payer avec une autre carte.",
      again: "Nous réessayons demain.",
      last: "Nous ne réessaierons plus. Demandez une autre carte.",
      deposit: "La caution reste à verser : le client peut la laisser avec une autre carte.",
    },
    paymentReturned: {
      title: "Paiement rendu : {amount}",
      byHand: "Paiement à rendre : {amount}",
      gone: "Il est arrivé alors que le logement venait d'être pris : rien n'est réservé.",
      twice: "Le séjour avait été payé deux fois. La réservation reste en place.",
      refused:
        "Le prestataire de paiement a refusé de le renvoyer : faites-le depuis votre compte chez lui, ou autrement.",
    },
    refundRefused: {
      title: "Remboursement non abouti : {amount}",
      deposit: "Caution non rendue : {amount}",
      silent: "Remboursement à vérifier : {amount}",
      act: "Cette somme est toujours due au client. Réessayez, ou rendez-la autrement.",
      look: "Le prestataire de paiement n'a jamais dit si l'argent a été rendu. Vérifiez d'abord chez lui.",
    },
    payoutFailed: {
      title: "Le versement à {who} a échoué",
      why: {
        never_sent: "Il n'est jamais parti : rien n'a été payé.",
        no_destination: "Aucune coordonnée bancaire pour ce propriétaire.",
        account_closed: "Le compte bancaire du propriétaire est fermé.",
        reversed: "Le virement est revenu.",
        balance_insufficient: "Il n'y a pas encore assez d'argent sur votre compte de paiement.",
      },
    },
    channelStopped: {
      title: "{place} n'est plus en vente sur {channel}",
      off: "La connexion y a été coupée. Reconnectez-la pour recevoir des réservations.",
      listing: "L'annonce a été déconnectée. Reconnectez-la pour recevoir des réservations.",
      refused:
        "{channel} refuse notre connexion : les prix et les nuits libres n'y arrivent plus. Reconnectez le compte.",
      gone: "La connexion n'existe plus dans le gestionnaire de canaux. Refaites-la.",
    },
    channelEnding: {
      channel: "{place} : la connexion à {channel} prend fin le {day}",
      channelBody:
        "Elle est coupée depuis des semaines et sera supprimée. Réactivez-la si vous vendez encore là-bas.",
      place: "{place} quitte le gestionnaire de canaux le {day}",
      placeBody: "Aucun canal n'y est actif. Connectez-en un, ou archivez le logement.",
    },
    syncRefused: {
      title: "Pas à jour sur les canaux : {place}",
      body: "Changements refusés : {n}. La page « Santé de la synchro » montre les nuits et la raison.",
    },
    calendarUnreadable: {
      title: "Le calendrier {who} est illisible : {place}",
      body: "Les nuits que nous connaissons restent fermées. Les nouvelles réservations là-bas ne ferment pas de nuits ici.",
    },
    changeoverOpen: {
      title: "Personne pour le ménage : {place}",
      body: "{day} : un client part, le suivant arrive à {time}.",
    },
    cleanDeclined: {
      title: "{who} ne peut pas faire le ménage : {place}",
      nobody: "Personne ne s'en charge pour l'instant.",
    },
    placeReady: {
      title: "C'est prêt : {place}",
      done: "{who} a terminé à {time}",
      next: "client suivant {day}, {time}",
    },
    problem: { title: "Problème : {place}", said: "{who} : {words}" },
    repairDone: "Réparé : {place}",
    ownerBlocked: {
      title: "{who} a bloqué des nuits : {place}",
      body: "{dates}. Elles ne sont plus en vente.",
    },
    ownerDispute: "{who} conteste un relevé",
    cleanGiven: {
      title: "Nouveau ménage : {place}",
      sameDay: "Le client suivant arrive le jour même.",
    },
    cleansGiven: { one: "{n} nouveau ménage", other: "{n} nouveaux ménages" },
    cleansFirst: "D'abord : {place}, {when}",
    cleanFrom: "à partir de {time}",
    cleanAsk:
      "Bonjour {name}, pouvez-vous faire ce ménage : {place}, le {day}, {hours} ? Répondez oui ou non ici :",
    cleanChanged: {
      title: "Ménage modifié : {place}",
      body: "Maintenant {now}, au lieu de {was}.",
    },
    cleanGone: {
      title: "Ce ménage n'est plus pour vous : {place}",
      unneeded: "{when}. Il n'est plus nécessaire.",
      other: "{when}. Une autre personne s'en charge.",
    },
    cleansGone: {
      one: "{n} ménage n'est plus pour vous",
      other: "{n} ménages ne sont plus pour vous",
    },
    dayAhead: {
      tomorrow: "Demain : {what}",
      today: "Aujourd'hui : {what}",
      on: "{day} : {what}",
      answer: "Merci de répondre oui ou non.",
    },
    dayCleans: { one: "{n} ménage", other: "{n} ménages" },
    dayAnswers: {
      one: "{n} attend encore votre réponse.",
      other: "{n} attendent encore votre réponse.",
    },
    cleanDay: {
      hello: "Bonjour {name}, vos ménages du {day} :",
      answer: "Répondez oui ou non ici :",
      more: "Tous les détails sont ici :",
    },
    repairGiven: "Réparation pour vous : {place}",
    topics: {
      bookings: "Réservations",
      requests: "Demandes",
      messages: "Messages",
      reviews: "Avis",
      money: "Argent",
      channels: "Canaux",
      cleaning: "Ménage",
      ready: "Logements prêts",
      problems: "Problèmes",
      owners: "Propriétaires",
      my_work: "Votre travail",
    },
    many: { one: "{n} nouveauté", other: "{n} nouveautés" },
    more: { one: "{first}, et {n} autre", other: "{first}, et {n} autres" },
    mail: {
      title: "Du nouveau pour vous",
      lead: "Vous ne les avez pas encore ouverts.",
      open: "Ouvrir",
      see: "Ouvrir {product}",
      why: "Vous recevez cet e-mail parce que vous ne l'aviez pas encore vu dans {product}.",
      choose: "Choisir ce qui vous parvient",
    },
    test: {
      title: "Ça marche",
      body: "Les notifications vous parviendront ainsi sur cet appareil.",
    },
  },
  ar: {
    someone: "ضيف",
    direct: "مباشر",
    nights: {
      one: "ليلة واحدة",
      two: "ليلتان",
      few: "{n} ليالٍ",
      many: "{n} ليلة",
      other: "{n} ليلة",
    },
    bookingNew: "حجز جديد: {place}",
    bookingsNew: {
      one: "حجز جديد",
      two: "حجزان جديدان",
      few: "{n} حجوزات جديدة",
      many: "{n} حجزًا جديدًا",
      other: "{n} حجز جديد",
    },
    bookingChanged: {
      title: "تغيّر حجز: {place}",
      dates: "{dates} بدلًا من {was}",
      amount: "{amount} بدلًا من {was}",
    },
    bookingCancelled: { title: "أُلغي حجز: {place}", free: "عادت هذه الليالي متاحة." },
    bookingUnplaced: {
      title: "حجز بلا غرفة: {place}",
      act: "اختر غرفته، وإلا فقد تُباع هذه الليالي مرتين.",
    },
    bookingUnread: {
      title: "حجز ناقص هنا: {place}",
      changed: "تعديل حجز ناقص هنا: {place}",
      cancelled: "إلغاء حجز ناقص هنا: {place}",
      act: "تعذّرت علينا قراءته. أبقِ هذه الليالي مغلقة حتى يصل.",
      look: "تعذّرت علينا قراءته. راجعه لدى القناة.",
      cancelledAct: "تعذّرت علينا قراءته، فما زالت هذه الليالي تظهر محجوزة هنا.",
      again: "نعيد المحاولة كل دقيقة.",
    },
    doubleBooked: {
      title: "محجوز مرتين: {place}",
      act: "انقل إحدى الإقامات قبل وصول الضيوف.",
      elsewhere: "أحد الضيفين حجز على {who}. انقل الآخر، أو ألغِ الإقامة هناك.",
      bothElsewhere: "باع موقعان آخران الليالي نفسها. ألغِ إحدى الإقامتين هناك.",
      closed: "حُجز وهو مغلق: {place}",
      closedAct: "الضيف قادم رغم ذلك. انقل الإقامة أو أعد فتح الليالي.",
    },
    barredGuest: {
      title: "حجز ضيف لا تريد استضافته مجددًا: {place}",
      act: "تجد في صفحة الحجز السبب وما يمكنك فعله الآن.",
      maybe: "حجز باسم ضيف لا تريد استضافته مجددًا: {place}",
      compare: "قد يكون شخصًا آخر. قارن بينهما في صفحة الحجز.",
    },
    requestNew: {
      inquiry: "سؤال قبل الحجز: {place}",
      request: "طلب حجز: {place}",
      change: "طلب تعديل حجز: {place}",
      until: "آخر موعد للرد: {until}.",
    },
    requestEnding: {
      title: "آخر موعد للرد {time}: {place}",
      body: "{guest}، {dates}. بعد ذلك يضيع الطلب.",
    },
    message: {
      title: "{guest} · {place}",
      file: "صورة أو ملف.",
      goes: "يُرسل الرد وحده الساعة {time}.",
      covered: "رسالة جديدة.",
    },
    waiting: { title: "{guest}: لا رد بعد", since: "{place}، منذ {time}" },
    review: {
      hidden: "تقييم جديد من {guest}: {place}",
      hiddenBody: "يمكنك قراءته بعد أن تكتب تقييمك للضيف.",
    },
    paymentIn: "وصلت دفعة: {amount}",
    cardRefused: {
      title: "رُفضت بطاقة: {amount}",
      link: "لدى الضيف رابط للدفع ببطاقة أخرى.",
      again: "سنحاول مجددًا غدًا.",
      last: "لن نحاول بها مجددًا. اطلب بطاقة أخرى.",
      deposit: "ما زال مبلغ التأمين مطلوبًا: يمكن للضيف تركه ببطاقة أخرى.",
    },
    paymentReturned: {
      title: "أُعيدت دفعة: {amount}",
      byHand: "دفعة يجب إعادتها: {amount}",
      gone: "وصلت بعد أن حُجز المكان لغيره، فلم يُحجز شيء.",
      twice: "دُفع ثمن الإقامة مرتين، والحجز قائم كما هو.",
      refused: "رفضت شركة الدفع إعادتها: أعدها من حسابك لديها أو بطريقة أخرى.",
    },
    refundRefused: {
      title: "تعذّرت إعادة مبلغ: {amount}",
      deposit: "لم يُعَد مبلغ التأمين: {amount}",
      silent: "إعادة مبلغ يجب التحقق منها: {amount}",
      act: "ما زال المبلغ حقًا للضيف. حاول مجددًا أو أعده بطريقة أخرى.",
      look: "لم تؤكد شركة الدفع هل أُعيد المبلغ. تحقّق لديها أولًا.",
    },
    payoutFailed: {
      title: "فشل تحويل المبلغ إلى {who}",
      why: {
        never_sent: "لم يُرسل التحويل، ولم يُدفع شيء.",
        no_destination: "لا توجد بيانات بنكية لهذا المالك.",
        account_closed: "حساب المالك المصرفي مغلق.",
        reversed: "عاد التحويل.",
        balance_insufficient: "لا يوجد رصيد كافٍ في حساب الدفع لديك بعد.",
      },
    },
    channelStopped: {
      title: "{place}: توقف البيع على {channel}",
      off: "أُوقف الاتصال هناك. أعد ربطه لتصلك الحجوزات.",
      listing: "فُصل الإعلان. أعد ربطه لتصلك الحجوزات.",
      refused:
        "ترفض {channel} تسجيل دخولنا، فلم تعد الأسعار والليالي المتاحة تصل إليها. أعد ربط الحساب.",
      gone: "لم يعد الاتصال موجودًا في مدير القنوات. أعد ربطه.",
    },
    channelEnding: {
      channel: "{place}: ينتهي الاتصال مع {channel} في {day}",
      channelBody: "الاتصال متوقف منذ أسابيع وسيُحذف. أعد تشغيله إن كنت لا تزال تبيع هناك.",
      place: "{place}: الخروج من مدير القنوات في {day}",
      placeBody: "لا توجد قناة مفعّلة له. اربط قناة أو أرشف المكان.",
    },
    syncRefused: {
      title: "غير محدّث على القنوات: {place}",
      body: "تغييرات مرفوضة: {n}. صفحة «حالة المزامنة» تبيّن الليالي والسبب.",
    },
    calendarUnreadable: {
      title: "تعذّرت قراءة تقويم {who}: {place}",
      body: "تبقى الليالي التي نعرفها مغلقة. الحجوزات الجديدة هناك لا تغلق ليالي هنا.",
    },
    changeoverOpen: {
      title: "لا أحد لتنظيف {place}",
      body: "{day}: يغادر ضيف ويصل التالي الساعة {time}.",
    },
    cleanDeclined: { title: "اعتذار من {who} عن تنظيف {place}", nobody: "لا أحد يتولاها الآن." },
    placeReady: {
      title: "المكان جاهز: {place}",
      done: "انتهى التنظيف الساعة {time} ({who})",
      next: "الضيف التالي {day}، {time}",
    },
    problem: { title: "مشكلة: {place}", said: "{who}: {words}" },
    repairDone: "تم الإصلاح: {place}",
    ownerBlocked: {
      title: "ليالٍ محجوبة من المالك {who}: {place}",
      body: "{dates}. لم تعد معروضة للبيع.",
    },
    ownerDispute: "اعتراض على كشف من {who}",
    cleanGiven: { title: "مهمة تنظيف جديدة: {place}", sameDay: "يصل الضيف التالي في اليوم نفسه." },
    cleansGiven: {
      one: "مهمة تنظيف جديدة",
      two: "مهمتا تنظيف جديدتان",
      few: "{n} مهام تنظيف جديدة",
      many: "{n} مهمة تنظيف جديدة",
      other: "{n} مهمة تنظيف جديدة",
    },
    cleansFirst: "أولها: {place}، {when}",
    cleanFrom: "من {time}",
    cleanAsk: "مرحبًا {name}، هل يمكن تنظيف {place} يوم {day}، {hours}؟ يُرجى الرد بنعم أو لا هنا:",
    cleanChanged: { title: "تغيّرت مهمة تنظيف: {place}", body: "الآن {now}، وكانت {was}." },
    cleanGone: {
      title: "لم تعد هذه المهمة لك: {place}",
      unneeded: "{when}. لم تعد لازمة.",
      other: "{when}. سيتولاها شخص آخر.",
    },
    cleansGone: {
      one: "لم تعد مهمة تنظيف واحدة لك",
      two: "لم تعد مهمتا تنظيف لك",
      few: "{n} مهام تنظيف لم تعد لك",
      many: "{n} مهمة تنظيف لم تعد لك",
      other: "{n} مهمة تنظيف لم تعد لك",
    },
    dayAhead: {
      tomorrow: "غدًا: {what}",
      today: "اليوم: {what}",
      on: "{day}: {what}",
      answer: "يُرجى الرد بنعم أو لا.",
    },
    dayCleans: {
      one: "مهمة تنظيف واحدة",
      two: "مهمتا تنظيف",
      few: "{n} مهام تنظيف",
      many: "{n} مهمة تنظيف",
      other: "{n} مهمة تنظيف",
    },
    dayAnswers: {
      one: "مهمة واحدة ما زالت تنتظر ردك.",
      two: "مهمتان ما زالتا تنتظران ردك.",
      few: "{n} مهام ما زالت تنتظر ردك.",
      many: "{n} مهمة ما زالت تنتظر ردك.",
      other: "{n} مهمة ما زالت تنتظر ردك.",
    },
    cleanDay: {
      hello: "مرحبًا {name}، مهام التنظيف يوم {day}:",
      answer: "يُرجى الرد بنعم أو لا هنا:",
      more: "كل التفاصيل هنا:",
    },
    repairGiven: "إصلاح مطلوب منك: {place}",
    topics: {
      bookings: "الحجوزات",
      requests: "الطلبات",
      messages: "الرسائل",
      reviews: "التقييمات",
      money: "المال",
      channels: "القنوات",
      cleaning: "التنظيف",
      ready: "أماكن جاهزة",
      problems: "المشاكل",
      owners: "المالكون",
      my_work: "عملك",
    },
    many: {
      one: "شيء جديد",
      two: "شيئان جديدان",
      few: "{n} أشياء جديدة",
      many: "{n} شيئًا جديدًا",
      other: "{n} شيء جديد",
    },
    more: {
      one: "{first}، وشيء آخر",
      two: "{first}، وشيئان آخران",
      few: "{first}، و{n} أشياء أخرى",
      many: "{first}، و{n} شيئًا آخر",
      other: "{first}، و{n} شيء آخر",
    },
    mail: {
      title: "جديد لم تطّلع عليه",
      lead: "لم تفتح هذه بعد.",
      open: "فتح",
      see: "فتح {product}",
      why: "تصلك هذه الرسالة لأنك لم ترَ هذا بعد في {product}.",
      choose: "اختر ما يصلك",
    },
    test: { title: "يعمل", body: "هكذا ستصل الإشعارات إلى هذا الجهاز." },
  },
};
