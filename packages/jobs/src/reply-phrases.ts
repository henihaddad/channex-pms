import {
  doorCodesText,
  plainDate,
  type AnswerPhrase,
  type PhraseParams,
  type ReplyPhrases,
} from "@pms/core";
import { thingsIn } from "./reply-things.js";

/**
 * The sentences a guest reads when the inbox answers from the calendar, the booking and the guide
 * (spec 09 §9.2a), in the guest's own language. They live here because both the console and the
 * worker write them, the worker has no message catalogue, and core holds no copy.
 *
 * Short, warm, and never more than the facts support.
 */
export type ReplyLanguage = "en" | "fr" | "es" | "pt" | "it" | "de" | "nl" | "ar";
export const REPLY_LANGUAGES: readonly ReplyLanguage[] = [
  "en",
  "fr",
  "es",
  "pt",
  "it",
  "de",
  "nl",
  "ar",
];

type Phrase = AnswerPhrase | "night_yes_no_price" | "fixed" | "automatic_note" | "closing";

interface Book {
  /** With and without the guest's first name. */
  greeting: (name: string | null) => string;
  phrases: Record<Phrase, string>;
  /** The words for these fields. A scanner that looks for passwords in code reads two as one: NOSONAR. */
  fields: { wifi_name: string; wifi_password: string; emergency_phone: string };
}

