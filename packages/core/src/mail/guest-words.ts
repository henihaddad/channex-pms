import type { GuestLanguage } from "./types.js";

/**
 * What the letters to guests say, in the eight languages the inbox answers in (spec 09 §9.2a). The
 * same form of address as there: "vous", "usted", "Sie", "u", "voi" and the polite plural in Arabic.
 * Short, and never more than the booking supports.
 */

interface Said {
  subject: string;
  title: string;
  lead: string;
}

export interface GuestWords {
  hello: string;
  helloAnyone: string;
  regards: string;
  nights: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
  label: {
    checkIn: string;
    checkOut: string;
    from: string;
    until: string;
    stay: string;
    address: string;
    reference: string;
    total: string;
    paid: string;
    payBy: string;
    cardOn: string;
    onSite: string;
    fee: string;
    back: string;
    next: string;
  };
  booked: Said;
  changed: Said;
  page: { button: string; what: string; calendar: string };
  cancelled: Said & { back: string };
  received: Said;
  /** `ways`: over the host's own words, where nobody can pay by card. */
  due: Said & { button: string; how: string; ways: string };
  /** The card they left is charged in a few days: `named` where we know which one it is. */
  soon: Said & { card: string; named: string; button: string; how: string };
  reminder: Said;
  declined: Said;
  abandoned: Said & { button: string; why: string };
  /**
   * A payment that came when there was no use for it any more. `gone`: the room was somebody
   * else's by then. `sent` or `byHand`: how the money gets back to them.
   */
  returned: Record<
    "subject" | "title" | "gone" | "twice" | "sent" | "byHand" | "button" | "why",
    string
  >;
  /** The damage deposit: asked for, left, given back, or kept in part (spec 08 §8.9b). */
  deposit: {
    label: string;
    value: string;
    /** By how it is taken: blocked on a card, charged, or handed over. */
    due: Record<
      "subject" | "again" | "title" | "hold" | "charge" | "hand" | "refused" | "button" | "how",
      string
    >;
    held: Record<"subject" | "title" | "hold" | "charge", string>;
    back: Record<"subject" | "title" | "hold" | "charge", string>;
    kept: Record<"subject" | "title" | "lead" | "hold" | "charge" | "hand", string>;
  };
  message: { subject: string; title: string; button: string };
  why: string;
  answer: string;
  noAnswer: string;
}

