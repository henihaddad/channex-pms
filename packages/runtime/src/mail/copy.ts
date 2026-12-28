/**
 * What our mails say, by language. Guests are written to in the five languages the guest
 * guide speaks; the team in the three the console speaks. Someone reads these at the
 * airport, so: what happened, what to do, one button.
 */

export interface GuestCopy {
  linkHint: string;
  confirmationSubject: string;
  confirmationHeading: string;
  confirmationText: string;
  confirmationButton: string;
  confirmationNote: string;
  arrival: string;
  departure: string;
  reference: string;
  total: string;
  paidNow: string;
  abandonedSubject: string;
  abandonedHeading: string;
  abandonedText: string;
  abandonedButton: string;
  abandonedNote: string;
  messageSubject: string;
  messageHeading: string;
  messageButton: string;
  messageNote: string;
  /** The host's own price for one guest (spec 10 §10.5b): sent, changed, about to end. */
  quoteSubject: string;
  quoteText: string;
  quoteChangedSubject: string;
  quoteChangedText: string;
  quoteEndsSubject: string;
  quoteEndsText: string;
  quoteUntil: string;
  quoteButton: string;
  quoteKept: string;
  quoteNotKept: string;
}

export const GUEST: Record<"en" | "fr" | "es" | "pt" | "ar", GuestCopy> = {
  en: {
    linkHint: "If the button does not work, open this address:",
    confirmationSubject: "Your stay at {property} is booked",
    confirmationHeading: "Your stay is booked",
    confirmationText:
      "Thank you, {name}. Your stay at {property} is confirmed. Your guest page has the address, how to get in and everything about the place.",
    confirmationButton: "Open your guest page",
    confirmationNote:
      "The link is yours alone, so keep this email. The attached file adds the stay to your calendar.",
    arrival: "Arrival",
    departure: "Departure",
    reference: "Reference",
    total: "Total",
    paidNow: "Paid now",
    abandonedSubject: "Your booking at {property} is not finished",
    abandonedHeading: "Your booking is not finished yet",
    abandonedText:
      "Hello {name}, you started to book {property} from {arrival}. If you still want those nights, you can pick up where you left off.",
    abandonedButton: "Look at the dates again",
    abandonedNote: "We write about this only once.",
    messageSubject: "Message from {property}",
    messageHeading: "A message about your stay",
    messageButton: "Answer on your guest page",
    messageNote: "Please answer there, so that your reply reaches us straight away.",
    quoteSubject: "Your offer for {property}",
    quoteText: "Hello {name}, thank you for asking. This is our offer for your stay at {property}.",
    quoteChangedSubject: "Your new offer for {property}",
    quoteChangedText:
      "Hello {name}, we have changed our offer for your stay at {property}. This is how it is now.",
    quoteEndsSubject: "Your offer for {property} ends soon",
    quoteEndsText:
      "Hello {name}, our offer for your stay at {property} is good until {until}. If you would like to come, you can book it now.",
    quoteUntil: "Good until",
    quoteButton: "See the offer",
    quoteKept: "We are keeping these dates free for you until then.",
    quoteNotKept: "These dates are not kept free, so somebody else can still book them first.",
  },
  fr: {
    linkHint: "Si le bouton ne fonctionne pas, ouvrez cette adresse :",
    confirmationSubject: "Votre séjour à {property} est réservé",
    confirmationHeading: "Votre séjour est réservé",
    confirmationText:
      "Merci, {name}. Votre séjour à {property} est confirmé. Votre page voyageur contient l’adresse, comment entrer et tout ce qu’il faut savoir sur le logement.",
    confirmationButton: "Ouvrir votre page voyageur",
    confirmationNote:
      "Ce lien n’est qu’à vous : gardez cet e-mail. Le fichier joint ajoute le séjour à votre agenda.",
    arrival: "Arrivée",
    departure: "Départ",
    reference: "Référence",
    total: "Total",
    paidNow: "Payé maintenant",
    abandonedSubject: "Votre réservation à {property} n’est pas terminée",
    abandonedHeading: "Votre réservation n’est pas encore terminée",
    abandonedText:
      "Bonjour {name}, vous avez commencé à réserver {property} à partir du {arrival}. Si ces nuits vous intéressent toujours, vous pouvez reprendre où vous en étiez.",
    abandonedButton: "Revoir les dates",
    abandonedNote: "Nous n’écrivons qu’une seule fois à ce sujet.",
    messageSubject: "Message de {property}",
    messageHeading: "Un message sur votre séjour",
    messageButton: "Répondre sur votre page voyageur",
    messageNote: "Répondez là-bas, pour que votre message nous arrive tout de suite.",
    quoteSubject: "Votre offre pour {property}",
    quoteText:
      "Bonjour {name}, merci de votre demande. Voici notre offre pour votre séjour à {property}.",
    quoteChangedSubject: "Votre nouvelle offre pour {property}",
    quoteChangedText:
      "Bonjour {name}, nous avons modifié notre offre pour votre séjour à {property}. La voici.",
    quoteEndsSubject: "Votre offre pour {property} se termine bientôt",
    quoteEndsText:
      "Bonjour {name}, notre offre pour votre séjour à {property} est valable jusqu’au {until}. Si vous souhaitez venir, vous pouvez réserver dès maintenant.",
    quoteUntil: "Valable jusqu’au",
    quoteButton: "Voir l’offre",
    quoteKept: "Nous gardons ces dates libres pour vous jusque-là.",
    quoteNotKept:
      "Ces dates ne sont pas gardées pour vous : quelqu’un d’autre peut encore les réserver avant.",
  },
  es: {
    linkHint: "Si el botón no funciona, abra esta dirección:",
    confirmationSubject: "Su estancia en {property} está reservada",
    confirmationHeading: "Su estancia está reservada",
    confirmationText:
      "Gracias, {name}. Su estancia en {property} está confirmada. En su página de huésped encontrará la dirección, cómo entrar y todo sobre el alojamiento.",
    confirmationButton: "Abrir su página de huésped",
    confirmationNote:
      "El enlace es solo suyo, así que guarde este correo. El archivo adjunto añade la estancia a su calendario.",
    arrival: "Llegada",
    departure: "Salida",
    reference: "Referencia",
    total: "Total",
    paidNow: "Pagado ahora",
    abandonedSubject: "Su reserva en {property} no está terminada",
    abandonedHeading: "Su reserva aún no está terminada",
    abandonedText:
      "Hola, {name}: empezó a reservar {property} a partir del {arrival}. Si todavía quiere esas noches, puede seguir donde lo dejó.",
    abandonedButton: "Volver a ver las fechas",
    abandonedNote: "Solo escribimos una vez sobre esto.",
    messageSubject: "Mensaje de {property}",
    messageHeading: "Un mensaje sobre su estancia",
    messageButton: "Responder en su página de huésped",
    messageNote: "Responda allí, por favor, para que su mensaje nos llegue enseguida.",
    quoteSubject: "Su oferta para {property}",
    quoteText:
      "Hola, {name}: gracias por su consulta. Esta es nuestra oferta para su estancia en {property}.",
    quoteChangedSubject: "Su nueva oferta para {property}",
    quoteChangedText:
      "Hola, {name}: hemos cambiado nuestra oferta para su estancia en {property}. Así queda ahora.",
    quoteEndsSubject: "Su oferta para {property} termina pronto",
    quoteEndsText:
      "Hola, {name}: nuestra oferta para su estancia en {property} es válida hasta el {until}. Si quiere venir, ya puede reservarla.",
    quoteUntil: "Válida hasta",
    quoteButton: "Ver la oferta",
    quoteKept: "Le guardamos estas fechas hasta entonces.",
    quoteNotKept: "Estas fechas no están guardadas: otra persona puede reservarlas antes.",
  },
  pt: {
    linkHint: "Se o botão não funcionar, abra este endereço:",
    confirmationSubject: "A sua estadia em {property} está reservada",
    confirmationHeading: "A sua estadia está reservada",
    confirmationText:
      "Obrigado, {name}. A sua estadia em {property} está confirmada. Na sua página de hóspede encontra a morada, como entrar e tudo sobre a casa.",
    confirmationButton: "Abrir a sua página de hóspede",
    confirmationNote:
      "A ligação é só sua, por isso guarde este e-mail. O ficheiro em anexo adiciona a estadia ao seu calendário.",
    arrival: "Chegada",
    departure: "Partida",
    reference: "Referência",
    total: "Total",
    paidNow: "Pago agora",
    abandonedSubject: "A sua reserva em {property} não está terminada",
    abandonedHeading: "A sua reserva ainda não está terminada",
    abandonedText:
      "Olá, {name}. Começou a reservar {property} a partir de {arrival}. Se ainda quiser essas noites, pode continuar de onde parou.",
    abandonedButton: "Voltar a ver as datas",
    abandonedNote: "Só escrevemos uma vez sobre isto.",
    messageSubject: "Mensagem de {property}",
    messageHeading: "Uma mensagem sobre a sua estadia",
    messageButton: "Responder na sua página de hóspede",
    messageNote: "Responda lá, por favor, para que a sua mensagem nos chegue logo.",
    quoteSubject: "A sua oferta para {property}",
    quoteText:
      "Olá, {name}. Obrigado pelo seu contacto. Esta é a nossa oferta para a sua estadia em {property}.",
    quoteChangedSubject: "A sua nova oferta para {property}",
    quoteChangedText:
      "Olá, {name}. Alterámos a nossa oferta para a sua estadia em {property}. Fica assim.",
    quoteEndsSubject: "A sua oferta para {property} termina em breve",
    quoteEndsText:
      "Olá, {name}. A nossa oferta para a sua estadia em {property} é válida até {until}. Se quiser vir, já pode reservar.",
    quoteUntil: "Válida até",
    quoteButton: "Ver a oferta",
    quoteKept: "Guardamos estas datas para si até lá.",
    quoteNotKept: "Estas datas não estão guardadas: outra pessoa ainda as pode reservar primeiro.",
  },
  ar: {
    linkHint: "إذا لم يعمل الزر، افتحوا هذا العنوان:",
    confirmationSubject: "تم حجز إقامتكم في {property}",
    confirmationHeading: "تم حجز إقامتكم",
    confirmationText:
      "شكرًا {name}. إقامتكم في {property} مؤكدة. تجدون في صفحة الضيف الخاصة بكم العنوان وطريقة الدخول وكل ما يخص المكان.",
    confirmationButton: "افتحوا صفحة الضيف",
    confirmationNote:
      "هذا الرابط خاص بكم، فاحتفظوا بهذه الرسالة. الملف المرفق يضيف الإقامة إلى تقويمكم.",
    arrival: "الوصول",
    departure: "المغادرة",
    reference: "رقم الحجز",
    total: "المجموع",
    paidNow: "المدفوع الآن",
    abandonedSubject: "حجزكم في {property} لم يكتمل",
    abandonedHeading: "حجزكم لم يكتمل بعد",
    abandonedText:
      "مرحبًا {name}، بدأتم حجز {property} ابتداءً من {arrival}. إذا كنتم ما زلتم ترغبون في هذه الليالي، يمكنكم المتابعة من حيث توقفتم.",
    abandonedButton: "عودوا إلى التواريخ",
    abandonedNote: "لا نكتب بشأن هذا إلا مرة واحدة.",
    messageSubject: "رسالة من {property}",
    messageHeading: "رسالة بخصوص إقامتكم",
    messageButton: "أجيبوا من صفحة الضيف",
    messageNote: "نرجو الرد من هناك حتى تصلنا رسالتكم فورًا.",
    quoteSubject: "عرضكم الخاص للإقامة في {property}",
    quoteText: "مرحبًا {name}، شكرًا على سؤالكم. هذا عرضنا لإقامتكم في {property}.",
    quoteChangedSubject: "عرضكم الجديد للإقامة في {property}",
    quoteChangedText: "مرحبًا {name}، عدّلنا عرضنا لإقامتكم في {property}، وهذا هو الآن.",
    quoteEndsSubject: "عرضكم للإقامة في {property} ينتهي قريبًا",
    quoteEndsText:
      "مرحبًا {name}، عرضنا لإقامتكم في {property} صالح حتى {until}. إذا رغبتم في القدوم فيمكنكم الحجز الآن.",
    quoteUntil: "صالح حتى",
    quoteButton: "عرض التفاصيل",
    quoteKept: "نحتفظ لكم بهذه التواريخ حتى ذلك الحين.",
    quoteNotKept: "هذه التواريخ غير محجوزة لكم، وقد يحجزها شخص آخر قبلكم.",
  },
};