const BOOKS: Record<ReplyLanguage, Book> = {
  en: {
    greeting: (n) => (n ? `Hi ${n},` : "Hello,"),
    fields: { wifi_name: "Network", wifi_password: "Password", emergency_phone: "Phone" },
    phrases: {
      early_yes: "Yes, you can check in from {time}.",
      early_from:
        "Another guest leaves that morning and we need time to clean, so you can check in from {time}.",
      early_no:
        "I'm sorry, an earlier check-in is not possible that day. Your place is ready from {time}.",
      arrival_ok: "That works: you can check in from {time}.",
      late_yes: "Yes, you can stay until {time} on your last day.",
      leave_ok: "That works: you can leave any time until {time}.",
      late_no_arrival: "I'm sorry, another guest arrives that day, so check-out stays at {time}.",
      late_no: "I'm sorry, a later check-out is not possible. Check-out is at {time}.",
      night_yes_direct:
        "Yes, the night of {date} is free and costs {price}, taxes and fees included. Shall I add it to your booking?",
      night_yes_no_price:
        "Yes, the night of {date} is free. I will send you the price in a moment.",
      night_yes_channel:
        "Yes, the night of {date} is free. Please add it to your booking on {channel}, and it is yours.",
      night_no: "I'm sorry, the night of {date} is not available.",
      guest_yes: "Yes, one more person is fine: the place sleeps {n}.",
      guest_no: "I'm sorry, the place sleeps {n} at most, so one more person is not possible.",
      dates_channel:
        "Please ask for the new dates in your booking on {channel}, and I will answer you there right away.",
      dates_direct: "Which dates would suit you? I will check them right away.",
      cancel_channel:
        "You can cancel in your booking on {channel}. The cancellation terms you booked with apply there.",
      pets_yes: "Yes, your pet is welcome.",
      pets_no: "I'm sorry, we cannot take pets.",
      breakfast_yes: "Yes, breakfast is included.",
      breakfast_no: "Breakfast is not included.",
      children_yes: "Yes, we have that and will have it ready for you.",
      children_no: "I'm sorry, we do not have that at the place, so please bring your own.",
      luggage_yes: "Yes, you can leave your luggage before check-in and after check-out.",
      luggage_no: "I'm sorry, we have nowhere to keep luggage before check-in or after check-out.",
      invoice_details:
        "Of course. Please send me the company name, address and tax number, and I will send you the invoice.",
      lost_look: "Thank you for telling me. We will look for it and let you know.",
      problem_now:
        "I'm sorry about this. I am on it right now and will write to you again in a few minutes.",
      problem_seen:
        "I'm sorry about this. I am sending someone to look at it and will let you know when.",
      problem_try:
        "I'm sorry about this. Please try this first, and tell me right away if it does not help:",
      your_code: "Your code: {codes}",
      code_again:
        "I'm sorry about this. Your code is {codes}. Please type it once more, slowly, and tell me right away if the door stays shut.",
      way_later: "I will tell you how to get in shortly before you arrive.",
      wifi_later: "We have Wi-Fi. You get the name and the password shortly before you arrive.",
      we_have: "Yes, we have that:",
      has_things: "Yes, we have {things}.",
      booking_is: "Yes, we have your booking: {date} to {until}.",
      hours_in: "Check-in is from {time}.",
      hours_out: "Check-out is until {time}.",
      address_is: "The address is: {address}",
      will_answer: "I have seen your question and will get back to you shortly.",
      fixed: "Good news: it is fixed. Please tell me if anything is still not right.",
      automatic_note:
        "This answer was sent automatically. If it does not help, just write back and one of us will read it.",
      closing: "Let me know if you need anything else.",
    },
  },
  fr: {
    greeting: (n) => (n ? `Bonjour ${n},` : "Bonjour,"),
    fields: { wifi_name: "Réseau", wifi_password: "Mot de passe", emergency_phone: "Téléphone" },
    phrases: {
      early_yes: "Oui, vous pouvez arriver dès {time}.",
      early_from:
        "D'autres voyageurs partent ce matin-là et il nous faut le temps de nettoyer : vous pouvez arriver à partir de {time}.",
      early_no:
        "Je suis désolé, une arrivée plus tôt n'est pas possible ce jour-là. Le logement est prêt à partir de {time}.",
      arrival_ok: "C'est parfait : vous pouvez arriver à partir de {time}.",
      late_yes: "Oui, vous pouvez rester jusqu'à {time} le dernier jour.",
      leave_ok: "C'est parfait : vous pouvez partir quand vous voulez jusqu'à {time}.",
      late_no_arrival:
        "Je suis désolé, d'autres voyageurs arrivent ce jour-là : le départ reste à {time}.",
      late_no: "Je suis désolé, un départ plus tard n'est pas possible. Le départ est à {time}.",
      night_yes_direct:
        "Oui, la nuit du {date} est libre et coûte {price}, taxes et frais compris. Voulez-vous que je l'ajoute à votre réservation ?",
      night_yes_no_price:
        "Oui, la nuit du {date} est libre. Je vous envoie le prix dans un instant.",
      night_yes_channel:
        "Oui, la nuit du {date} est libre. Ajoutez-la à votre réservation sur {channel} et elle est à vous.",
      night_no: "Je suis désolé, la nuit du {date} n'est pas disponible.",
      guest_yes:
        "Oui, une personne de plus ne pose pas de problème : le logement accueille {n} personnes.",
      guest_no:
        "Je suis désolé, le logement accueille {n} personnes au maximum : une personne de plus n'est pas possible.",
      dates_channel:
        "Demandez les nouvelles dates dans votre réservation sur {channel}, je vous y réponds tout de suite.",
      dates_direct: "Quelles dates vous conviendraient ? Je vérifie tout de suite.",
      cancel_channel:
        "Vous pouvez annuler depuis votre réservation sur {channel}. Les conditions d'annulation de votre réservation s'appliquent.",
      pets_yes: "Oui, votre animal est le bienvenu.",
      pets_no: "Je suis désolé, nous n'acceptons pas les animaux.",
      breakfast_yes: "Oui, le petit-déjeuner est compris.",
      breakfast_no: "Le petit-déjeuner n'est pas compris.",
      children_yes: "Oui, nous en avons et tout sera prêt à votre arrivée.",
      children_no: "Je suis désolé, nous n'en avons pas sur place : pensez à apporter le vôtre.",
      luggage_yes:
        "Oui, vous pouvez déposer vos bagages avant l'arrivée et les laisser après le départ.",
      luggage_no:
        "Je suis désolé, nous n'avons pas d'endroit pour garder les bagages avant l'arrivée ou après le départ.",
      invoice_details:
        "Bien sûr. Envoyez-moi le nom de l'entreprise, son adresse et son numéro de TVA, et je vous envoie la facture.",
      lost_look: "Merci de me l'avoir dit. Nous allons chercher et je vous tiens au courant.",
      problem_now:
        "Je suis désolé pour ce problème. Je m'en occupe tout de suite et je vous réécris dans quelques minutes.",
      problem_seen:
        "Je suis désolé pour ce problème. J'envoie quelqu'un et je vous dis quand il passe.",
      problem_try:
        "Je suis désolé pour ce problème. Essayez d'abord ceci, et dites-moi tout de suite si cela ne suffit pas :",
      your_code: "Votre code : {codes}",
      code_again:
        "Je suis désolé pour ce problème. Votre code est {codes}. Tapez-le encore une fois, lentement, et dites-moi tout de suite si la porte reste fermée.",
      way_later: "Je vous dirai comment entrer peu avant votre arrivée.",
      wifi_later:
        "Il y a le Wi-Fi. Vous recevrez le nom du réseau et le mot de passe peu avant votre arrivée.",
      we_have: "Oui, vous trouverez sur place :",
      has_things: "Oui, nous avons {things}.",
      booking_is: "Oui, nous avons bien votre réservation : du {date} au {until}.",
      hours_in: "L'arrivée se fait à partir de {time}.",
      hours_out: "Le départ se fait avant {time}.",
      address_is: "L'adresse est : {address}",
      will_answer: "J'ai bien vu votre question et je vous réponds très vite.",
      fixed: "Bonne nouvelle : c'est réparé. Dites-moi si quelque chose ne va toujours pas.",
      automatic_note:
        "Cette réponse a été envoyée automatiquement. Si elle ne vous aide pas, écrivez-nous et l'un de nous vous lira.",
      closing: "Dites-moi si vous avez besoin d'autre chose.",
    },
  },
  es: {
    greeting: (n) => (n ? `Hola, ${n}:` : "Hola:"),
    fields: { wifi_name: "Red", wifi_password: "Contraseña", emergency_phone: "Teléfono" }, // NOSONAR
    phrases: {
      early_yes: "Sí, puede entrar a partir de las {time}.",
      early_from:
        "Otros huéspedes salen esa mañana y necesitamos tiempo para limpiar: puede entrar a partir de las {time}.",
      early_no:
        "Lo siento, ese día no es posible entrar antes. El alojamiento estará listo a partir de las {time}.",
      arrival_ok: "Perfecto: puede entrar a partir de las {time}.",
      late_yes: "Sí, puede quedarse hasta las {time} el último día.",
      leave_ok: "Perfecto: puede salir cuando quiera hasta las {time}.",
      late_no_arrival:
        "Lo siento, ese día llegan otros huéspedes, así que la salida sigue siendo a las {time}.",
      late_no: "Lo siento, no es posible salir más tarde. La salida es a las {time}.",
      night_yes_direct:
        "Sí, la noche del {date} está libre y cuesta {price}, impuestos y gastos incluidos. ¿Quiere que la añada a su reserva?",
      night_yes_no_price: "Sí, la noche del {date} está libre. Enseguida le envío el precio.",
      night_yes_channel:
        "Sí, la noche del {date} está libre. Añádala a su reserva en {channel} y es suya.",
      night_no: "Lo siento, la noche del {date} no está disponible.",
      guest_yes: "Sí, una persona más no es problema: el alojamiento es para {n} personas.",
      guest_no:
        "Lo siento, el alojamiento es para {n} personas como máximo, así que no es posible una más.",
      dates_channel:
        "Pida las nuevas fechas en su reserva de {channel} y le respondo allí enseguida.",
      dates_direct: "¿Qué fechas le vendrían bien? Lo compruebo enseguida.",
      cancel_channel:
        "Puede cancelar desde su reserva en {channel}. Se aplican las condiciones de cancelación de su reserva.",
      pets_yes: "Sí, su mascota es bienvenida.",
      pets_no: "Lo siento, no admitimos mascotas.",
      breakfast_yes: "Sí, el desayuno está incluido.",
      breakfast_no: "El desayuno no está incluido.",
      children_yes: "Sí, tenemos y lo tendremos listo para su llegada.",
      children_no: "Lo siento, no tenemos en el alojamiento, así que traiga el suyo.",
      luggage_yes: "Sí, puede dejar el equipaje antes de la entrada y después de la salida.",
      luggage_no:
        "Lo siento, no tenemos dónde guardar el equipaje antes de la entrada ni después de la salida.",
      invoice_details:
        "Claro. Envíeme el nombre de la empresa, la dirección y el número fiscal, y le mando la factura.",
      lost_look: "Gracias por avisar. Lo buscamos y le digo algo.",
      problem_now:
        "Siento mucho lo ocurrido. Me pongo con ello ahora mismo y le escribo de nuevo en unos minutos.",
      problem_seen:
        "Siento mucho lo ocurrido. Envío a alguien para que lo mire y le digo cuándo pasará.",
      problem_try:
        "Siento mucho lo ocurrido. Pruebe primero esto y dígame enseguida si no funciona:",
      your_code: "Su código: {codes}",
      code_again:
        "Siento mucho lo ocurrido. Su código es {codes}. Márquelo otra vez, despacio, y dígame enseguida si la puerta sigue cerrada.",
      way_later: "Le diré cómo entrar poco antes de su llegada.",
      wifi_later:
        "Hay wifi. Recibirá el nombre de la red y la contraseña poco antes de su llegada.",
      we_have: "Sí, lo hay en el alojamiento:",
      has_things: "Sí, tenemos {things}.",
      booking_is: "Sí, tenemos su reserva: del {date} al {until}.",
      hours_in: "La entrada es a partir de las {time}.",
      hours_out: "La salida es hasta las {time}.",
      address_is: "La dirección es: {address}",
      will_answer: "He visto su pregunta y le respondo muy pronto.",
      fixed: "Buenas noticias: ya está arreglado. Dígame si algo sigue sin ir bien.",
      automatic_note:
        "Esta respuesta se ha enviado automáticamente. Si no le sirve, escríbanos y uno de nosotros lo leerá.",
      closing: "Dígame si necesita algo más.",
    },
  },
  pt: {
    greeting: (n) => (n ? `Olá ${n},` : "Olá,"),
    fields: { wifi_name: "Rede", wifi_password: "Palavra-passe", emergency_phone: "Telefone" },
    phrases: {
      early_yes: "Sim, pode entrar a partir das {time}.",
      early_from:
        "Outros hóspedes saem nessa manhã e precisamos de tempo para limpar: pode entrar a partir das {time}.",
      early_no:
        "Lamento, nesse dia não é possível entrar mais cedo. O alojamento está pronto a partir das {time}.",
      arrival_ok: "Está ótimo: pode entrar a partir das {time}.",
      late_yes: "Sim, pode ficar até às {time} no último dia.",
      leave_ok: "Está ótimo: pode sair quando quiser até às {time}.",
      late_no_arrival:
        "Lamento, nesse dia chegam outros hóspedes, por isso a saída mantém-se às {time}.",
      late_no: "Lamento, não é possível sair mais tarde. A saída é às {time}.",
      night_yes_direct:
        "Sim, a noite de {date} está livre e custa {price}, com impostos e taxas incluídos. Quer que a junte à sua reserva?",
      night_yes_no_price: "Sim, a noite de {date} está livre. Já lhe envio o preço.",
      night_yes_channel:
        "Sim, a noite de {date} está livre. Junte-a à sua reserva em {channel} e fica sua.",
      night_no: "Lamento, a noite de {date} não está disponível.",
      guest_yes: "Sim, mais uma pessoa não é problema: o alojamento recebe {n} pessoas.",
      guest_no:
        "Lamento, o alojamento recebe no máximo {n} pessoas, por isso não é possível mais uma.",
      dates_channel:
        "Peça as novas datas na sua reserva em {channel} e respondo-lhe lá de seguida.",
      dates_direct: "Que datas lhe dariam jeito? Verifico já.",
      cancel_channel:
        "Pode cancelar na sua reserva em {channel}. Aplicam-se as condições de cancelamento da reserva.",
      pets_yes: "Sim, o seu animal é bem-vindo.",
      pets_no: "Lamento, não aceitamos animais.",
      breakfast_yes: "Sim, o pequeno-almoço está incluído.",
      breakfast_no: "O pequeno-almoço não está incluído.",
      children_yes: "Sim, temos e estará tudo pronto quando chegar.",
      children_no: "Lamento, não temos no alojamento, por isso traga o seu.",
      luggage_yes: "Sim, pode deixar a bagagem antes da entrada e depois da saída.",
      luggage_no: "Lamento, não temos onde guardar bagagem antes da entrada nem depois da saída.",
      invoice_details:
        "Claro. Envie-me o nome da empresa, a morada e o número de contribuinte, e envio-lhe a fatura.",
      lost_look: "Obrigado por avisar. Vamos procurar e digo-lhe alguma coisa.",
      problem_now:
        "Lamento o sucedido. Estou a tratar disso agora mesmo e volto a escrever-lhe dentro de minutos.",
      problem_seen: "Lamento o sucedido. Vou enviar alguém para ver e digo-lhe quando passa.",
      problem_try: "Lamento o sucedido. Experimente primeiro isto e diga-me logo se não resultar:",
      your_code: "O seu código: {codes}",
      code_again:
        "Lamento o sucedido. O seu código é {codes}. Marque-o mais uma vez, devagar, e diga-me logo se a porta continuar fechada.",
      way_later: "Digo-lhe como entrar pouco antes da sua chegada.",
      wifi_later:
        "Há Wi-Fi. Vai receber o nome da rede e a palavra-passe pouco antes da sua chegada.",
      we_have: "Sim, há no alojamento:",
      has_things: "Sim, temos {things}.",
      booking_is: "Sim, temos a sua reserva: de {date} a {until}.",
      hours_in: "A entrada é a partir das {time}.",
      hours_out: "A saída é até às {time}.",
      address_is: "A morada é: {address}",
      will_answer: "Vi a sua pergunta e respondo-lhe muito em breve.",
      fixed: "Boas notícias: já está arranjado. Diga-me se ainda houver alguma coisa.",
      automatic_note:
        "Esta resposta foi enviada automaticamente. Se não ajudar, escreva-nos e um de nós vai ler.",
      closing: "Diga-me se precisar de mais alguma coisa.",
    },
  },
  it: {
    greeting: (n) => (n ? `Buongiorno ${n},` : "Buongiorno,"),
    fields: { wifi_name: "Rete", wifi_password: "Password", emergency_phone: "Telefono" },
    phrases: {
      early_yes: "Sì, potete entrare dalle {time}.",
      early_from:
        "Quella mattina partono altri ospiti e ci serve il tempo per pulire: potete entrare dalle {time}.",
      early_no:
        "Mi dispiace, quel giorno non è possibile entrare prima. L'alloggio è pronto dalle {time}.",
      arrival_ok: "Va benissimo: potete entrare dalle {time}.",
      late_yes: "Sì, l'ultimo giorno potete restare fino alle {time}.",
      leave_ok: "Va benissimo: potete partire quando volete entro le {time}.",
      late_no_arrival:
        "Mi dispiace, quel giorno arrivano altri ospiti, quindi il check-out resta alle {time}.",
      late_no: "Mi dispiace, non è possibile uscire più tardi. Il check-out è alle {time}.",
      night_yes_direct:
        "Sì, la notte del {date} è libera e costa {price}, tasse e costi inclusi. La aggiungo alla prenotazione?",
      night_yes_no_price: "Sì, la notte del {date} è libera. Vi mando subito il prezzo.",
      night_yes_channel:
        "Sì, la notte del {date} è libera. Aggiungetela alla prenotazione su {channel} ed è vostra.",
      night_no: "Mi dispiace, la notte del {date} non è disponibile.",
      guest_yes: "Sì, una persona in più va bene: l'alloggio ospita {n} persone.",
      guest_no:
        "Mi dispiace, l'alloggio ospita al massimo {n} persone, quindi una in più non è possibile.",
      dates_channel:
        "Chiedete le nuove date dalla prenotazione su {channel} e vi rispondo subito lì.",
      dates_direct: "Quali date andrebbero bene? Controllo subito.",
      cancel_channel:
        "Potete cancellare dalla prenotazione su {channel}. Valgono le condizioni di cancellazione della prenotazione.",
      pets_yes: "Sì, il vostro animale è il benvenuto.",
      pets_no: "Mi dispiace, non accettiamo animali.",
      breakfast_yes: "Sì, la colazione è inclusa.",
      breakfast_no: "La colazione non è inclusa.",
      children_yes: "Sì, l'abbiamo e sarà pronto al vostro arrivo.",
      children_no: "Mi dispiace, nell'alloggio non c'è, quindi portate il vostro.",
      luggage_yes: "Sì, potete lasciare i bagagli prima del check-in e dopo il check-out.",
      luggage_no:
        "Mi dispiace, non abbiamo un posto per i bagagli prima del check-in o dopo il check-out.",
      invoice_details:
        "Certo. Mandatemi il nome dell'azienda, l'indirizzo e la partita IVA, e vi invio la fattura.",
      lost_look: "Grazie per avermelo detto. Lo cerchiamo e vi faccio sapere.",
      problem_now:
        "Mi dispiace per il problema. Me ne occupo subito e vi riscrivo tra pochi minuti.",
      problem_seen:
        "Mi dispiace per il problema. Mando qualcuno a controllare e vi dico quando passa.",
      problem_try:
        "Mi dispiace per il problema. Provate prima così e scrivetemi subito se non funziona:",
      your_code: "Il vostro codice: {codes}",
      code_again:
        "Mi dispiace per il problema. Il vostro codice è {codes}. Digitatelo ancora una volta, lentamente, e ditemi subito se la porta resta chiusa.",
      way_later: "Vi dirò come entrare poco prima del vostro arrivo.",
      wifi_later:
        "C'è il Wi-Fi. Riceverete il nome della rete e la password poco prima del vostro arrivo.",
      we_have: "Sì, nell'alloggio c'è:",
      has_things: "Sì, abbiamo {things}.",
      booking_is: "Sì, abbiamo la vostra prenotazione: arrivo {date}, partenza {until}.",
      hours_in: "Il check-in è a partire dalle {time}.",
      hours_out: "Il check-out è entro le {time}.",
      address_is: "L'indirizzo è: {address}",
      will_answer: "Ho visto la vostra domanda e vi rispondo al più presto.",
      fixed: "Buone notizie: è sistemato. Ditemi se qualcosa ancora non va.",
      automatic_note:
        "Questa risposta è stata inviata automaticamente. Se non vi aiuta, scriveteci e uno di noi la leggerà.",
      closing: "Fatemi sapere se vi serve altro.",
    },
  },
  de: {
    greeting: (n) => (n ? `Hallo ${n},` : "Hallo,"),
    fields: { wifi_name: "Netzwerk", wifi_password: "Passwort", emergency_phone: "Telefon" },
    phrases: {
      early_yes: "Ja, Sie können ab {time} Uhr einchecken.",
      early_from:
        "An dem Morgen reisen andere Gäste ab und wir brauchen Zeit zum Reinigen: Sie können ab {time} Uhr einchecken.",
      early_no:
        "Es tut mir leid, an dem Tag ist ein früherer Check-in nicht möglich. Die Unterkunft ist ab {time} Uhr bereit.",
      arrival_ok: "Das passt gut: Sie können ab {time} Uhr einchecken.",
      late_yes: "Ja, am letzten Tag können Sie bis {time} Uhr bleiben.",
      leave_ok: "Das passt gut: Sie können bis {time} Uhr jederzeit abreisen.",
      late_no_arrival:
        "Es tut mir leid, an dem Tag kommen andere Gäste. Der Check-out bleibt um {time} Uhr.",
      late_no:
        "Es tut mir leid, ein späterer Check-out ist nicht möglich. Check-out ist um {time} Uhr.",
      night_yes_direct:
        "Ja, die Nacht vom {date} ist frei und kostet {price}, inklusive Steuern und Gebühren. Soll ich sie zu Ihrer Buchung hinzufügen?",
      night_yes_no_price: "Ja, die Nacht vom {date} ist frei. Den Preis schicke ich Ihnen gleich.",
      night_yes_channel:
        "Ja, die Nacht vom {date} ist frei. Fügen Sie sie in Ihrer Buchung bei {channel} hinzu, dann gehört sie Ihnen.",
      night_no: "Es tut mir leid, die Nacht vom {date} ist nicht verfügbar.",
      guest_yes: "Ja, eine Person mehr ist kein Problem: Die Unterkunft ist für {n} Personen.",
      guest_no:
        "Es tut mir leid, die Unterkunft ist für höchstens {n} Personen. Eine Person mehr ist nicht möglich.",
      dates_channel:
        "Bitte fragen Sie die neuen Daten in Ihrer Buchung bei {channel} an, ich antworte Ihnen dort sofort.",
      dates_direct: "Welche Daten würden Ihnen passen? Ich prüfe das sofort.",
      cancel_channel:
        "Sie können in Ihrer Buchung bei {channel} stornieren. Es gelten die Stornobedingungen Ihrer Buchung.",
      pets_yes: "Ja, Ihr Haustier ist willkommen.",
      pets_no: "Es tut mir leid, Haustiere sind bei uns nicht erlaubt.",
      breakfast_yes: "Ja, das Frühstück ist inbegriffen.",
      breakfast_no: "Das Frühstück ist nicht inbegriffen.",
      children_yes: "Ja, das haben wir und es steht bei Ihrer Ankunft bereit.",
      children_no:
        "Es tut mir leid, das haben wir in der Unterkunft nicht. Bitte bringen Sie Ihr eigenes mit.",
      luggage_yes: "Ja, Sie können Ihr Gepäck vor dem Check-in und nach dem Check-out abstellen.",
      luggage_no:
        "Es tut mir leid, vor dem Check-in und nach dem Check-out können wir kein Gepäck aufbewahren.",
      invoice_details:
        "Gern. Bitte schicken Sie mir Firmenname, Adresse und Steuernummer, dann sende ich Ihnen die Rechnung.",
      lost_look: "Danke für die Nachricht. Wir suchen danach und ich melde mich.",
      problem_now:
        "Das tut mir leid. Ich kümmere mich sofort darum und schreibe Ihnen in ein paar Minuten wieder.",
      problem_seen: "Das tut mir leid. Ich schicke jemanden vorbei und sage Ihnen, wann.",
      problem_try:
        "Das tut mir leid. Bitte versuchen Sie zuerst Folgendes und sagen Sie mir gleich, wenn es nicht hilft:",
      your_code: "Ihr Code: {codes}",
      code_again:
        "Das tut mir leid. Ihr Code ist {codes}. Geben Sie ihn bitte noch einmal langsam ein und sagen Sie mir sofort, falls die Tür zu bleibt.",
      way_later: "Wie Sie hineinkommen, schreibe ich Ihnen kurz vor Ihrer Anreise.",
      wifi_later: "Es gibt WLAN. Den Namen und das Passwort erhalten Sie kurz vor Ihrer Anreise.",
      we_have: "Ja, das gibt es hier:",
      has_things: "Ja, wir haben {things}.",
      booking_is: "Ja, Ihre Buchung ist bei uns eingetragen: {date} bis {until}.",
      hours_in: "Der Check-in ist ab {time} Uhr möglich.",
      hours_out: "Der Check-out ist bis {time} Uhr.",
      address_is: "Die Adresse lautet: {address}",
      will_answer: "Ich habe Ihre Frage gesehen und melde mich in Kürze.",
      fixed:
        "Gute Nachricht: Es ist repariert. Sagen Sie mir bitte, falls noch etwas nicht stimmt.",
      automatic_note:
        "Diese Antwort wurde automatisch gesendet. Wenn sie nicht hilft, schreiben Sie einfach zurück, dann liest es jemand von uns.",
      closing: "Sagen Sie mir gern, wenn Sie noch etwas brauchen.",
    },
  },
  nl: {
    greeting: (n) => (n ? `Hallo ${n},` : "Hallo,"),
    fields: { wifi_name: "Netwerk", wifi_password: "Wachtwoord", emergency_phone: "Telefoon" }, // NOSONAR
    phrases: {
      early_yes: "Ja, u kunt inchecken vanaf {time} uur.",
      early_from:
        "Die ochtend vertrekken andere gasten en we hebben tijd nodig om schoon te maken: u kunt inchecken vanaf {time} uur.",
      early_no:
        "Het spijt me, eerder inchecken kan die dag niet. De accommodatie is klaar vanaf {time} uur.",
      arrival_ok: "Dat is prima: u kunt inchecken vanaf {time} uur.",
      late_yes: "Ja, op uw laatste dag kunt u blijven tot {time} uur.",
      leave_ok: "Dat is prima: u kunt tot {time} uur vertrekken wanneer u wilt.",
      late_no_arrival:
        "Het spijt me, die dag komen er andere gasten, dus uitchecken blijft om {time} uur.",
      late_no: "Het spijt me, later uitchecken kan niet. Uitchecken is om {time} uur.",
      night_yes_direct:
        "Ja, de nacht van {date} is vrij en kost {price}, inclusief belastingen en kosten. Zal ik die aan uw boeking toevoegen?",
      night_yes_no_price: "Ja, de nacht van {date} is vrij. Ik stuur u zo de prijs.",
      night_yes_channel:
        "Ja, de nacht van {date} is vrij. Voeg die toe aan uw boeking op {channel}, dan is hij van u.",
      night_no: "Het spijt me, de nacht van {date} is niet beschikbaar.",
      guest_yes: "Ja, een persoon extra is prima: er is plaats voor {n} personen.",
      guest_no:
        "Het spijt me, er is plaats voor hoogstens {n} personen, dus een persoon extra kan niet.",
      dates_channel:
        "Vraag de nieuwe data aan in uw boeking op {channel}, dan antwoord ik u daar meteen.",
      dates_direct: "Welke data zouden u uitkomen? Ik kijk het meteen na.",
      cancel_channel:
        "U kunt annuleren in uw boeking op {channel}. De annuleringsvoorwaarden van uw boeking gelden.",
      pets_yes: "Ja, uw huisdier is welkom.",
      pets_no: "Het spijt me, huisdieren zijn bij ons niet toegestaan.",
      breakfast_yes: "Ja, het ontbijt is inbegrepen.",
      breakfast_no: "Het ontbijt is niet inbegrepen.",
      children_yes: "Ja, dat hebben we en het staat klaar als u aankomt.",
      children_no: "Het spijt me, dat hebben we daar niet, dus neem uw eigen mee.",
      luggage_yes: "Ja, u kunt uw bagage achterlaten voor het inchecken en na het uitchecken.",
      luggage_no:
        "Het spijt me, we kunnen geen bagage bewaren voor het inchecken of na het uitchecken.",
      invoice_details:
        "Natuurlijk. Stuur me de bedrijfsnaam, het adres en het btw-nummer, dan stuur ik u de factuur.",
      lost_look: "Bedankt voor het melden. We gaan ernaar zoeken en ik laat het u weten.",
      problem_now:
        "Het spijt me. Ik ben er nu meteen mee bezig en schrijf u over een paar minuten weer.",
      problem_seen: "Het spijt me. Ik stuur iemand langs en laat u weten wanneer.",
      problem_try:
        "Het spijt me. Probeer eerst dit en laat het me meteen weten als het niet helpt:",
      your_code: "Uw code: {codes}",
      code_again:
        "Het spijt me. Uw code is {codes}. Toets hem nog een keer rustig in en laat het me meteen weten als de deur dicht blijft.",
      way_later: "Kort voor uw aankomst laat ik u weten hoe u binnenkomt.",
      wifi_later: "Er is wifi. De naam en het wachtwoord krijgt u kort voor uw aankomst.",
      we_have: "Ja, dat is er:",
      has_things: "Ja, we hebben {things}.",
      booking_is: "Ja, we hebben uw boeking: {date} tot {until}.",
      hours_in: "Inchecken kan vanaf {time} uur.",
      hours_out: "Uitchecken kan tot {time} uur.",
      address_is: "Het adres is: {address}",
      will_answer: "Ik heb uw vraag gezien en kom er zo op terug.",
      fixed: "Goed nieuws: het is gemaakt. Laat het me weten als er nog iets niet goed is.",
      automatic_note:
        "Dit antwoord is automatisch verstuurd. Helpt het niet, schrijf dan terug en iemand van ons leest het.",
      closing: "Laat het me weten als u nog iets nodig hebt.",
    },
  },
  ar: {
    greeting: (n) => (n ? `مرحبًا ${n}،` : "مرحبًا،"),
    fields: { wifi_name: "الشبكة", wifi_password: "كلمة المرور", emergency_phone: "الهاتف" },
    phrases: {
      early_yes: "نعم، يمكنكم الدخول ابتداءً من الساعة {time}.",
      early_from:
        "يغادر ضيوف آخرون في ذلك الصباح ونحتاج وقتًا للتنظيف، لذلك يمكنكم الدخول ابتداءً من الساعة {time}.",
      early_no:
        "نعتذر، لا يمكن الدخول قبل الموعد في ذلك اليوم. المكان جاهز ابتداءً من الساعة {time}.",
      arrival_ok: "هذا مناسب: يمكنكم الدخول ابتداءً من الساعة {time}.",
      late_yes: "نعم، يمكنكم البقاء حتى الساعة {time} في اليوم الأخير.",
      leave_ok: "هذا مناسب: يمكنكم المغادرة في أي وقت حتى الساعة {time}.",
      late_no_arrival: "نعتذر، يصل ضيوف آخرون في ذلك اليوم، لذلك يبقى موعد المغادرة الساعة {time}.",
      late_no: "نعتذر، لا يمكن تأخير المغادرة. موعد المغادرة الساعة {time}.",
      night_yes_direct:
        "نعم، ليلة {date} متاحة وسعرها {price} شاملًا الضرائب والرسوم. هل أضيفها إلى حجزكم؟",
      night_yes_no_price: "نعم، ليلة {date} متاحة. سأرسل لكم السعر بعد قليل.",
      night_yes_channel: "نعم، ليلة {date} متاحة. أضيفوها إلى حجزكم على {channel} وتصبح لكم.",
      night_no: "نعتذر، ليلة {date} غير متاحة.",
      guest_yes: "نعم، لا مشكلة في شخص إضافي: المكان يتسع لعدد {n} أشخاص.",
      guest_no: "نعتذر، المكان يتسع لعدد {n} أشخاص على الأكثر، لذلك لا يمكن إضافة شخص آخر.",
      dates_channel: "اطلبوا التواريخ الجديدة من حجزكم على {channel} وسأرد عليكم هناك فورًا.",
      dates_direct: "ما التواريخ التي تناسبكم؟ سأتحقق منها فورًا.",
      cancel_channel: "يمكنكم الإلغاء من حجزكم على {channel}. وتطبق شروط الإلغاء الخاصة بحجزكم.",
      pets_yes: "نعم، حيوانكم الأليف مرحب به.",
      pets_no: "نعتذر، لا نستقبل الحيوانات الأليفة.",
      breakfast_yes: "نعم، الإفطار مشمول.",
      breakfast_no: "الإفطار غير مشمول.",
      children_yes: "نعم، لدينا ذلك وسيكون جاهزًا عند وصولكم.",
      children_no: "نعتذر، هذا غير متوفر في المكان، لذلك نرجو إحضاره معكم.",
      luggage_yes: "نعم، يمكنكم ترك الأمتعة قبل الدخول وبعد المغادرة.",
      luggage_no: "نعتذر، ليس لدينا مكان لحفظ الأمتعة قبل الدخول أو بعد المغادرة.",
      invoice_details:
        "بالتأكيد. أرسلوا لي اسم الشركة وعنوانها ورقمها الضريبي وسأرسل لكم الفاتورة.",
      lost_look: "شكرًا لإخباري. سنبحث عنه وأخبركم.",
      problem_now: "نعتذر عن هذه المشكلة. أعمل على حلها الآن وسأكتب لكم مجددًا خلال دقائق.",
      problem_seen: "نعتذر عن هذه المشكلة. سأرسل شخصًا لفحصها وأخبركم بالموعد.",
      problem_try: "نعتذر عن هذه المشكلة. جرّبوا هذا أولًا وأخبروني فورًا إن لم ينفع:",
      your_code: "رمزكم: {codes}",
      code_again:
        "نعتذر عن هذه المشكلة. رمزكم هو {codes}. أدخلوه مرة أخرى ببطء، وأخبروني فورًا إن بقي الباب مغلقًا.",
      way_later: "سأخبركم بطريقة الدخول قبل وصولكم بقليل.",
      wifi_later: "تتوفر خدمة الواي فاي. سيصلكم اسم الشبكة وكلمة المرور قبل وصولكم بقليل.",
      we_have: "نعم، يوجد في المكان:",
      has_things: "نعم، لدينا {things}.",
      booking_is: "نعم، حجزكم مسجل لدينا: من {date} إلى {until}.",
      hours_in: "تسجيل الدخول ابتداءً من الساعة {time}.",
      hours_out: "تسجيل الخروج حتى الساعة {time}.",
      address_is: "العنوان هو: {address}",
      will_answer: "رأيت سؤالكم وسأرد عليكم قريبًا.",
      fixed: "خبر سار: تم الإصلاح. أخبروني إذا بقي أي شيء غير سليم.",
      automatic_note: "أُرسل هذا الرد تلقائيًا. إذا لم يفدكم فاكتبوا لنا وسيقرؤه أحدنا.",
      closing: "أخبروني إذا احتجتم إلى أي شيء آخر.",
    },
  },
};