export const GUEST_WORDS: Record<GuestLanguage, GuestWords> = {
  en: {
    hello: "Hi {name},",
    helloAnyone: "Hello,",
    regards: "Kind regards,",
    nights: { one: "{n} night", other: "{n} nights" },
    label: {
      checkIn: "Check-in",
      checkOut: "Check-out",
      from: "from {time}",
      until: "until {time}",
      stay: "Stay",
      address: "Address",
      reference: "Booking number",
      total: "Total, taxes and fees included",
      paid: "Already paid",
      payBy: "To pay by {date}",
      cardOn: "From your card on {date}",
      onSite: "To pay at the place",
      fee: "Cancellation fee",
      back: "Coming back to you",
      next: "Next payment, {date}",
    },
    booked: {
      subject: "You are booked: {place}, {dates}",
      title: "Your stay is booked",
      lead: "We look forward to welcoming you. Here is your booking at a glance.",
    },
    changed: {
      subject: "Your new dates: {place}, {dates}",
      title: "Your stay has new dates",
      lead: "Your booking has changed. This email replaces the one we sent you before.",
    },
    page: {
      button: "Open your booking page",
      what: "There you can tell us when you arrive, write to us and pay. You also find the guide to the place there, and your door code when it is time.",
      calendar: "The attached file puts your stay in your calendar.",
    },
    cancelled: {
      subject: "Booking cancelled: {place}, {dates}",
      title: "Your booking is cancelled",
      lead: "Your stay at {place}, {dates}, is cancelled. We hope to welcome you another time.",
      back: "The money goes back the way you paid. Your bank may need a few days to show it.",
    },
    received: {
      subject: "We received {amount} for {place}",
      title: "Thank you for your payment",
      lead: "We received {amount} for your stay at {place}, {dates}.",
    },
    due: {
      subject: "{amount} to pay for your stay at {place}",
      title: "{amount} to pay by {date}",
      lead: "This is for your stay at {place}, {dates}.",
      button: "Pay {amount}",
      how: "You pay by card on a secure page. It takes a minute and needs no account.",
      ways: "How to pay",
    },
    soon: {
      subject: "Your card is charged on {date}: {amount} for {place}",
      title: "Your card is charged on {date}",
      lead: "On {date} we take {amount} {from} for your stay at {place}, {dates}. You do not need to do anything.",
      card: "from the card you left with us",
      named: "from your card, {card},",
      button: "Pay another way",
      how: "Would you rather pay now, or with another card? You can do that on that page.",
    },
    reminder: {
      subject: "Reminder: {amount} to pay for your stay at {place}",
      title: "Your payment of {amount} is still open",
      lead: "We have not received the payment for your stay at {place}, {dates}. If you have just paid, please ignore this message.",
    },
    declined: {
      subject: "Your card was refused: {amount} for {place}",
      title: "Your card was refused",
      lead: "We tried to take {amount} for your stay at {place}, {dates}, and your bank refused it. Please pay with the link below, with the same card or another one.",
    },
    abandoned: {
      subject: "Your dates at {place}",
      title: "Still thinking about {place}?",
      lead: "You started a booking from {date} and did not finish it. Nothing is reserved yet, so if you still want to come, you can carry on from here.",
      button: "Back to your dates",
      why: "You get this one email because you began a booking with {brand} and agreed to be written to about it.",
    },
    returned: {
      subject: "Your payment of {amount} is coming back to you",
      title: "Your payment is coming back to you",
      gone: "Your payment for {place}, {dates}, reached us after the room had gone to somebody else. We are sorry: nothing is booked for you there, and you owe nothing.",
      twice:
        "Your stay at {place}, {dates}, was paid for twice. Your booking stands as it is, and the second payment goes back to you.",
      sent: "We have sent {amount} back to the card you paid with. Banks often need five to ten days to show it.",
      byHand:
        "We are arranging for {amount} to be sent back to you, and will write if we need anything from you for it.",
      button: "Look for other dates",
      why: "You get this email because you paid {brand} for a stay at {place}.",
    },
    deposit: {
      label: "Damage deposit, from {date}",
      value: "{amount}, given back after your stay",
      due: {
        subject: "Deposit for your stay at {place}: {amount}",
        again: "Reminder: deposit for your stay at {place}, {amount}",
        title: "A deposit of {amount} before you arrive",
        hold: "For your stay at {place}, {dates}, we ask for a deposit against damage. The amount is only blocked on your card, not taken. If nothing is broken we let it go by {day}.",
        charge:
          "For your stay at {place}, {dates}, we ask for a deposit against damage. The amount is taken from your card and, if nothing is broken, goes back to it by {day}.",
        hand: "For your stay at {place}, {dates}, we ask for a deposit of {amount} against damage. You get it back after your stay.",
        refused:
          "Your bank refused the deposit on the card you left with us. Please use another card, or try the same one again.",
        button: "Leave the deposit",
        how: "You enter your card on a secure page. It takes a minute and needs no account.",
      },
      held: {
        subject: "Your deposit for {place}: {amount}",
        title: "Thank you for your deposit",
        hold: "{amount} is blocked on your card for your stay at {place}, {dates}. Nothing was taken. If nothing is broken we let it go by {day}.",
        charge:
          "We received your deposit of {amount} for your stay at {place}, {dates}. If nothing is broken it goes back to your card by {day}.",
      },
      back: {
        subject: "Your deposit for {place} is yours again",
        title: "Your deposit is yours again",
        hold: "We have let go of the {amount} blocked on your card for your stay at {place}, {dates}. Nothing was taken.",
        charge:
          "We have sent your deposit of {amount} for your stay at {place}, {dates}, back to your card. Banks often need five to ten days to show it.",
      },
      kept: {
        subject: "About your deposit for {place}",
        title: "We kept {kept} of your deposit",
        lead: "After your stay at {place}, {dates}, we kept {kept} of your deposit of {amount}. This is why:",
        hold: "The rest, {rest}, is free again on your card.",
        charge:
          "The rest, {rest}, is on its way back to your card. Banks often need five to ten days to show it.",
        hand: "You get the rest, {rest}, back from us.",
      },
    },
    message: {
      subject: "Message about your stay at {place}",
      title: "A message from {brand}",
      button: "Write back",
    },
    why: "You get this email because you booked {place} with {brand}.",
    answer: "You can answer this email directly.",
    noAnswer: "Nobody reads answers to this email. Write to us on your booking page instead.",
  },
  fr: {
    hello: "Bonjour {name},",
    helloAnyone: "Bonjour,",
    regards: "Cordialement,",
    nights: { one: "{n} nuit", other: "{n} nuits" },
    label: {
      checkIn: "Arrivée",
      checkOut: "Départ",
      from: "à partir de {time}",
      until: "jusqu'à {time}",
      stay: "Séjour",
      address: "Adresse",
      reference: "Numéro de réservation",
      total: "Total, taxes et frais compris",
      paid: "Déjà payé",
      payBy: "À payer au plus tard le {date}",
      cardOn: "Prélevé sur votre carte le {date}",
      onSite: "À payer sur place",
      fee: "Frais d'annulation",
      back: "Remboursement",
      next: "Prochain paiement, le {date}",
    },
    booked: {
      subject: "C'est réservé : {place}, {dates}",
      title: "Votre séjour est réservé",
      lead: "Nous avons hâte de vous accueillir. Voici votre réservation en un coup d'œil.",
    },
    changed: {
      subject: "Vos nouvelles dates : {place}, {dates}",
      title: "Votre séjour a de nouvelles dates",
      lead: "Votre réservation a changé. Cet e-mail remplace celui que nous vous avions envoyé.",
    },
    page: {
      button: "Ouvrir votre page de réservation",
      what: "Vous pouvez y indiquer votre heure d'arrivée, nous écrire et payer. Vous y trouverez aussi le guide du logement et, le moment venu, le code de la porte.",
      calendar: "Le fichier joint ajoute votre séjour à votre agenda.",
    },
    cancelled: {
      subject: "Réservation annulée : {place}, {dates}",
      title: "Votre réservation est annulée",
      lead: "Votre séjour à {place}, {dates}, est annulé. Nous espérons vous accueillir une autre fois.",
      back: "L'argent revient par le moyen de paiement que vous avez utilisé. Votre banque peut mettre quelques jours à l'afficher.",
    },
    received: {
      subject: "Nous avons reçu {amount} pour {place}",
      title: "Merci pour votre paiement",
      lead: "Nous avons bien reçu {amount} pour votre séjour à {place}, {dates}.",
    },
    due: {
      subject: "{amount} à payer pour votre séjour à {place}",
      title: "{amount} à payer au plus tard le {date}",
      lead: "Ce montant concerne votre séjour à {place}, {dates}.",
      button: "Payer {amount}",
      how: "Vous payez par carte sur une page sécurisée. Cela prend une minute, sans créer de compte.",
      ways: "Comment payer",
    },
    soon: {
      subject: "Prélèvement sur votre carte le {date} : {amount} pour {place}",
      title: "Votre carte sera débitée le {date}",
      lead: "Le {date}, nous prélèverons {amount} {from} pour votre séjour à {place}, {dates}. Vous n'avez rien à faire.",
      card: "sur la carte que vous nous avez laissée",
      named: "sur votre carte {card}",
      button: "Payer autrement",
      how: "Vous préférez payer dès maintenant, ou avec une autre carte ? C'est possible sur cette page.",
    },
    reminder: {
      subject: "Rappel : {amount} à payer pour votre séjour à {place}",
      title: "Votre paiement de {amount} est toujours attendu",
      lead: "Nous n'avons pas encore reçu le paiement de votre séjour à {place}, {dates}. Si vous venez de payer, ne tenez pas compte de ce message.",
    },
    declined: {
      subject: "Votre carte a été refusée : {amount} pour {place}",
      title: "Votre carte a été refusée",
      lead: "Nous avons essayé de prélever {amount} pour votre séjour à {place}, {dates}, et votre banque a refusé. Payez avec le lien ci-dessous, avec la même carte ou une autre.",
    },
    abandoned: {
      subject: "Vos dates à {place}",
      title: "{place} vous tente toujours ?",
      lead: "Vous avez commencé une réservation à partir du {date} sans la terminer. Rien n'est encore réservé : si vous voulez toujours venir, vous pouvez reprendre ici.",
      button: "Revenir à vos dates",
      why: "Vous recevez ce seul e-mail parce que vous avez commencé une réservation chez {brand} et accepté qu'on vous écrive à ce sujet.",
    },
    returned: {
      subject: "Votre paiement de {amount} vous est rendu",
      title: "Votre paiement vous est rendu",
      gone: "Votre paiement pour {place}, {dates}, nous est parvenu alors que le logement venait d'être réservé par quelqu'un d'autre. Nous en sommes désolés : rien n'est réservé à votre nom et vous ne devez rien.",
      twice:
        "Votre séjour à {place}, {dates}, a été payé deux fois. Votre réservation reste telle quelle et le second paiement vous est rendu.",
      sent: "Nous avons renvoyé {amount} sur la carte avec laquelle vous avez payé. Les banques mettent souvent cinq à dix jours à l'afficher.",
      byHand:
        "Nous faisons le nécessaire pour vous rendre {amount} et vous écrirons si nous avons besoin de quelque chose de votre part.",
      button: "Voir d'autres dates",
      why: "Vous recevez cet e-mail parce que vous avez payé {brand} pour un séjour à {place}.",
    },
    deposit: {
      label: "Caution, à partir du {date}",
      value: "{amount}, rendus après votre séjour",
      due: {
        subject: "Caution pour votre séjour à {place} : {amount}",
        again: "Rappel : caution pour votre séjour à {place}, {amount}",
        title: "Une caution de {amount} avant votre arrivée",
        hold: "Pour votre séjour à {place}, {dates}, nous demandons une caution. Le montant est seulement bloqué sur votre carte, pas débité. Si rien n'est cassé, nous le libérons au plus tard le {day}.",
        charge:
          "Pour votre séjour à {place}, {dates}, nous demandons une caution. Le montant est débité de votre carte et, si rien n'est cassé, y revient au plus tard le {day}.",
        hand: "Pour votre séjour à {place}, {dates}, nous demandons une caution de {amount}. Elle vous est rendue après votre séjour.",
        refused:
          "Votre banque a refusé la caution sur la carte que vous nous aviez laissée. Utilisez une autre carte, ou essayez de nouveau avec la même.",
        button: "Déposer la caution",
        how: "Vous saisissez votre carte sur une page sécurisée. Cela prend une minute, sans créer de compte.",
      },
      held: {
        subject: "Votre caution pour {place} : {amount}",
        title: "Merci pour votre caution",
        hold: "{amount} sont bloqués sur votre carte pour votre séjour à {place}, {dates}. Rien n'a été débité. Si rien n'est cassé, nous les libérons au plus tard le {day}.",
        charge:
          "Nous avons bien reçu votre caution de {amount} pour votre séjour à {place}, {dates}. Si rien n'est cassé, elle revient sur votre carte au plus tard le {day}.",
      },
      back: {
        subject: "Votre caution pour {place} vous est rendue",
        title: "Votre caution vous est rendue",
        hold: "Nous avons libéré les {amount} bloqués sur votre carte pour votre séjour à {place}, {dates}. Rien n'a été débité.",
        charge:
          "Nous avons renvoyé sur votre carte la caution de {amount} de votre séjour à {place}, {dates}. Les banques mettent souvent cinq à dix jours à l'afficher.",
      },
      kept: {
        subject: "Au sujet de votre caution pour {place}",
        title: "Nous avons gardé {kept} de votre caution",
        lead: "Après votre séjour à {place}, {dates}, nous avons gardé {kept} de votre caution de {amount}. Voici pourquoi :",
        hold: "Le reste, {rest}, est de nouveau disponible sur votre carte.",
        charge:
          "Le reste, {rest}, est en route vers votre carte. Les banques mettent souvent cinq à dix jours à l'afficher.",
        hand: "Nous vous rendons le reste, {rest}.",
      },
    },
    message: {
      subject: "Message au sujet de votre séjour à {place}",
      title: "Un message de {brand}",
      button: "Répondre",
    },
    why: "Vous recevez cet e-mail parce que vous avez réservé {place} auprès de {brand}.",
    answer: "Vous pouvez répondre directement à cet e-mail.",
    noAnswer:
      "Personne ne lit les réponses à cet e-mail. Écrivez-nous plutôt sur votre page de réservation.",
  },
  es: {
    hello: "Hola, {name}:",
    helloAnyone: "Hola:",
    regards: "Un cordial saludo,",
    nights: { one: "{n} noche", other: "{n} noches" },
    label: {
      checkIn: "Entrada",
      checkOut: "Salida",
      from: "a partir de las {time}",
      until: "hasta las {time}",
      stay: "Estancia",
      address: "Dirección",
      reference: "Número de reserva",
      total: "Total, impuestos y gastos incluidos",
      paid: "Ya pagado",
      payBy: "A pagar, como muy tarde, el {date}",
      cardOn: "Se cobrará en su tarjeta el {date}",
      onSite: "A pagar en el alojamiento",
      fee: "Gastos de cancelación",
      back: "Se le devuelve",
      next: "Próximo pago, el {date}",
    },
    booked: {
      subject: "Reserva confirmada: {place}, {dates}",
      title: "Su estancia está reservada",
      lead: "Tenemos muchas ganas de recibirle. Aquí tiene su reserva de un vistazo.",
    },
    changed: {
      subject: "Sus nuevas fechas: {place}, {dates}",
      title: "Su estancia tiene nuevas fechas",
      lead: "Su reserva ha cambiado. Este correo sustituye al que le enviamos antes.",
    },
    page: {
      button: "Abrir la página de su reserva",
      what: "Allí puede decirnos a qué hora llega, escribirnos y pagar. También encontrará la guía del alojamiento y, cuando llegue el momento, el código de la puerta.",
      calendar: "El archivo adjunto añade su estancia a su calendario.",
    },
    cancelled: {
      subject: "Reserva cancelada: {place}, {dates}",
      title: "Su reserva está cancelada",
      lead: "Su estancia en {place}, {dates}, está cancelada. Esperamos recibirle en otra ocasión.",
      back: "El dinero vuelve por el mismo medio con el que pagó. Su banco puede tardar unos días en mostrarlo.",
    },
    received: {
      subject: "Hemos recibido {amount} por {place}",
      title: "Gracias por su pago",
      lead: "Hemos recibido {amount} por su estancia en {place}, {dates}.",
    },
    due: {
      subject: "{amount} por pagar de su estancia en {place}",
      title: "{amount} por pagar, como muy tarde, el {date}",
      lead: "Este importe corresponde a su estancia en {place}, {dates}.",
      button: "Pagar {amount}",
      how: "Se paga con tarjeta en una página segura. Lleva un minuto y no hace falta una cuenta.",
      ways: "Cómo pagar",
    },
    soon: {
      subject: "Cargo en su tarjeta el {date}: {amount} por {place}",
      title: "Cobraremos en su tarjeta el {date}",
      lead: "El {date} cobraremos {amount} {from} por su estancia en {place}, {dates}. No tiene que hacer nada.",
      card: "en la tarjeta que nos dejó",
      named: "en su tarjeta {card}",
      button: "Pagar de otra forma",
      how: "¿Prefiere pagar ahora, o con otra tarjeta? Puede hacerlo en esa página.",
    },
    reminder: {
      subject: "Recordatorio: {amount} por pagar de su estancia en {place}",
      title: "Su pago de {amount} sigue pendiente",
      lead: "Todavía no hemos recibido el pago de su estancia en {place}, {dates}. Si acaba de pagar, no tenga en cuenta este mensaje.",
    },
    declined: {
      subject: "Su tarjeta fue rechazada: {amount} por {place}",
      title: "Su tarjeta fue rechazada",
      lead: "Intentamos cobrar {amount} por su estancia en {place}, {dates}, y su banco lo rechazó. Pague con el enlace de abajo, con la misma tarjeta o con otra.",
    },
    abandoned: {
      subject: "Sus fechas en {place}",
      title: "¿Sigue pensando en {place}?",
      lead: "Empezó una reserva a partir del {date} y no la terminó. Todavía no hay nada reservado: si aún quiere venir, puede continuar desde aquí.",
      button: "Volver a sus fechas",
      why: "Recibe este único correo porque empezó una reserva con {brand} y aceptó que le escribiéramos sobre ella.",
    },
    returned: {
      subject: "Le devolvemos su pago de {amount}",
      title: "Le devolvemos su pago",
      gone: "Su pago por {place}, {dates}, nos llegó cuando otra persona ya había reservado el alojamiento. Lo sentimos: no hay nada reservado a su nombre y no debe nada.",
      twice:
        "Su estancia en {place}, {dates}, se pagó dos veces. Su reserva sigue como está y le devolvemos el segundo pago.",
      sent: "Hemos devuelto {amount} a la tarjeta con la que pagó. Los bancos suelen tardar de cinco a diez días en mostrarlo.",
      byHand:
        "Estamos gestionando la devolución de {amount} y le escribiremos si necesitamos algo de su parte.",
      button: "Ver otras fechas",
      why: "Recibe este correo porque pagó a {brand} por una estancia en {place}.",
    },
    deposit: {
      label: "Fianza, a partir del {date}",
      value: "{amount}, se devuelven después de su estancia",
      due: {
        subject: "Fianza para su estancia en {place}: {amount}",
        again: "Recordatorio: fianza para su estancia en {place}, {amount}",
        title: "Una fianza de {amount} antes de su llegada",
        hold: "Para su estancia en {place}, {dates}, pedimos una fianza por si hay daños. El importe solo se bloquea en su tarjeta, no se cobra. Si no se ha roto nada, lo liberamos, como muy tarde, el {day}.",
        charge:
          "Para su estancia en {place}, {dates}, pedimos una fianza por si hay daños. El importe se cobra en su tarjeta y, si no se ha roto nada, vuelve a ella, como muy tarde, el {day}.",
        hand: "Para su estancia en {place}, {dates}, pedimos una fianza de {amount} por si hay daños. Se la devolvemos después de su estancia.",
        refused:
          "Su banco rechazó la fianza en la tarjeta que nos dejó. Use otra tarjeta o pruebe de nuevo con la misma.",
        button: "Dejar la fianza",
        how: "Introduce su tarjeta en una página segura. Lleva un minuto y no hace falta una cuenta.",
      },
      held: {
        subject: "Su fianza para {place}: {amount}",
        title: "Gracias por su fianza",
        hold: "{amount} están bloqueados en su tarjeta para su estancia en {place}, {dates}. No se ha cobrado nada. Si no se rompe nada, los liberamos, como muy tarde, el {day}.",
        charge:
          "Hemos recibido su fianza de {amount} para su estancia en {place}, {dates}. Si no se rompe nada, vuelve a su tarjeta, como muy tarde, el {day}.",
      },
      back: {
        subject: "Le devolvemos su fianza de {place}",
        title: "Le devolvemos su fianza",
        hold: "Hemos liberado los {amount} bloqueados en su tarjeta para su estancia en {place}, {dates}. No se ha cobrado nada.",
        charge:
          "Hemos devuelto a su tarjeta la fianza de {amount} de su estancia en {place}, {dates}. Los bancos suelen tardar de cinco a diez días en mostrarlo.",
      },
      kept: {
        subject: "Sobre su fianza de {place}",
        title: "Nos hemos quedado con {kept} de su fianza",
        lead: "Después de su estancia en {place}, {dates}, nos hemos quedado con {kept} de su fianza de {amount}. El motivo:",
        hold: "El resto, {rest}, vuelve a estar disponible en su tarjeta.",
        charge:
          "El resto, {rest}, va de camino a su tarjeta. Los bancos suelen tardar de cinco a diez días en mostrarlo.",
        hand: "Le devolvemos el resto, {rest}.",
      },
    },
    message: {
      subject: "Mensaje sobre su estancia en {place}",
      title: "Un mensaje de {brand}",
      button: "Responder",
    },
    why: "Recibe este correo porque ha reservado {place} con {brand}.",
    answer: "Puede responder directamente a este correo.",
    noAnswer: "Nadie lee las respuestas a este correo. Escríbanos en la página de su reserva.",
  },
  pt: {
    hello: "Olá {name},",
    helloAnyone: "Olá,",
    regards: "Com os melhores cumprimentos,",
    nights: { one: "{n} noite", other: "{n} noites" },
    label: {
      checkIn: "Entrada",
      checkOut: "Saída",
      from: "a partir das {time}",
      until: "até às {time}",
      stay: "Estadia",
      address: "Morada",
      reference: "Número da reserva",
      total: "Total, com impostos e taxas",
      paid: "Já pago",
      payBy: "A pagar até {date}",
      cardOn: "Cobrado no seu cartão em {date}",
      onSite: "A pagar no local",
      fee: "Taxa de cancelamento",
      back: "Devolvido a si",
      next: "Próximo pagamento, {date}",
    },
    booked: {
      subject: "Reserva confirmada: {place}, {dates}",
      title: "A sua estadia está reservada",
      lead: "Esperamos por si. Aqui está a sua reserva num relance.",
    },
    changed: {
      subject: "As suas novas datas: {place}, {dates}",
      title: "A sua estadia tem novas datas",
      lead: "A sua reserva mudou. Este e-mail substitui o que lhe enviámos antes.",
    },
    page: {
      button: "Abrir a página da sua reserva",
      what: "Aí pode dizer-nos a que horas chega, escrever-nos e pagar. Também encontra o guia do alojamento e, na altura certa, o código da porta.",
      calendar: "O ficheiro em anexo põe a sua estadia no seu calendário.",
    },
    cancelled: {
      subject: "Reserva cancelada: {place}, {dates}",
      title: "A sua reserva está cancelada",
      lead: "A sua estadia em {place}, {dates}, está cancelada. Esperamos por si noutra ocasião.",
      back: "O dinheiro volta pelo meio com que pagou. O seu banco pode demorar alguns dias a mostrá-lo.",
    },
    received: {
      subject: "Recebemos {amount} por {place}",
      title: "Obrigado pelo seu pagamento",
      lead: "Recebemos {amount} pela sua estadia em {place}, {dates}.",
    },
    due: {
      subject: "{amount} a pagar pela sua estadia em {place}",
      title: "{amount} a pagar até {date}",
      lead: "Este valor é da sua estadia em {place}, {dates}.",
      button: "Pagar {amount}",
      how: "Paga com cartão numa página segura. Demora um minuto e não precisa de conta.",
      ways: "Como pagar",
    },
    soon: {
      subject: "Cobrança no seu cartão a {date}: {amount} por {place}",
      title: "Cobramos no seu cartão a {date}",
      lead: "A {date} cobramos {amount} {from} pela sua estadia em {place}, {dates}. Não precisa de fazer nada.",
      card: "no cartão que nos deixou",
      named: "no seu cartão {card}",
      button: "Pagar de outra forma",
      how: "Prefere pagar já, ou com outro cartão? Pode fazê-lo nessa página.",
    },
    reminder: {
      subject: "Lembrete: {amount} a pagar pela sua estadia em {place}",
      title: "O seu pagamento de {amount} continua por fazer",
      lead: "Ainda não recebemos o pagamento da sua estadia em {place}, {dates}. Se acabou de pagar, ignore esta mensagem.",
    },
    declined: {
      subject: "O seu cartão foi recusado: {amount} por {place}",
      title: "O seu cartão foi recusado",
      lead: "Tentámos cobrar {amount} pela sua estadia em {place}, {dates}, e o seu banco recusou. Pague com o link abaixo, com o mesmo cartão ou com outro.",
    },
    abandoned: {
      subject: "As suas datas em {place}",
      title: "Ainda a pensar em {place}?",
      lead: "Começou uma reserva a partir de {date} e não a terminou. Ainda não há nada reservado: se continua a querer vir, pode retomar aqui.",
      button: "Voltar às suas datas",
      why: "Recebe este único e-mail porque começou uma reserva com {brand} e aceitou que lhe escrevêssemos sobre ela.",
    },
    returned: {
      subject: "Vamos devolver-lhe o pagamento de {amount}",
      title: "Vamos devolver-lhe o pagamento",
      gone: "O seu pagamento por {place}, {dates}, chegou quando outra pessoa já tinha reservado o alojamento. Lamentamos: não há nada reservado em seu nome e não deve nada.",
      twice:
        "A sua estadia em {place}, {dates}, foi paga duas vezes. A sua reserva mantém-se como está e devolvemos-lhe o segundo pagamento.",
      sent: "Devolvemos {amount} ao cartão com que pagou. Os bancos costumam demorar cinco a dez dias a mostrá-lo.",
      byHand:
        "Estamos a tratar da devolução de {amount} e escrevemos-lhe se precisarmos de alguma coisa da sua parte.",
      button: "Ver outras datas",
      why: "Recebe este e-mail porque pagou a {brand} por uma estadia em {place}.",
    },
    deposit: {
      label: "Caução, a partir de {date}",
      value: "{amount}, devolvidos depois da sua estadia",
      due: {
        subject: "Caução para a sua estadia em {place}: {amount}",
        again: "Lembrete: caução para a sua estadia em {place}, {amount}",
        title: "Uma caução de {amount} antes da sua chegada",
        hold: "Para a sua estadia em {place}, {dates}, pedimos uma caução para eventuais danos. O valor fica apenas bloqueado no seu cartão, não é cobrado. Se nada se partir, libertamo-lo até {day}.",
        charge:
          "Para a sua estadia em {place}, {dates}, pedimos uma caução para eventuais danos. O valor é cobrado no seu cartão e, se nada se partir, volta para ele até {day}.",
        hand: "Para a sua estadia em {place}, {dates}, pedimos uma caução de {amount} para eventuais danos. Devolvemo-la depois da sua estadia.",
        refused:
          "O seu banco recusou a caução no cartão que nos deixou. Use outro cartão ou tente de novo com o mesmo.",
        button: "Deixar a caução",
        how: "Introduz o seu cartão numa página segura. Demora um minuto e não precisa de conta.",
      },
      held: {
        subject: "A sua caução para {place}: {amount}",
        title: "Obrigado pela sua caução",
        hold: "{amount} estão bloqueados no seu cartão para a sua estadia em {place}, {dates}. Nada foi cobrado. Se nada se partir, libertamo-los até {day}.",
        charge:
          "Recebemos a sua caução de {amount} para a sua estadia em {place}, {dates}. Se nada se partir, volta para o seu cartão até {day}.",
      },
      back: {
        subject: "A sua caução de {place} foi devolvida",
        title: "A sua caução foi devolvida",
        hold: "Libertámos os {amount} bloqueados no seu cartão para a sua estadia em {place}, {dates}. Nada foi cobrado.",
        charge:
          "Devolvemos ao seu cartão a caução de {amount} da sua estadia em {place}, {dates}. Os bancos costumam demorar cinco a dez dias a mostrá-lo.",
      },
      kept: {
        subject: "Sobre a sua caução de {place}",
        title: "Ficámos com {kept} da sua caução",
        lead: "Depois da sua estadia em {place}, {dates}, ficámos com {kept} da sua caução de {amount}. O motivo:",
        hold: "O resto, {rest}, está de novo disponível no seu cartão.",
        charge:
          "O resto, {rest}, está a caminho do seu cartão. Os bancos costumam demorar cinco a dez dias a mostrá-lo.",
        hand: "Devolvemos-lhe o resto, {rest}.",
      },
    },
    message: {
      subject: "Mensagem sobre a sua estadia em {place}",
      title: "Uma mensagem de {brand}",
      button: "Responder",
    },
    why: "Recebe este e-mail porque reservou {place} com {brand}.",
    answer: "Pode responder diretamente a este e-mail.",
    noAnswer: "Ninguém lê as respostas a este e-mail. Escreva-nos na página da sua reserva.",
  },
  it: {
    hello: "Buongiorno {name},",
    helloAnyone: "Buongiorno,",
    regards: "Cordiali saluti,",
    nights: { one: "{n} notte", other: "{n} notti" },
    label: {
      checkIn: "Arrivo",
      checkOut: "Partenza",
      from: "dalle {time}",
      until: "entro le {time}",
      stay: "Soggiorno",
      address: "Indirizzo",
      reference: "Numero di prenotazione",
      total: "Totale, tasse e costi inclusi",
      paid: "Già pagato",
      payBy: "Da pagare entro il {date}",
      cardOn: "Addebitato sulla vostra carta il {date}",
      onSite: "Da pagare sul posto",
      fee: "Costo di cancellazione",
      back: "Vi viene rimborsato",
      next: "Prossimo pagamento, il {date}",
    },
    booked: {
      subject: "Prenotazione confermata: {place}, {dates}",
      title: "Il vostro soggiorno è prenotato",
      lead: "Non vediamo l'ora di accogliervi. Ecco la vostra prenotazione in breve.",
    },
    changed: {
      subject: "Le vostre nuove date: {place}, {dates}",
      title: "Il vostro soggiorno ha nuove date",
      lead: "La vostra prenotazione è cambiata. Questa e-mail sostituisce quella che vi avevamo inviato.",
    },
    page: {
      button: "Aprite la pagina della prenotazione",
      what: "Lì potete dirci a che ora arrivate, scriverci e pagare. Trovate anche la guida dell'alloggio e, al momento giusto, il codice della porta.",
      calendar: "Il file allegato aggiunge il soggiorno al vostro calendario.",
    },
    cancelled: {
      subject: "Prenotazione cancellata: {place}, {dates}",
      title: "La vostra prenotazione è cancellata",
      lead: "Il vostro soggiorno presso {place}, {dates}, è cancellato. Speriamo di accogliervi un'altra volta.",
      back: "Il denaro torna con lo stesso mezzo con cui avete pagato. La vostra banca può impiegare qualche giorno a mostrarlo.",
    },
    received: {
      subject: "Abbiamo ricevuto {amount} per {place}",
      title: "Grazie per il pagamento",
      lead: "Abbiamo ricevuto {amount} per il vostro soggiorno presso {place}, {dates}.",
    },
    due: {
      subject: "{amount} da pagare per il vostro soggiorno presso {place}",
      title: "{amount} da pagare entro il {date}",
      lead: "Questo importo riguarda il vostro soggiorno presso {place}, {dates}.",
      button: "Pagate {amount}",
      how: "Si paga con carta su una pagina sicura. Basta un minuto e non serve un account.",
      ways: "Come pagare",
    },
    soon: {
      subject: "Addebito sulla vostra carta il {date}: {amount} per {place}",
      title: "Addebiteremo la vostra carta il {date}",
      lead: "Il {date} addebiteremo {amount} {from} per il vostro soggiorno presso {place}, {dates}. Non dovete fare nulla.",
      card: "sulla carta che ci avete lasciato",
      named: "sulla vostra carta {card}",
      button: "Pagate in un altro modo",
      how: "Preferite pagare subito, o con un'altra carta? Potete farlo su quella pagina.",
    },
    reminder: {
      subject: "Promemoria: {amount} da pagare per il vostro soggiorno presso {place}",
      title: "Il vostro pagamento di {amount} è ancora in sospeso",
      lead: "Non abbiamo ancora ricevuto il pagamento del vostro soggiorno presso {place}, {dates}. Se avete appena pagato, ignorate questo messaggio.",
    },
    declined: {
      subject: "La vostra carta è stata rifiutata: {amount} per {place}",
      title: "La vostra carta è stata rifiutata",
      lead: "Abbiamo provato ad addebitare {amount} per il vostro soggiorno presso {place}, {dates}, e la vostra banca ha rifiutato. Pagate con il link qui sotto, con la stessa carta o con un'altra.",
    },
    abandoned: {
      subject: "Le vostre date presso {place}",
      title: "State ancora pensando a {place}?",
      lead: "Avete iniziato una prenotazione a partire dal {date} senza concluderla. Non c'è ancora nulla di prenotato: se volete ancora venire, potete riprendere da qui.",
      button: "Tornate alle vostre date",
      why: "Ricevete quest'unica e-mail perché avete iniziato una prenotazione con {brand} e accettato che vi scrivessimo al riguardo.",
    },
    returned: {
      subject: "Vi restituiamo il pagamento di {amount}",
      title: "Vi restituiamo il pagamento",
      gone: "Il vostro pagamento per {place}, {dates}, ci è arrivato quando un'altra persona aveva già prenotato l'alloggio. Ci dispiace: non c'è nulla di prenotato a vostro nome e non dovete nulla.",
      twice:
        "Il vostro soggiorno presso {place}, {dates}, è stato pagato due volte. La prenotazione resta com'è e vi restituiamo il secondo pagamento.",
      sent: "Abbiamo restituito {amount} sulla carta con cui avete pagato. Le banche impiegano spesso da cinque a dieci giorni per mostrarlo.",
      byHand:
        "Stiamo provvedendo a restituirvi {amount} e vi scriveremo se ci serve qualcosa da parte vostra.",
      button: "Guardate altre date",
      why: "Ricevete questa e-mail perché avete pagato {brand} per un soggiorno presso {place}.",
    },
    deposit: {
      label: "Cauzione, dal {date}",
      value: "{amount}, restituiti dopo il soggiorno",
      due: {
        subject: "Cauzione per il vostro soggiorno presso {place}: {amount}",
        again: "Promemoria: cauzione per il vostro soggiorno presso {place}, {amount}",
        title: "Una cauzione di {amount} prima del vostro arrivo",
        hold: "Per il vostro soggiorno presso {place}, {dates}, chiediamo una cauzione per eventuali danni. L'importo viene solo bloccato sulla vostra carta, non addebitato. Se non si rompe nulla, lo sblocchiamo entro il {day}.",
        charge:
          "Per il vostro soggiorno presso {place}, {dates}, chiediamo una cauzione per eventuali danni. L'importo viene addebitato sulla vostra carta e, se non si rompe nulla, vi torna entro il {day}.",
        hand: "Per il vostro soggiorno presso {place}, {dates}, chiediamo una cauzione di {amount} per eventuali danni. Ve la restituiamo dopo il soggiorno.",
        refused:
          "La vostra banca ha rifiutato la cauzione sulla carta che ci avete lasciato. Usate un'altra carta, o riprovate con la stessa.",
        button: "Lasciate la cauzione",
        how: "Inserite la vostra carta su una pagina sicura. Basta un minuto e non serve un account.",
      },
      held: {
        subject: "La vostra cauzione per {place}: {amount}",
        title: "Grazie per la cauzione",
        hold: "{amount} sono bloccati sulla vostra carta per il soggiorno presso {place}, {dates}. Non è stato addebitato nulla. Se non si rompe nulla, li sblocchiamo entro il {day}.",
        charge:
          "Abbiamo ricevuto la vostra cauzione di {amount} per il soggiorno presso {place}, {dates}. Se non si rompe nulla, torna sulla vostra carta entro il {day}.",
      },
      back: {
        subject: "Vi restituiamo la cauzione di {place}",
        title: "Vi restituiamo la cauzione",
        hold: "Abbiamo sbloccato i {amount} bloccati sulla vostra carta per il soggiorno presso {place}, {dates}. Non è stato addebitato nulla.",
        charge:
          "Abbiamo restituito sulla vostra carta la cauzione di {amount} del soggiorno presso {place}, {dates}. Le banche impiegano spesso da cinque a dieci giorni per mostrarlo.",
      },
      kept: {
        subject: "A proposito della cauzione di {place}",
        title: "Abbiamo trattenuto {kept} della vostra cauzione",
        lead: "Dopo il vostro soggiorno presso {place}, {dates}, abbiamo trattenuto {kept} della vostra cauzione di {amount}. Ecco perché:",
        hold: "Il resto, {rest}, è di nuovo disponibile sulla vostra carta.",
        charge:
          "Il resto, {rest}, sta tornando sulla vostra carta. Le banche impiegano spesso da cinque a dieci giorni per mostrarlo.",
        hand: "Vi restituiamo il resto, {rest}.",
      },
    },
    message: {
      subject: "Messaggio sul vostro soggiorno presso {place}",
      title: "Un messaggio da {brand}",
      button: "Rispondete",
    },
    why: "Ricevete questa e-mail perché avete prenotato {place} con {brand}.",
    answer: "Potete rispondere direttamente a questa e-mail.",
    noAnswer:
      "Nessuno legge le risposte a questa e-mail. Scriveteci dalla pagina della prenotazione.",
  },
  de: {
    hello: "Hallo {name},",
    helloAnyone: "Hallo,",
    regards: "Freundliche Grüße",
    nights: { one: "{n} Nacht", other: "{n} Nächte" },
    label: {
      checkIn: "Anreise",
      checkOut: "Abreise",
      from: "ab {time} Uhr",
      until: "bis {time} Uhr",
      stay: "Aufenthalt",
      address: "Adresse",
      reference: "Buchungsnummer",
      total: "Gesamt, inklusive Steuern und Gebühren",
      paid: "Bereits bezahlt",
      payBy: "Zu zahlen bis {date}",
      cardOn: "Abbuchung von Ihrer Karte am {date}",
      onSite: "Vor Ort zu zahlen",
      fee: "Stornogebühr",
      back: "Wird Ihnen erstattet",
      next: "Nächste Zahlung am {date}",
    },
    booked: {
      subject: "Ihre Buchung steht: {place}, {dates}",
      title: "Ihr Aufenthalt ist gebucht",
      lead: "Wir freuen uns auf Sie. Hier ist Ihre Buchung auf einen Blick.",
    },
    changed: {
      subject: "Ihre neuen Reisedaten: {place}, {dates}",
      title: "Ihre Reisedaten haben sich geändert",
      lead: "Ihre Buchung wurde geändert. Diese E-Mail ersetzt die vorherige.",
    },
    page: {
      button: "Buchungsseite öffnen",
      what: "Dort können Sie uns Ihre Ankunftszeit mitteilen, uns schreiben und bezahlen. Sie finden dort auch den Leitfaden zur Unterkunft und rechtzeitig den Türcode.",
      calendar: "Die angehängte Datei trägt Ihren Aufenthalt in Ihren Kalender ein.",
    },
    cancelled: {
      subject: "Buchung storniert: {place}, {dates}",
      title: "Ihre Buchung ist storniert",
      lead: "Ihr Aufenthalt in der Unterkunft {place}, {dates}, ist storniert. Wir hoffen, Sie ein anderes Mal begrüßen zu dürfen.",
      back: "Das Geld geht auf dem Weg zurück, auf dem Sie bezahlt haben. Bei Ihrer Bank kann es einige Tage dauern, bis es erscheint.",
    },
    received: {
      subject: "Zahlung eingegangen: {amount} für {place}",
      title: "Danke für Ihre Zahlung",
      lead: "Wir haben {amount} für Ihren Aufenthalt in der Unterkunft {place}, {dates}, erhalten.",
    },
    due: {
      subject: "{amount} für Ihren Aufenthalt: {place}",
      title: "{amount} zu zahlen bis {date}",
      lead: "Dieser Betrag gehört zu Ihrem Aufenthalt in der Unterkunft {place}, {dates}.",
      button: "{amount} bezahlen",
      how: "Sie zahlen mit Karte auf einer sicheren Seite. Das dauert eine Minute und braucht kein Konto.",
      ways: "So bezahlen Sie",
    },
    soon: {
      subject: "Abbuchung von Ihrer Karte am {date}: {amount} für {place}",
      title: "Abbuchung von Ihrer Karte am {date}",
      lead: "Am {date} buchen wir {amount} {from} ab, für Ihren Aufenthalt in der Unterkunft {place}, {dates}. Sie müssen nichts tun.",
      card: "von der bei uns hinterlegten Karte",
      named: "von Ihrer Karte {card}",
      button: "Anders bezahlen",
      how: "Möchten Sie lieber jetzt oder mit einer anderen Karte bezahlen? Das geht auf dieser Seite.",
    },
    reminder: {
      subject: "Erinnerung: {amount} für Ihren Aufenthalt, {place}",
      title: "Ihre Zahlung von {amount} ist noch offen",
      lead: "Die Zahlung für Ihren Aufenthalt in der Unterkunft {place}, {dates}, ist noch nicht bei uns eingegangen. Falls Sie gerade bezahlt haben, ignorieren Sie diese Nachricht bitte.",
    },
    declined: {
      subject: "Ihre Karte wurde abgelehnt: {amount} für {place}",
      title: "Ihre Karte wurde abgelehnt",
      lead: "Wir wollten {amount} für Ihren Aufenthalt in der Unterkunft {place}, {dates}, abbuchen, und Ihre Bank hat abgelehnt. Bitte bezahlen Sie über den Link unten, mit derselben oder einer anderen Karte.",
    },
    abandoned: {
      subject: "Ihre Reisedaten: {place}",
      title: "Denken Sie noch an {place}?",
      lead: "Sie haben eine Buchung ab dem {date} begonnen und nicht abgeschlossen. Es ist noch nichts reserviert. Wenn Sie noch kommen möchten, können Sie hier weitermachen.",
      button: "Zurück zu Ihren Daten",
      why: "Sie erhalten diese eine E-Mail, weil Sie bei {brand} eine Buchung begonnen und zugestimmt haben, dass wir Ihnen dazu schreiben.",
    },
    returned: {
      subject: "Ihre Zahlung von {amount} geht an Sie zurück",
      title: "Ihre Zahlung geht an Sie zurück",
      gone: "Ihre Zahlung für {place}, {dates}, kam bei uns an, als die Unterkunft schon an jemand anderen vergeben war. Das tut uns leid: Für Sie ist nichts gebucht, und Sie schulden nichts.",
      twice:
        "Ihr Aufenthalt in {place}, {dates}, wurde zweimal bezahlt. Ihre Buchung bleibt, wie sie ist, und die zweite Zahlung geht an Sie zurück.",
      sent: "Wir haben {amount} auf die Karte zurückgebucht, mit der Sie bezahlt haben. Banken brauchen oft fünf bis zehn Tage, bis sie es anzeigen.",
      byHand:
        "Wir kümmern uns darum, dass Sie {amount} zurückbekommen, und schreiben Ihnen, falls wir dafür etwas von Ihnen brauchen.",
      button: "Andere Reisedaten ansehen",
      why: "Sie erhalten diese E-Mail, weil Sie {brand} für einen Aufenthalt in {place} bezahlt haben.",
    },
    deposit: {
      label: "Kaution, ab {date}",
      value: "{amount}, nach Ihrem Aufenthalt zurück",
      due: {
        subject: "Kaution für Ihren Aufenthalt: {place}, {amount}",
        again: "Erinnerung: Kaution für Ihren Aufenthalt, {place}, {amount}",
        title: "Eine Kaution von {amount} vor Ihrer Anreise",
        hold: "Für Ihren Aufenthalt in der Unterkunft {place}, {dates}, bitten wir um eine Kaution für mögliche Schäden. Der Betrag wird auf Ihrer Karte nur blockiert, nicht abgebucht. Wenn nichts zu Bruch geht, geben wir ihn spätestens am {day} wieder frei.",
        charge:
          "Für Ihren Aufenthalt in der Unterkunft {place}, {dates}, bitten wir um eine Kaution für mögliche Schäden. Der Betrag wird von Ihrer Karte abgebucht und geht, wenn nichts zu Bruch geht, spätestens am {day} dorthin zurück.",
        hand: "Für Ihren Aufenthalt in der Unterkunft {place}, {dates}, bitten wir um eine Kaution von {amount} für mögliche Schäden. Sie bekommen sie nach Ihrem Aufenthalt zurück.",
        refused:
          "Ihre Bank hat die Kaution auf der Karte abgelehnt, die Sie bei uns hinterlegt haben. Bitte nehmen Sie eine andere Karte oder versuchen Sie es noch einmal mit derselben.",
        button: "Kaution hinterlegen",
        how: "Sie geben Ihre Karte auf einer sicheren Seite ein. Das dauert eine Minute und braucht kein Konto.",
      },
      held: {
        subject: "Ihre Kaution für {place}: {amount}",
        title: "Danke für Ihre Kaution",
        hold: "Für Ihren Aufenthalt in der Unterkunft {place}, {dates}, sind {amount} auf Ihrer Karte blockiert. Abgebucht wurde nichts. Wenn nichts zu Bruch geht, geben wir den Betrag spätestens am {day} wieder frei.",
        charge:
          "Wir haben Ihre Kaution von {amount} für Ihren Aufenthalt in der Unterkunft {place}, {dates}, erhalten. Wenn nichts zu Bruch geht, geht sie spätestens am {day} auf Ihre Karte zurück.",
      },
      back: {
        subject: "Sie bekommen Ihre Kaution für {place} zurück",
        title: "Sie bekommen Ihre Kaution zurück",
        hold: "Wir haben die {amount} wieder freigegeben, die für Ihren Aufenthalt in der Unterkunft {place}, {dates}, auf Ihrer Karte blockiert waren. Abgebucht wurde nichts.",
        charge:
          "Wir haben Ihre Kaution von {amount} für Ihren Aufenthalt in der Unterkunft {place}, {dates}, auf Ihre Karte zurückgebucht. Banken brauchen oft fünf bis zehn Tage, bis sie es anzeigen.",
      },
      kept: {
        subject: "Zu Ihrer Kaution für {place}",
        title: "Wir haben {kept} Ihrer Kaution einbehalten",
        lead: "Nach Ihrem Aufenthalt in der Unterkunft {place}, {dates}, haben wir {kept} Ihrer Kaution von {amount} einbehalten. Der Grund:",
        hold: "Der Rest, {rest}, ist auf Ihrer Karte wieder frei.",
        charge:
          "Der Rest, {rest}, ist auf dem Weg zurück auf Ihre Karte. Banken brauchen oft fünf bis zehn Tage, bis sie es anzeigen.",
        hand: "Den Rest, {rest}, bekommen Sie von uns zurück.",
      },
    },
    message: {
      subject: "Nachricht zu Ihrem Aufenthalt: {place}",
      title: "Eine Nachricht von {brand}",
      button: "Antworten",
    },
    why: "Sie erhalten diese E-Mail, weil Sie {place} bei {brand} gebucht haben.",
    answer: "Sie können direkt auf diese E-Mail antworten.",
    noAnswer:
      "Antworten auf diese E-Mail liest niemand. Schreiben Sie uns bitte auf Ihrer Buchungsseite.",
  },
  nl: {
    hello: "Hallo {name},",
    helloAnyone: "Hallo,",
    regards: "Met vriendelijke groet,",
    nights: { one: "{n} nacht", other: "{n} nachten" },
    label: {
      checkIn: "Aankomst",
      checkOut: "Vertrek",
      from: "vanaf {time} uur",
      until: "tot {time} uur",
      stay: "Verblijf",
      address: "Adres",
      reference: "Boekingsnummer",
      total: "Totaal, inclusief belastingen en kosten",
      paid: "Al betaald",
      payBy: "Te betalen uiterlijk {date}",
      cardOn: "Van uw kaart op {date}",
      onSite: "Ter plaatse te betalen",
      fee: "Annuleringskosten",
      back: "Krijgt u terug",
      next: "Volgende betaling, {date}",
    },
    booked: {
      subject: "Uw boeking staat vast: {place}, {dates}",
      title: "Uw verblijf is geboekt",
      lead: "We kijken ernaar uit u te ontvangen. Hier ziet u uw boeking in één oogopslag.",
    },
    changed: {
      subject: "Uw nieuwe data: {place}, {dates}",
      title: "Uw verblijf heeft nieuwe data",
      lead: "Uw boeking is gewijzigd. Deze e-mail vervangt de vorige.",
    },
    page: {
      button: "Open uw boekingspagina",
      what: "Daar kunt u ons laten weten hoe laat u aankomt, ons schrijven en betalen. U vindt er ook de gids van de accommodatie en op tijd de deurcode.",
      calendar: "Het bijgevoegde bestand zet uw verblijf in uw agenda.",
    },
    cancelled: {
      subject: "Boeking geannuleerd: {place}, {dates}",
      title: "Uw boeking is geannuleerd",
      lead: "Uw verblijf in {place}, {dates}, is geannuleerd. We hopen u een andere keer te ontvangen.",
      back: "Het geld gaat terug zoals u hebt betaald. Uw bank heeft soms een paar dagen nodig om het te tonen.",
    },
    received: {
      subject: "We hebben {amount} ontvangen voor {place}",
      title: "Bedankt voor uw betaling",
      lead: "We hebben {amount} ontvangen voor uw verblijf in {place}, {dates}.",
    },
    due: {
      subject: "{amount} te betalen voor uw verblijf in {place}",
      title: "{amount} te betalen uiterlijk {date}",
      lead: "Dit bedrag is voor uw verblijf in {place}, {dates}.",
      button: "{amount} betalen",
      how: "U betaalt met kaart op een beveiligde pagina. Het duurt een minuut en u hebt geen account nodig.",
      ways: "Zo betaalt u",
    },
    soon: {
      subject: "Afschrijving van uw kaart op {date}: {amount} voor {place}",
      title: "Afschrijving van uw kaart op {date}",
      lead: "Op {date} schrijven we {amount} af {from} voor uw verblijf in {place}, {dates}. U hoeft niets te doen.",
      card: "van de kaart die u bij ons hebt achtergelaten",
      named: "van uw kaart {card}",
      button: "Anders betalen",
      how: "Betaalt u liever nu, of met een andere kaart? Dat kan op die pagina.",
    },
    reminder: {
      subject: "Herinnering: {amount} te betalen voor uw verblijf in {place}",
      title: "Uw betaling van {amount} staat nog open",
      lead: "We hebben de betaling voor uw verblijf in {place}, {dates}, nog niet ontvangen. Hebt u net betaald, dan kunt u dit bericht negeren.",
    },
    declined: {
      subject: "Uw kaart is geweigerd: {amount} voor {place}",
      title: "Uw kaart is geweigerd",
      lead: "We wilden {amount} afschrijven voor uw verblijf in {place}, {dates}, en uw bank heeft dat geweigerd. Betaal met de link hieronder, met dezelfde kaart of een andere.",
    },
    abandoned: {
      subject: "Uw data in {place}",
      title: "Denkt u nog aan {place}?",
      lead: "U bent een boeking vanaf {date} begonnen en hebt die niet afgemaakt. Er is nog niets gereserveerd. Wilt u nog steeds komen, dan kunt u hier verdergaan.",
      button: "Terug naar uw data",
      why: "U krijgt deze ene e-mail omdat u een boeking bij {brand} bent begonnen en ermee instemde dat we u daarover schrijven.",
    },
    returned: {
      subject: "Uw betaling van {amount} komt naar u terug",
      title: "Uw betaling komt naar u terug",
      gone: "Uw betaling voor {place}, {dates}, kwam binnen toen de accommodatie al aan iemand anders was vergeven. Het spijt ons: er is niets voor u geboekt en u bent niets verschuldigd.",
      twice:
        "Uw verblijf in {place}, {dates}, is twee keer betaald. Uw boeking blijft zoals die is en de tweede betaling komt naar u terug.",
      sent: "We hebben {amount} teruggestort op de kaart waarmee u betaalde. Banken hebben vaak vijf tot tien dagen nodig om het te tonen.",
      byHand:
        "We zorgen ervoor dat u {amount} terugkrijgt en schrijven u als we daar iets van u voor nodig hebben.",
      button: "Andere data bekijken",
      why: "U krijgt deze e-mail omdat u {brand} hebt betaald voor een verblijf in {place}.",
    },
    deposit: {
      label: "Borg, vanaf {date}",
      value: "{amount}, na uw verblijf terug",
      due: {
        subject: "Borg voor uw verblijf in {place}: {amount}",
        again: "Herinnering: borg voor uw verblijf in {place}, {amount}",
        title: "Een borg van {amount} voor uw aankomst",
        hold: "Voor uw verblijf in {place}, {dates}, vragen we een borg voor eventuele schade. Het bedrag wordt alleen geblokkeerd op uw kaart, niet afgeschreven. Als er niets kapotgaat, geven we het uiterlijk {day} vrij.",
        charge:
          "Voor uw verblijf in {place}, {dates}, vragen we een borg voor eventuele schade. Het bedrag wordt van uw kaart afgeschreven en gaat, als er niets kapotgaat, uiterlijk {day} terug.",
        hand: "Voor uw verblijf in {place}, {dates}, vragen we een borg van {amount} voor eventuele schade. U krijgt die na uw verblijf terug.",
        refused:
          "Uw bank heeft de borg geweigerd op de kaart die u bij ons had achtergelaten. Gebruik een andere kaart, of probeer dezelfde nog eens.",
        button: "Borg achterlaten",
        how: "U vult uw kaart in op een beveiligde pagina. Het duurt een minuut en u hebt geen account nodig.",
      },
      held: {
        subject: "Uw borg voor {place}: {amount}",
        title: "Bedankt voor uw borg",
        hold: "{amount} is geblokkeerd op uw kaart voor uw verblijf in {place}, {dates}. Er is niets afgeschreven. Als er niets kapotgaat, geven we het uiterlijk {day} vrij.",
        charge:
          "We hebben uw borg van {amount} ontvangen voor uw verblijf in {place}, {dates}. Als er niets kapotgaat, gaat die uiterlijk {day} terug naar uw kaart.",
      },
      back: {
        subject: "U krijgt uw borg voor {place} terug",
        title: "U krijgt uw borg terug",
        hold: "We hebben de {amount} vrijgegeven die op uw kaart was geblokkeerd voor uw verblijf in {place}, {dates}. Er is niets afgeschreven.",
        charge:
          "We hebben uw borg van {amount} voor uw verblijf in {place}, {dates}, teruggestort op uw kaart. Banken hebben vaak vijf tot tien dagen nodig om het te tonen.",
      },
      kept: {
        subject: "Over uw borg voor {place}",
        title: "We hebben {kept} van uw borg gehouden",
        lead: "Na uw verblijf in {place}, {dates}, hebben we {kept} van uw borg van {amount} gehouden. De reden:",
        hold: "De rest, {rest}, is weer vrij op uw kaart.",
        charge:
          "De rest, {rest}, is onderweg terug naar uw kaart. Banken hebben vaak vijf tot tien dagen nodig om het te tonen.",
        hand: "De rest, {rest}, krijgt u van ons terug.",
      },
    },
    message: {
      subject: "Bericht over uw verblijf in {place}",
      title: "Een bericht van {brand}",
      button: "Antwoorden",
    },
    why: "U krijgt deze e-mail omdat u {place} bij {brand} hebt geboekt.",
    answer: "U kunt deze e-mail gewoon beantwoorden.",
    noAnswer: "Niemand leest antwoorden op deze e-mail. Schrijf ons op uw boekingspagina.",
  },
  ar: {
    hello: "مرحبًا {name}،",
    helloAnyone: "مرحبًا،",
    regards: "مع أطيب التحيات،",
    nights: {
      one: "ليلة واحدة",
      two: "ليلتان",
      few: "{n} ليالٍ",
      many: "{n} ليلة",
      other: "{n} ليلة",
    },
    label: {
      checkIn: "الوصول",
      checkOut: "المغادرة",
      from: "ابتداءً من الساعة {time}",
      until: "حتى الساعة {time}",
      stay: "الإقامة",
      address: "العنوان",
      reference: "رقم الحجز",
      total: "المجموع شاملًا الضرائب والرسوم",
      paid: "المدفوع",
      payBy: "يُدفع في موعد أقصاه {date}",
      cardOn: "يُخصم من بطاقتكم في {date}",
      onSite: "يُدفع في المكان",
      fee: "رسوم الإلغاء",
      back: "يُعاد إليكم",
      next: "الدفعة التالية، {date}",
    },
    booked: {
      subject: "تم تأكيد حجزكم: {place}، {dates}",
      title: "إقامتكم محجوزة",
      lead: "يسعدنا استقبالكم. إليكم حجزكم باختصار.",
    },
    changed: {
      subject: "تواريخكم الجديدة: {place}، {dates}",
      title: "تغيّرت تواريخ إقامتكم",
      lead: "تغيّر حجزكم. تحل هذه الرسالة محل الرسالة السابقة.",
    },
    page: {
      button: "افتحوا صفحة حجزكم",
      what: "يمكنكم هناك إخبارنا بموعد وصولكم ومراسلتنا والدفع. وتجدون فيها أيضًا دليل المكان، ورمز الباب عندما يحين الوقت.",
      calendar: "الملف المرفق يضيف إقامتكم إلى تقويمكم.",
    },
    cancelled: {
      subject: "أُلغي الحجز: {place}، {dates}",
      title: "أُلغي حجزكم",
      lead: "أُلغيت إقامتكم في {place}، {dates}. نأمل أن نستقبلكم في مرة أخرى.",
      back: "يعود المبلغ بالطريقة التي دفعتم بها. وقد يحتاج مصرفكم إلى بضعة أيام لإظهاره.",
    },
    received: {
      subject: "استلمنا {amount} عن {place}",
      title: "شكرًا على دفعتكم",
      lead: "استلمنا {amount} عن إقامتكم في {place}، {dates}.",
    },
    due: {
      subject: "{amount} للدفع عن إقامتكم في {place}",
      title: "{amount} للدفع في موعد أقصاه {date}",
      lead: "هذا المبلغ يخص إقامتكم في {place}، {dates}.",
      button: "ادفعوا {amount}",
      how: "الدفع بالبطاقة على صفحة آمنة. يستغرق دقيقة ولا يحتاج إلى حساب.",
      ways: "طريقة الدفع",
    },
    soon: {
      subject: "سنخصم من بطاقتكم في {date}: {amount} عن {place}",
      title: "سنخصم من بطاقتكم في {date}",
      lead: "في {date} نخصم {amount} {from} عن إقامتكم في {place}، {dates}. لا يلزمكم فعل أي شيء.",
      card: "من البطاقة التي تركتموها لدينا",
      named: "من بطاقتكم {card}",
      button: "ادفعوا بطريقة أخرى",
      how: "تفضلون الدفع الآن أو ببطاقة أخرى؟ يمكنكم ذلك على تلك الصفحة.",
    },
    reminder: {
      subject: "تذكير: {amount} للدفع عن إقامتكم في {place}",
      title: "لم نستلم دفعة {amount} بعد",
      lead: "لم نستلم بعد دفعة إقامتكم في {place}، {dates}. إذا دفعتم للتو فتجاهلوا هذه الرسالة.",
    },
    declined: {
      subject: "رُفضت بطاقتكم: {amount} عن {place}",
      title: "رُفضت بطاقتكم",
      lead: "حاولنا خصم {amount} عن إقامتكم في {place}، {dates}، ورفض مصرفكم العملية. ادفعوا عبر الرابط أدناه، بالبطاقة نفسها أو بغيرها.",
    },
    abandoned: {
      subject: "تواريخكم في {place}",
      title: "هل ما زلتم تفكرون في {place}؟",
      lead: "بدأتم حجزًا ابتداءً من {date} ولم تكملوه. لم يُحجز شيء بعد، فإذا كنتم لا تزالون ترغبون في المجيء يمكنكم المتابعة من هنا.",
      button: "العودة إلى تواريخكم",
      why: "تصلكم هذه الرسالة الوحيدة لأنكم بدأتم حجزًا لدى {brand} ووافقتم على أن نراسلكم بشأنه.",
    },
    returned: {
      subject: "سنعيد إليكم دفعتكم بمبلغ {amount}",
      title: "سنعيد إليكم دفعتكم",
      gone: "وصلتنا دفعتكم عن {place}، {dates}، بعد أن حجز شخص آخر المكان. نعتذر منكم: لا يوجد أي حجز باسمكم، ولا يترتب عليكم أي مبلغ.",
      twice:
        "دُفع ثمن إقامتكم في {place}، {dates}، مرتين. يبقى حجزكم كما هو، ونعيد إليكم الدفعة الثانية.",
      sent: "أعدنا {amount} إلى البطاقة التي دفعتم بها. تحتاج البنوك غالبًا من خمسة إلى عشرة أيام حتى يظهر المبلغ.",
      byHand: "نعمل على إعادة {amount} إليكم، وسنكتب إليكم إن احتجنا منكم إلى شيء.",
      button: "تصفّحوا تواريخ أخرى",
      why: "تصلكم هذه الرسالة لأنكم دفعتم إلى {brand} ثمن إقامة في {place}.",
    },
    deposit: {
      label: "مبلغ التأمين، ابتداءً من {date}",
      value: "{amount}، يُعاد بعد إقامتكم",
      due: {
        subject: "مبلغ التأمين لإقامتكم في {place}: {amount}",
        again: "تذكير: مبلغ التأمين لإقامتكم في {place}، {amount}",
        title: "مبلغ تأمين قدره {amount} قبل وصولكم",
        hold: "نطلب لإقامتكم في {place}، {dates}، مبلغ تأمين ضد الأضرار. يُحجز المبلغ على بطاقتكم فقط ولا يُخصم. وإذا لم يتضرر شيء نحرّره في موعد أقصاه {day}.",
        charge:
          "نطلب لإقامتكم في {place}، {dates}، مبلغ تأمين ضد الأضرار. يُخصم المبلغ من بطاقتكم، وإذا لم يتضرر شيء يُعاد إليها في موعد أقصاه {day}.",
        hand: "نطلب لإقامتكم في {place}، {dates}، مبلغ تأمين قدره {amount} ضد الأضرار. ونعيده إليكم بعد إقامتكم.",
        refused:
          "رفض مصرفكم مبلغ التأمين على البطاقة التي تركتموها لدينا. استخدموا بطاقة أخرى، أو جرّبوا البطاقة نفسها مرة أخرى.",
        button: "اتركوا مبلغ التأمين",
        how: "تُدخلون بطاقتكم في صفحة آمنة. يستغرق ذلك دقيقة ولا يحتاج إلى حساب.",
      },
      held: {
        subject: "مبلغ تأمينكم عن {place}: {amount}",
        title: "شكرًا على مبلغ التأمين",
        hold: "{amount} محجوز على بطاقتكم لإقامتكم في {place}، {dates}. لم يُخصم شيء. وإذا لم يتضرر شيء نحرّره في موعد أقصاه {day}.",
        charge:
          "استلمنا مبلغ تأمينكم {amount} لإقامتكم في {place}، {dates}. وإذا لم يتضرر شيء يُعاد إلى بطاقتكم في موعد أقصاه {day}.",
      },
      back: {
        subject: "أُعيد إليكم مبلغ التأمين عن {place}",
        title: "أُعيد إليكم مبلغ التأمين",
        hold: "حرّرنا مبلغ {amount} الذي كان محجوزًا على بطاقتكم لإقامتكم في {place}، {dates}. لم يُخصم شيء.",
        charge:
          "أعدنا إلى بطاقتكم مبلغ التأمين {amount} عن إقامتكم في {place}، {dates}. تحتاج البنوك غالبًا من خمسة إلى عشرة أيام حتى يظهر المبلغ.",
      },
      kept: {
        subject: "بخصوص مبلغ تأمينكم عن {place}",
        title: "احتفظنا بمبلغ {kept} من تأمينكم",
        lead: "بعد إقامتكم في {place}، {dates}، احتفظنا بمبلغ {kept} من مبلغ تأمينكم البالغ {amount}. والسبب:",
        hold: "الباقي، {rest}، متاح على بطاقتكم من جديد.",
        charge:
          "الباقي، {rest}، في طريقه إلى بطاقتكم. تحتاج البنوك غالبًا من خمسة إلى عشرة أيام حتى يظهر المبلغ.",
        hand: "نعيد إليكم الباقي، {rest}.",
      },
    },
    message: {
      subject: "رسالة بخصوص إقامتكم في {place}",
      title: "رسالة من {brand}",
      button: "الرد",
    },
    why: "تصلكم هذه الرسالة لأنكم حجزتم {place} لدى {brand}.",
    answer: "يمكنكم الرد على هذه الرسالة مباشرةً.",
    noAnswer: "لا أحد يقرأ الردود على هذه الرسالة. راسلونا من صفحة حجزكم.",
  },
};