export interface NoticeCopy {
  subject: string;
  text: string;
  button: string;
}

export interface TeamCopy {
  linkHint: string;
  magicSubject: string;
  magicText: string;
  magicButton: string;
  magicNote: string;
  newPasswordSubject: string;
  newPasswordText: string;
  newPasswordButton: string;
  /** What changed about how somebody gets into their account (spec 02 §2.6a). */
  account: Record<
    "password_changed" | "two_step_on" | "two_step_off" | "recovery_codes",
    { subject: string; text: string }
  >;
  accountButton: string;
  accountNote: string;
  inviteSubject: string;
  inviteText: string;
  inviteButton: string;
  statementSubject: string;
  statementText: string;
  /** Nothing is paid out this time: too little to be worth a transfer, or less than nothing. */
  statementKept: string;
  statementOwed: string;
  statementButton: string;
  property: string;
  due: string;
  onNext: string;
  ownerAnswerSubject: string;
  ownerAnswerButton: string;
  ownerAnswerNote: string;
  reportSubject: string;
  reportText: string;
  paymentFailedSubject: string;
  paymentFailedText: string;
  dunningSubject: string;
  dunningText: string;
  suspendedSubject: string;
  suspendedText: string;
  billingButton: string;
  breakGlassSubject: string;
  breakGlassText: string;
  testSubject: string;
  testText: string;
  testMissing: string;
  urgent: string;
  /** Shown under a notice, so nobody wonders why it came to them. */
  why: string;
  /** What a guest can add to a stay, as it reads inside a sentence. */
  extras: Record<string, string>;
  notices: Record<string, NoticeCopy>;
}