export const isReplyLanguage = (l: string | null | undefined): l is ReplyLanguage =>
  (REPLY_LANGUAGES as readonly string[]).includes(l ?? "");

/** "de" for "de-AT"; English when the language is not one we write. */
export const replyLanguage = (...candidates: Array<string | null | undefined>): ReplyLanguage => {
  for (const c of candidates) {
    const short = c?.slice(0, 2).toLowerCase();
    if (isReplyLanguage(short)) return short;
  }
  return "en";
};

/** Digits stay Latin in Arabic, as everywhere else in the product. */
const tag = (l: ReplyLanguage): string => (l === "ar" ? "ar-u-nu-latn" : l === "en" ? "en-GB" : l);

const day = (iso: string, l: ReplyLanguage): string =>
  plainDate(
    new Intl.DateTimeFormat(tag(l), { day: "numeric", month: "long", timeZone: "UTC" }),
    new Date(`${iso}T00:00:00Z`),
  );

const price = (minor: number, currency: string, l: ReplyLanguage): string => {
  const f = new Intl.NumberFormat(tag(l), { style: "currency", currency });
  const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
  const major = minor / 10 ** digits;
  // "€85", not "€85.00", when there are no cents to talk about
  return Number.isInteger(major)
    ? new Intl.NumberFormat(tag(l), {
        style: "currency",
        currency,
        maximumFractionDigits: 0,
        minimumFractionDigits: 0,
      }).format(major)
    : f.format(major);
};

/** One sentence for the guest, with its hours, dates and amounts written their way. */
export function sayToGuest(
  phrase: AnswerPhrase | "fixed" | "automatic_note" | "closing",
  params: PhraseParams,
  o: { language: ReplyLanguage; currency: string },
): string {
  const book = BOOKS[o.language];
  const key: Phrase =
    phrase === "night_yes_direct" && params.priceMinor === undefined
      ? "night_yes_no_price"
      : phrase;
  const values: Record<string, string> = {
    ...(params.time ? { time: params.time } : {}),
    ...(params.date ? { date: day(params.date, o.language) } : {}),
    ...(params.until ? { until: day(params.until, o.language) } : {}),
    ...(params.has ? { things: thingsIn(params.has, o.language, tag(o.language)) } : {}),
    ...(params.priceMinor !== undefined
      ? { price: price(params.priceMinor, o.currency, o.language) }
      : {}),
    ...(params.n !== undefined ? { n: String(params.n) } : {}),
    ...(params.channel ? { channel: params.channel } : {}),
    ...(params.codes ? { codes: doorCodesText(params.codes, o.language) } : {}),
    ...(params.address ? { address: params.address } : {}),
  };
  return book.phrases[key].replace(/\{(\w+)\}/g, (whole, k: string) => values[k] ?? whole);
}

/** The glue around a draft: the greeting with the guest's first name, the labels, the closing. */
export function replyGlue(language: ReplyLanguage, firstName: string | null): ReplyPhrases {
  const book = BOOKS[language];
  return {
    greeting: book.greeting(firstName),
    closing: book.phrases.closing,
    fieldLabels: book.fields,
  };
}