export const TEAM: Record<"en" | "fr" | "ar", TeamCopy> = {
  en: {
    linkHint: "If the button does not work, open this address:",
    magicSubject: "Your sign-in link",
    magicText: "Press the button to sign in. The link works once and only for a short time.",
    magicButton: "Sign in",
    magicNote: "If you did not ask for it, ignore this email: nobody can sign in without it.",
    newPasswordSubject: "Choose a new password",
    newPasswordText:
      "Press the button to sign in and choose a new password. The link works once and only for a short time.",
    newPasswordButton: "Choose a new password",
    account: {
      password_changed: {
        subject: "Your password was changed",
        text: "The password of your account was changed just now. Everywhere else you were signed in, you have been signed out.",
      },
      two_step_on: {
        subject: "Two-step sign-in is on",
        text: "From now on we ask for a code from your app after your password. Keep the recovery codes somewhere other than your phone.",
      },
      two_step_off: {
        subject: "Two-step sign-in is off",
        text: "We no longer ask for a code when you sign in.",
      },
      recovery_codes: {
        subject: "You have new recovery codes",
        text: "New recovery codes were made for your account just now. The old ones no longer work.",
      },
    },
    accountButton: "See your account",
    accountNote:
      "If this was not you, choose a new password at once: press “Forgot?” on the sign-in page.",
    inviteSubject: "{org} invites you to their team",
    inviteText: "{org} wants you to work with them on OTAbridge, where they run their properties.",
    inviteButton: "Accept the invitation",
    statementSubject: "Your statement for {period} is ready",
    statementText: "The statement for {property} is attached. It also stays in your portal.",
    statementKept:
      "Nothing is paid out this time: the amount is small and is added to your next statement.",
    statementOwed:
      "More went out than came in, so nothing is paid out this time. The amount comes off your next statement.",
    statementButton: "Read the statement",
    property: "Property",
    due: "Due to you",
    onNext: "On your next statement",
    ownerAnswerSubject: "About your statement for {period}",
    ownerAnswerButton: "Open the statement",
    ownerAnswerNote: "The conversation stands on the statement’s page, where you can write back.",
    reportSubject: "{name}: your scheduled report",
    reportText: "The report “{report}” is attached. It has {rows} rows.",
    paymentFailedSubject: "Your payment did not go through",
    paymentFailedText:
      "We could not collect {amount} {currency} for your subscription. Your calendars and bookings keep syncing while you check the payment method.",
    dunningSubject: "Your payment failed again",
    dunningText:
      "We tried again (attempt {attempt}) and the payment still does not go through. Your calendars and bookings keep syncing for now.",
    suspendedSubject: "Your console is closed until the invoice is paid",
    suspendedText:
      "The invoice is still open, so the console is closed. Your calendars and bookings keep syncing, and nothing is deleted.",
    billingButton: "Check the payment",
    breakGlassSubject: "Our support team opened your account",
    breakGlassText:
      "Someone from support had to open your account without asking first. The reason they gave: {reason}. Everything they do is in your activity log.",
    testSubject: "Test of “{rule}”",
    testText: "This is how the message would read for your next stay:",
    testMissing: "Not known for that stay, so left out: {missing}.",
    urgent: "Urgent",
    why: "You get this because you look after this property.",
    extras: {
      early_check_in: "an early check-in",
      late_check_out: "a late check-out",
      extra_night: "a longer stay",
    },
    notices: {
      extra_requested: {
        subject: "{property}: a guest asks for {what}",
        text: "{detail}. Say yes or no: the guest is told in their own language.",
        button: "Answer the guest",
      },
      extra_agreed: {
        subject: "{property}: a guest booked {what}",
        text: "{detail}. The calendar, the cleaning and the door code already know.",
        button: "See the booking",
      },
      extra_lapsed: {
        subject: "{property}: {what} no longer applies",
        text: "It was agreed for {detail}, and the dates of the stay changed. It is off the bill; offer it again if it still helps the guest.",
        button: "See the booking",
      },
      extra_clash: {
        subject: "{property}: no time to clean on {date}",
        text: "One guest was told they can stay until {leaves}, and the next one expects to come in at {arrives}. Talk to one of them.",
        button: "See the day",
      },
      booking_unmapped: {
        subject: "{property}: a {channel} booking needs a room",
        text: "It is for {from} to {to}, and {channel} did not say which room in a way OTAbridge knows. Until you give it one, those nights stay open for other guests.",
        button: "Give it a room",
      },
      double_booking: {
        subject: "{property}: booked twice from {from} to {to}",
        text: "Two stays want the same nights. The sooner one of them hears about it, the easier it is to put right: the page shows who booked last and which of your other homes are free.",
        button: "See who and what is free",
      },
      calendar_unreadable: {
        subject: "{property}: the {site} calendar cannot be read",
        text: "The nights we know of stay closed. New bookings on {site} do not close nights here until its calendar can be read again.",
        button: "See the calendar",
      },
      guest_reported_problem: {
        subject: "{property}: a guest reports a problem",
        text: "They wrote: “{what}”\nIt is on your maintenance list too, so it will not be forgotten.",
        button: "Open the conversation",
      },
      more_guests: {
        subject: "{property}: {coming} guests instead of {booked}",
        text: "The guests of {reference}, arriving {arrival}, say in their online check-in that {coming} people come. The booking is for {booked}. Check the beds and the price.",
        button: "See the booking",
      },
      clean_declined: {
        subject: "{name} cannot clean {property} on {date}",
        text: "Nobody is down for it now.{why}",
        button: "Give it to someone",
      },
      cleaner_problem: {
        subject: "{property}: {name} found a problem while cleaning",
        text: "“{what}”\nIt is on your maintenance list.",
        button: "Open the clean",
      },
      turnover_escalation: {
        subject: "Nobody is cleaning {property} on {date} yet",
        text: "New guests arrive the same day, and {minutes} minutes are left to clean.",
        button: "Give it to someone",
      },
      owner_stay: {
        subject: "{owner} will stay at {property}",
        text: "They arrive on {from} and leave on {to}. The calendar is already closed for those nights.",
        button: "See the calendar",
      },
      owner_stay_back: {
        subject: "{owner} gives nights at {property} back",
        text: "They had kept {from} to {to} for themselves. The calendar is open again for those nights.",
        button: "See the calendar",
      },
      statement_dispute: {
        subject: "{owner} questions a statement",
        text: "It is the statement for {period}. Their note is on it.",
        button: "Open the statement",
      },
      refund_by_hand: {
        subject: "Give {amount} back to the guest of {property}",
        text: "Booking {reference}, {from} to {to}, was cancelled. This part of what they paid could not be sent back online. Pay it back yourself, then record the refund on the booking.",
        button: "Open the booking",
      },
      payment_received: {
        subject: "{amount} received for {property}",
        text: "The guest of booking {reference}, {from} to {to}, paid by your link. It is on the bill already.",
        button: "Open the booking",
      },
      payment_unpaid: {
        subject: "{amount} for {property} is still not paid",
        text: "The guest of booking {reference}, {from} to {to}, has a payment link and has not paid by it. A word from you helps now. If they pay another way, record it on the booking.",
        button: "Open the booking",
      },
      quote_accepted: {
        subject: "{amount} booked: your quote for {property} was accepted",
        text: "The guest took your quote for {from} to {to}. It is booking {reference} now, with the price you gave.",
        button: "Open the booking",
      },
      paid_too_late: {
        subject: "{amount} paid for {property}, but the dates are gone",
        text: "A guest paid for {from} to {to} after their time was up, and those nights are taken by now. No booking was made. Give the money back in your payment service, where the payment is {reference}, or offer another home.",
        button: "Open Financials",
      },
      payment_by_hand: {
        subject: "Collect {amount} for {property}",
        text: "This payment of booking {reference}, {from} to {to}, is due and could not be collected online: {detail}. Collect it another way, then record it on the booking.",
        button: "Open the booking",
      },
      payout_failed: {
        subject: "{amount} did not reach {owner}",
        text: "The payout for {period} failed: {detail}. The statement is still open, so you can start the payout again.",
        button: "Open the statement",
      },
      repair_given: {
        subject: "{property}: a repair for you",
        text: "“{what}”\nThe list says when the home is empty and where it is.",
        button: "See the repair",
      },
      problem_reported: {
        subject: "{name} reports a problem at {property}",
        text: "“{what}”\nNobody has it yet.",
        button: "Give it to somebody",
      },
      owner_issue: {
        subject: "{owner} reports a problem at {property}",
        text: "It is on your maintenance list.",
        button: "See the list",
      },
    },
  },
  fr: {
    linkHint: "Si le bouton ne fonctionne pas, ouvrez cette adresse :",
    magicSubject: "Votre lien de connexion",
    magicText:
      "Appuyez sur le bouton pour vous connecter. Le lien ne marche qu’une fois et pendant peu de temps.",
    magicButton: "Se connecter",
    magicNote:
      "Si vous ne l’avez pas demandé, ignorez cet e-mail : personne ne peut se connecter sans lui.",
    newPasswordSubject: "Choisissez un nouveau mot de passe",
    newPasswordText:
      "Appuyez sur le bouton pour vous connecter et choisir un nouveau mot de passe. Le lien ne sert qu’une fois et pendant peu de temps.",
    newPasswordButton: "Choisir un nouveau mot de passe",
    account: {
      password_changed: {
        subject: "Votre mot de passe a été changé",
        text: "Le mot de passe de votre compte vient d’être changé. Partout ailleurs, votre compte a été déconnecté.",
      },
      two_step_on: {
        subject: "La connexion en deux étapes est activée",
        text: "Désormais, nous demandons un code de votre application après votre mot de passe. Gardez les codes de secours ailleurs que sur votre téléphone.",
      },
      two_step_off: {
        subject: "La connexion en deux étapes est désactivée",
        text: "Nous ne demandons plus de code à la connexion.",
      },
      recovery_codes: {
        subject: "Vous avez de nouveaux codes de secours",
        text: "De nouveaux codes de secours viennent d’être créés pour votre compte. Les anciens ne fonctionnent plus.",
      },
    },
    accountButton: "Voir votre compte",
    accountNote:
      "Si ce n’était pas vous, choisissez tout de suite un nouveau mot de passe : « Oublié ? » sur la page de connexion.",
    inviteSubject: "{org} vous invite dans son équipe",
    inviteText: "{org} souhaite travailler avec vous sur OTAbridge, où se gèrent ses logements.",
    inviteButton: "Accepter l’invitation",
    statementSubject: "Votre relevé de {period} est prêt",
    statementText:
      "Le relevé de {property} est joint à ce message. Il reste aussi dans votre espace.",
    statementKept:
      "Rien n’est versé cette fois : le montant est faible et s’ajoute à votre prochain relevé.",
    statementOwed:
      "Les dépenses dépassent les recettes, donc rien n’est versé cette fois. Le montant est déduit de votre prochain relevé.",
    statementButton: "Lire le relevé",
    property: "Logement",
    due: "À vous verser",
    onNext: "Sur votre prochain relevé",
    ownerAnswerSubject: "À propos de votre relevé de {period}",
    ownerAnswerButton: "Ouvrir le relevé",
    ownerAnswerNote: "L’échange se trouve sur la page du relevé, où vous pouvez répondre.",
    reportSubject: "{name} : votre rapport programmé",
    reportText: "Le rapport « {report} » est en pièce jointe. Il compte {rows} lignes.",
    paymentFailedSubject: "Votre paiement n’est pas passé",
    paymentFailedText:
      "Nous n’avons pas pu prélever {amount} {currency} pour votre abonnement. Vos calendriers et vos réservations continuent de se synchroniser pendant que vous vérifiez le moyen de paiement.",
    dunningSubject: "Votre paiement a de nouveau échoué",
    dunningText:
      "Nous avons réessayé (tentative {attempt}) et le paiement ne passe toujours pas. Vos calendriers et vos réservations continuent de se synchroniser pour l’instant.",
    suspendedSubject: "Votre console est fermée jusqu’au paiement de la facture",
    suspendedText:
      "La facture est toujours ouverte, la console est donc fermée. Vos calendriers et vos réservations continuent de se synchroniser, et rien n’est supprimé.",
    billingButton: "Vérifier le paiement",
    breakGlassSubject: "Notre support a ouvert votre compte",
    breakGlassText:
      "Une personne du support a dû ouvrir votre compte sans demander avant. La raison donnée : {reason}. Tout ce qu’elle fait figure dans votre journal d’activité.",
    testSubject: "Test de « {rule} »",
    testText: "Voici ce que dirait le message pour votre prochain séjour :",
    testMissing: "Inconnu pour ce séjour, donc laissé de côté : {missing}.",
    urgent: "Urgent",
    why: "Vous recevez ceci parce que vous vous occupez de ce logement.",
    extras: {
      early_check_in: "une arrivée anticipée",
      late_check_out: "un départ tardif",
      extra_night: "un séjour plus long",
    },
    notices: {
      extra_requested: {
        subject: "{property} : un voyageur demande {what}",
        text: "{detail}. Répondez oui ou non : le voyageur est prévenu dans sa langue.",
        button: "Répondre au voyageur",
      },
      extra_agreed: {
        subject: "{property} : un voyageur a réservé {what}",
        text: "{detail}. Le calendrier, le ménage et le code de la porte sont déjà à jour.",
        button: "Voir la réservation",
      },
      extra_lapsed: {
        subject: "{property} : {what} ne s’applique plus",
        text: "C’était convenu pour {detail}, et les dates du séjour ont changé. C’est retiré de la facture ; proposez-le à nouveau si cela est encore utile.",
        button: "Voir la réservation",
      },
      extra_clash: {
        subject: "{property} : pas le temps de faire le ménage le {date}",
        text: "Un voyageur peut rester jusqu’à {leaves}, et le suivant compte entrer à {arrives}. Parlez à l’un des deux.",
        button: "Voir la journée",
      },
      booking_unmapped: {
        subject: "{property} : une réservation {channel} attend une chambre",
        text: "Elle va du {from} au {to}, et {channel} n’a pas nommé la chambre d’une façon qu’OTAbridge connaît. Tant qu’elle n’en a pas, ces nuits restent ouvertes à d’autres voyageurs.",
        button: "Lui donner une chambre",
      },
      double_booking: {
        subject: "{property} : réservé deux fois du {from} au {to}",
        text: "Deux séjours veulent les mêmes nuits. Plus tôt l’un des deux est prévenu, plus c’est facile à régler : la page montre qui a réservé en dernier et lesquels de vos autres logements sont libres.",
        button: "Voir qui, et ce qui est libre",
      },
      calendar_unreadable: {
        subject: "{property} : le calendrier {site} est illisible",
        text: "Les nuits que nous connaissons restent fermées. Les nouvelles réservations sur {site} ne ferment plus de nuits ici tant que son calendrier est illisible.",
        button: "Voir le calendrier",
      },
      guest_reported_problem: {
        subject: "{property} : un voyageur signale un problème",
        text: "Il a écrit : « {what} »\nC’est aussi dans votre liste de maintenance, rien ne sera oublié.",
        button: "Ouvrir la conversation",
      },
      more_guests: {
        subject: "{property} : {coming} voyageurs au lieu de {booked}",
        text: "Les voyageurs de {reference}, qui arrivent le {arrival}, indiquent dans leur enregistrement en ligne qu’ils seront {coming}. La réservation est pour {booked}. Vérifiez les lits et le prix.",
        button: "Voir la réservation",
      },
      clean_declined: {
        subject: "{name} ne peut pas faire le ménage de {property} le {date}",
        text: "Personne n’est prévu pour l’instant.{why}",
        button: "Le confier à quelqu’un",
      },
      cleaner_problem: {
        subject: "{property} : {name} a trouvé un problème pendant le ménage",
        text: "« {what} »\nC’est dans votre liste de maintenance.",
        button: "Ouvrir le ménage",
      },
      turnover_escalation: {
        subject: "Personne pour le ménage de {property} le {date}",
        text: "De nouveaux voyageurs arrivent le même jour, et il reste {minutes} minutes pour nettoyer.",
        button: "Confier la tâche",
      },
      owner_stay: {
        subject: "{owner} séjournera à {property}",
        text: "Arrivée le {from}, départ le {to}. Le calendrier est déjà fermé pour ces nuits.",
        button: "Voir le calendrier",
      },
      owner_stay_back: {
        subject: "{owner} rend des nuits à {property}",
        text: "Le séjour prévu du {from} au {to} n’aura pas lieu. Le calendrier est rouvert pour ces nuits.",
        button: "Voir le calendrier",
      },
      statement_dispute: {
        subject: "{owner} conteste un relevé",
        text: "Il s’agit du relevé de {period}. Sa remarque y figure.",
        button: "Ouvrir le relevé",
      },
      refund_by_hand: {
        subject: "{amount} à rendre au voyageur de {property}",
        text: "La réservation {reference}, du {from} au {to}, a été annulée. Cette part de ce qui a été payé n’a pas pu être renvoyée en ligne. Remboursez-la vous-même, puis notez-le sur la réservation.",
        button: "Ouvrir la réservation",
      },
      payment_received: {
        subject: "{amount} reçus pour {property}",
        text: "Le voyageur de la réservation {reference}, du {from} au {to}, a payé avec votre lien. Le paiement est déjà sur la facture.",
        button: "Ouvrir la réservation",
      },
      payment_unpaid: {
        subject: "{amount} pour {property} : toujours impayé",
        text: "Le voyageur de la réservation {reference}, du {from} au {to}, a reçu un lien de paiement et n’a pas encore payé. Un mot de votre part peut aider. S’il paie autrement, notez-le sur la réservation.",
        button: "Ouvrir la réservation",
      },
      quote_accepted: {
        subject: "{amount} réservés : votre devis pour {property} est accepté",
        text: "Le voyageur a accepté votre devis du {from} au {to}. C’est maintenant la réservation {reference}, au prix que vous avez donné.",
        button: "Ouvrir la réservation",
      },
      paid_too_late: {
        subject: "{amount} payés pour {property}, mais les dates sont prises",
        text: "Un voyageur a payé pour le {from} au {to} une fois son délai passé, et ces nuits sont prises entre-temps. Aucune réservation n’a été faite. Remboursez-le dans votre service de paiement, où le paiement porte la référence {reference}, ou proposez un autre logement.",
        button: "Ouvrir Finances",
      },
      payment_by_hand: {
        subject: "{amount} à encaisser pour {property}",
        text: "Ce paiement de la réservation {reference}, du {from} au {to}, est dû et n’a pas pu être encaissé en ligne : {detail}. Encaissez-le autrement, puis notez-le sur la réservation.",
        button: "Ouvrir la réservation",
      },
      payout_failed: {
        subject: "{amount} : le versement à {owner} a échoué",
        text: "Il s’agit du versement de {period}. Motif donné : {detail}. Le relevé reste à payer : vous pouvez relancer le versement.",
        button: "Ouvrir le relevé",
      },
      repair_given: {
        subject: "{property} : une réparation pour vous",
        text: "« {what} »\nLa liste indique quand le logement est vide et où il se trouve.",
        button: "Voir la réparation",
      },
      problem_reported: {
        subject: "{name} signale un problème à {property}",
        text: "« {what} »\nPersonne ne s’en occupe encore.",
        button: "Le confier à quelqu’un",
      },
      owner_issue: {
        subject: "{owner} signale un problème à {property}",
        text: "C’est dans votre liste de maintenance.",
        button: "Voir la liste",
      },
    },
  },
  ar: {
    linkHint: "إذا لم يعمل الزر، افتحوا هذا العنوان:",
    magicSubject: "رابط الدخول الخاص بكم",
    magicText: "اضغطوا على الزر للدخول. يعمل الرابط مرة واحدة ولمدة قصيرة فقط.",
    magicButton: "الدخول",
    magicNote: "إذا لم تطلبوه، تجاهلوا هذه الرسالة: لا أحد يستطيع الدخول من دونها.",
    newPasswordSubject: "اختاروا كلمة مرور جديدة",
    newPasswordText:
      "اضغطوا على الزر للدخول واختيار كلمة مرور جديدة. يعمل الرابط مرة واحدة ولمدة قصيرة فقط.",
    newPasswordButton: "اختيار كلمة مرور جديدة",
    account: {
      password_changed: {
        subject: "تم تغيير كلمة المرور الخاصة بكم",
        text: "تم للتو تغيير كلمة مرور حسابكم، وسُجّل خروجكم من كل مكان آخر.",
      },
      two_step_on: {
        subject: "تم تفعيل الدخول بخطوتين",
        text: "من الآن نطلب رمزًا من تطبيقكم بعد كلمة المرور. احتفظوا برموز الاسترداد في مكان غير هاتفكم.",
      },
      two_step_off: {
        subject: "تم إيقاف الدخول بخطوتين",
        text: "لم نعد نطلب رمزًا عند الدخول.",
      },
      recovery_codes: {
        subject: "لديكم رموز استرداد جديدة",
        text: "أُنشئت للتو رموز استرداد جديدة لحسابكم، ولم تعد الرموز القديمة صالحة.",
      },
    },
    accountButton: "عرض حسابكم",
    accountNote:
      "إن لم تكونوا أنتم من فعل ذلك، فاختاروا فورًا كلمة مرور جديدة عبر «نسيت؟» في صفحة الدخول.",
    inviteSubject: "{org} تدعوكم إلى فريقها",
    inviteText: "تودّ {org} أن تعملوا معها على OTAbridge، حيث تدير عقاراتها.",
    inviteButton: "قبول الدعوة",
    statementSubject: "كشف حسابكم لشهر {period} جاهز",
    statementText: "كشف حساب {property} مرفق بهذه الرسالة، ويبقى أيضًا في بوابتكم.",
    statementKept: "لا يُدفع شيء هذه المرة: المبلغ صغير ويُضاف إلى كشفكم القادم.",
    statementOwed:
      "المصروفات أكبر من الإيرادات، لذلك لا يُدفع شيء هذه المرة، ويُخصم المبلغ من كشفكم القادم.",
    statementButton: "قراءة الكشف",
    property: "العقار",
    due: "المستحق لكم",
    onNext: "في كشفكم القادم",
    ownerAnswerSubject: "بخصوص كشف حسابكم لشهر {period}",
    ownerAnswerButton: "فتح الكشف",
    ownerAnswerNote: "تجدون المحادثة في صفحة الكشف، ويمكنكم الرد من هناك.",
    reportSubject: "{name}: تقريركم المجدول",
    reportText: "التقرير «{report}» مرفق، وفيه {rows} سطرًا.",
    paymentFailedSubject: "لم تتم عملية الدفع",
    paymentFailedText:
      "لم نتمكن من تحصيل {amount} {currency} لاشتراككم. تستمر مزامنة تقاويمكم وحجوزاتكم ريثما تتحققون من وسيلة الدفع.",
    dunningSubject: "فشل الدفع مرة أخرى",
    dunningText:
      "حاولنا مجددًا (المحاولة {attempt}) وما زال الدفع لا يتم. تستمر مزامنة تقاويمكم وحجوزاتكم في الوقت الحالي.",
    suspendedSubject: "لوحة التحكم مغلقة حتى دفع الفاتورة",
    suspendedText:
      "ما زالت الفاتورة غير مدفوعة، لذلك أُغلقت لوحة التحكم. تستمر مزامنة تقاويمكم وحجوزاتكم، ولا يُحذف أي شيء.",
    billingButton: "التحقق من الدفع",
    breakGlassSubject: "فتح فريق الدعم حسابكم",
    breakGlassText:
      "اضطر أحد أفراد الدعم إلى فتح حسابكم دون طلب مسبق. السبب المذكور: {reason}. كل ما يقوم به مسجل في سجل النشاط.",
    testSubject: "تجربة «{rule}»",
    testText: "هكذا ستبدو الرسالة لإقامتكم القادمة:",
    testMissing: "غير معروف لهذه الإقامة، لذلك تُرك: {missing}.",
    urgent: "عاجل",
    why: "تصلكم هذه الرسالة لأنكم تهتمون بهذا العقار.",
    extras: {
      early_check_in: "دخولًا مبكرًا",
      late_check_out: "خروجًا متأخرًا",
      extra_night: "إقامة أطول",
    },
    notices: {
      extra_requested: {
        subject: "{property}: ضيف يطلب {what}",
        text: "{detail}. أجيبوا بنعم أو لا، وسيصل الجواب إلى الضيف بلغته.",
        button: "الرد على الضيف",
      },
      extra_agreed: {
        subject: "{property}: ضيف حجز {what}",
        text: "{detail}. تم تحديث التقويم والتنظيف ورمز الباب.",
        button: "عرض الحجز",
      },
      extra_lapsed: {
        subject: "{property}: ما اتُّفق عليه لم يعد ساريًا ({what})",
        text: "كان الاتفاق على {detail}، ثم تغيّرت تواريخ الإقامة. حُذف من الفاتورة، ويمكنكم عرضه من جديد إن كان لا يزال يفيد الضيف.",
        button: "عرض الحجز",
      },
      extra_clash: {
        subject: "{property}: لا وقت للتنظيف يوم {date}",
        text: "قيل لضيف إنه يستطيع البقاء حتى {leaves}، والضيف التالي ينتظر الدخول عند {arrives}. تحدثوا مع أحدهما.",
        button: "عرض اليوم",
      },
      booking_unmapped: {
        subject: "{property}: حجز من {channel} يحتاج إلى غرفة",
        text: "الحجز من {from} إلى {to}، ولم يذكر {channel} الغرفة بطريقة يعرفها OTAbridge. تبقى هذه الليالي متاحة لضيوف آخرين إلى أن تعطوه غرفة.",
        button: "إعطاؤه غرفة",
      },
      double_booking: {
        subject: "{property}: حجزان لنفس الليالي من {from} إلى {to}",
        text: "إقامتان تريدان الليالي نفسها. كلما عرف أحد الضيفين مبكرًا كان الحل أسهل: تعرض الصفحة من حجز أخيرًا وأي من وحداتكم الأخرى متاح.",
        button: "عرض الحجزين والوحدات المتاحة",
      },
      calendar_unreadable: {
        subject: "{property}: تعذّرت قراءة تقويم {site}",
        text: "تبقى الليالي التي نعرفها مغلقة. لن تُغلق الحجوزات الجديدة على {site} أي ليالٍ هنا إلى أن يمكن قراءة تقويمه من جديد.",
        button: "عرض التقويم",
      },
      guest_reported_problem: {
        subject: "{property}: ضيف يبلّغ عن مشكلة",
        text: "كتب الضيف: «{what}»\nوهي أيضًا في قائمة الصيانة، فلن تُنسى.",
        button: "فتح المحادثة",
      },
      more_guests: {
        subject: "{property}: عدد الضيوف {coming} بدلًا من {booked}",
        text: "يقول ضيوف الحجز {reference}، القادمون في {arrival}، في تسجيل الوصول عبر الإنترنت إن عددهم {coming}. الحجز لعدد {booked}. تحقّقوا من الأسرّة والسعر.",
        button: "عرض الحجز",
      },
      clean_declined: {
        subject: "يتعذّر على {name} تنظيف {property} يوم {date}",
        text: "لا أحد مكلّف بهذه المهمة الآن.{why}",
        button: "تكليف شخص آخر",
      },
      cleaner_problem: {
        subject: "{property}: وجد {name} مشكلة أثناء التنظيف",
        text: "«{what}»\nوهي في قائمة الصيانة لديكم.",
        button: "فتح مهمة التنظيف",
      },
      turnover_escalation: {
        subject: "لا أحد لتنظيف {property} يوم {date} بعد",
        text: "يصل ضيوف جدد في اليوم نفسه، وبقيت {minutes} دقيقة للتنظيف.",
        button: "إسناد المهمة",
      },
      owner_stay: {
        subject: "{owner} سيقيم في {property}",
        text: "الوصول {from} والمغادرة {to}. التقويم مغلق بالفعل لهذه الليالي.",
        button: "عرض التقويم",
      },
      owner_stay_back: {
        subject: "{owner} يعيد ليالي في {property}",
        text: "كانت الإقامة من {from} إلى {to}. التقويم مفتوح من جديد لهذه الليالي.",
        button: "عرض التقويم",
      },
      statement_dispute: {
        subject: "{owner} يعترض على كشف حساب",
        text: "يتعلق الأمر بكشف {period}، وملاحظته مكتوبة عليه.",
        button: "فتح الكشف",
      },
      refund_by_hand: {
        subject: "أعيدوا {amount} إلى ضيف {property}",
        text: "أُلغي الحجز {reference}، من {from} إلى {to}. تعذّر إرسال هذا الجزء من المبلغ المدفوع عبر الإنترنت. أعيدوه بأنفسكم، ثم سجّلوا ذلك على الحجز.",
        button: "فتح الحجز",
      },
      payment_received: {
        subject: "وصل مبلغ {amount} عن {property}",
        text: "دفع ضيف الحجز {reference}، من {from} إلى {to}، عبر الرابط الذي أرسلتموه. المبلغ مسجّل في الحساب.",
        button: "فتح الحجز",
      },
      payment_unpaid: {
        subject: "لم يُدفع بعد مبلغ {amount} عن {property}",
        text: "لدى ضيف الحجز {reference}، من {from} إلى {to}، رابط للدفع ولم يدفع به بعد. قد تفيد كلمة منكم الآن. وإذا دفع بطريقة أخرى فسجّلوا ذلك على الحجز.",
        button: "فتح الحجز",
      },
      quote_accepted: {
        subject: "حجز بقيمة {amount}: قُبل عرض السعر الخاص بكم في {property}",
        text: "قبل الضيف عرض السعر من {from} إلى {to}. وأصبح الحجز {reference} بالسعر الذي حددتموه.",
        button: "فتح الحجز",
      },
      paid_too_late: {
        subject: "دُفع مبلغ {amount} عن {property} لكن التواريخ لم تعد متاحة",
        text: "دفع ضيف عن الفترة من {from} إلى {to} بعد انتهاء المهلة، وقد حُجزت هذه الليالي في الأثناء. لم يُنشأ أي حجز. أعيدوا المبلغ من خدمة الدفع لديكم، ومرجع الدفعة هو {reference}، أو اعرضوا سكنًا آخر.",
        button: "فتح المالية",
      },
      payment_by_hand: {
        subject: "حصّلوا {amount} عن {property}",
        text: "حان موعد هذه الدفعة من الحجز {reference}، من {from} إلى {to}، وتعذّر تحصيلها عبر الإنترنت: {detail}. حصّلوها بطريقة أخرى ثم سجّلوها على الحجز.",
        button: "فتح الحجز",
      },
      payout_failed: {
        subject: "لم يصل مبلغ {amount} إلى {owner}",
        text: "يتعلق الأمر بدفعة {period}. السبب المذكور: {detail}. ما زال الكشف غير مدفوع، ويمكنكم بدء الدفعة من جديد.",
        button: "فتح الكشف",
      },
      repair_given: {
        subject: "{property}: إصلاح مسند إليكم",
        text: "«{what}»\nتبيّن القائمة متى يكون العقار خاليًا وأين يقع.",
        button: "عرض الإصلاح",
      },
      problem_reported: {
        subject: "{name} يبلّغ عن مشكلة في {property}",
        text: "«{what}»\nلم يتولّها أحد بعد.",
        button: "تكليف شخص بها",
      },
      owner_issue: {
        subject: "{owner} يبلّغ عن مشكلة في {property}",
        text: "وهي في قائمة الصيانة.",
        button: "عرض القائمة",
      },
    },
  },
};
