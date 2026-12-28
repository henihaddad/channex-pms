import type { AutomationRule, AutomationTrigger, AutopilotLanguage } from "@pms/core";

/**
 * The messages nearly every host ends up writing (spec 09 §9.5a), from booking to goodbye, in the
 * languages guests are written to. They are templates like any other once they are switched on.
 *
 * Everything that not every listing has is an optional part, `[[ … ]]`: a message is never held
 * back because nobody wrote down where to park. Nothing in them sells anything, because most
 * guests read them on a channel (AUTO-7), and nobody is asked for a good review, only for one.
 */
export type ReadyKey =
  "booked" | "arriving" | "door" | "settled" | "long" | "leaving" | "goodbye" | "cancelled";

export interface ReadyMessagePlan {
  key: ReadyKey;
  category: string;
  trigger: AutomationTrigger;
  offsetDays?: number;
  atLocalTime?: string;
  conditions?: AutomationRule["conditions"];
  /** Another rule for the same moment of the stay does this job already. */
  fits: (r: Pick<AutomationRule, "trigger" | "conditions">) => boolean;
}

const on =
  (...triggers: AutomationTrigger[]) =>
  (r: Pick<AutomationRule, "trigger">): boolean =>
    triggers.includes(r.trigger);

/** In the order in which a guest gets them. */
export const READY_MESSAGES: readonly ReadyMessagePlan[] = [
  {
    key: "booked",
    category: "booking",
    trigger: "booking_confirmed",
    fits: on("booking_confirmed"),
  },
  {
    key: "arriving",
    category: "arrival",
    trigger: "before_arrival",
    offsetDays: 3,
    atLocalTime: "10:00",
    fits: on("before_arrival"),
  },
  { key: "door", category: "arrival", trigger: "access_window", fits: on("access_window") },
  {
    key: "settled",
    category: "stay",
    trigger: "after_arrival",
    offsetDays: 1,
    atLocalTime: "10:00",
    fits: on("after_arrival", "checked_in"),
  },
  {
    key: "long",
    category: "stay",
    trigger: "mid_stay",
    atLocalTime: "11:00",
    conditions: { minNights: 7 },
    fits: on("mid_stay"),
  },
  {
    key: "leaving",
    category: "departure",
    trigger: "before_departure",
    offsetDays: 1,
    atLocalTime: "17:00",
    fits: on("before_departure", "checkout_day"),
  },
  {
    key: "goodbye",
    category: "departure",
    trigger: "after_departure",
    offsetDays: 1,
    atLocalTime: "11:00",
    fits: on("after_departure"),
  },
  {
    key: "cancelled",
    category: "booking",
    trigger: "booking_cancelled",
    fits: on("booking_cancelled"),
  },
];

const TEXTS: Record<AutopilotLanguage, Record<ReadyKey, string>> = {
  en: {
    booked: `Hello {{guest.first_name}},

Thank you for booking {{property.name}}! We look forward to having you from {{booking.arrival}} to {{booking.departure}}.

A few days before you arrive you will hear from us again, with everything you need. If you have a question before then, just write back.`,
    arriving: `Hello {{guest.first_name}},

Not long now! This is what you need for {{booking.arrival}}.

[[Address: {{property.address}}]]
[[Check-in: from {{property.check_in_time}}]]

[[Getting in: {{guide.arrival}}]]

[[Parking: {{guide.parking}}]]

Around what time do you think you will arrive?`,
    door: `Hello {{guest.first_name}},

Your door code for {{property.name}} is {{access.code}}. It works from {{access.valid_from}}.

[[{{unit.access_instructions}}]]

[[If something does not work, call us on {{property.contact_phone}}.]]

Have a good trip!`,
    settled: `Good morning {{guest.first_name}},

We hope you slept well. Is everything as you expected? If something is missing or does not work, tell us now and we will see to it.

[[The Wi-Fi is {{guide.wifi_name}}, and the password is {{guide.wifi_password}}.]]

Enjoy your stay!`,
    long: `Hello {{guest.first_name}},

You have been with us for a few days now. Is everything all right at {{property.name}}? If there is anything we can do for you, just write back.`,
    leaving: `Hello {{guest.first_name}},

Your stay at {{property.name}} ends on {{booking.departure}}. [[Please leave by {{property.check_out_time}}.]]

[[{{guide.departure}}]]

Have a safe journey!`,
    goodbye: `Hello {{guest.first_name}},

Thank you for staying at {{property.name}}. We hope you got home well.

If you have a minute, please write a review: a few honest words help the next guests to choose. And if something was not right, tell us here as well, so that we can do better.

We would be happy to see you again!`,
    cancelled: `Hello {{guest.first_name}},

Your booking at {{property.name}} from {{booking.arrival}} to {{booking.departure}} is cancelled. If you have a question about it, just write back.

If your plans change again, we would be happy to hear from you.`,
  },
  fr: {
    booked: `Bonjour {{guest.first_name}},

Merci d’avoir réservé {{property.name}} ! Nous nous réjouissons de vous recevoir du {{booking.arrival}} au {{booking.departure}}.

Nous vous écrirons de nouveau quelques jours avant votre arrivée, avec tout ce qu’il vous faut. Si vous avez une question d’ici là, répondez simplement à ce message.`,
    arriving: `Bonjour {{guest.first_name}},

C’est bientôt ! Voici ce qu’il vous faut pour le {{booking.arrival}}.

[[Adresse : {{property.address}}]]
[[Arrivée : à partir de {{property.check_in_time}}]]

[[Pour entrer : {{guide.arrival}}]]

[[Pour vous garer : {{guide.parking}}]]

Vers quelle heure pensez-vous arriver ?`,
    door: `Bonjour {{guest.first_name}},

Le code de la porte de {{property.name}} est {{access.code}}. Il fonctionne à partir du {{access.valid_from}}.

[[{{unit.access_instructions}}]]

[[Si quelque chose ne marche pas, appelez-nous au {{property.contact_phone}}.]]

Bon voyage !`,
    settled: `Bonjour {{guest.first_name}},

Nous espérons que vous avez bien dormi. Tout est-il comme vous l’attendiez ? S’il manque quelque chose ou si quelque chose ne marche pas, dites-le-nous dès maintenant et nous nous en occupons.

[[Le Wi-Fi s’appelle {{guide.wifi_name}} et le mot de passe est {{guide.wifi_password}}.]]

Bon séjour !`,
    long: `Bonjour {{guest.first_name}},

Vous êtes chez nous depuis quelques jours. Tout va bien à {{property.name}} ? Si nous pouvons faire quelque chose pour vous, répondez simplement à ce message.`,
    leaving: `Bonjour {{guest.first_name}},

Votre séjour à {{property.name}} se termine le {{booking.departure}}. [[Merci de libérer le logement avant {{property.check_out_time}}.]]

[[{{guide.departure}}]]

Bon retour !`,
    goodbye: `Bonjour {{guest.first_name}},

Merci d’avoir séjourné à {{property.name}}. Nous espérons que votre retour s’est bien passé.

Si vous avez une minute, laissez-nous un commentaire : quelques mots sincères aident les prochains voyageurs à choisir. Et si quelque chose n’allait pas, dites-le-nous aussi ici, pour que nous puissions faire mieux.

Nous serions heureux de vous revoir !`,
    cancelled: `Bonjour {{guest.first_name}},

Votre réservation à {{property.name}} du {{booking.arrival}} au {{booking.departure}} est annulée. Si vous avez une question à ce sujet, répondez simplement à ce message.

Si vos projets changent de nouveau, nous serions heureux d’avoir de vos nouvelles.`,
  },
  es: {
    booked: `Hola, {{guest.first_name}}:

¡Gracias por reservar {{property.name}}! Será un placer recibirle del {{booking.arrival}} al {{booking.departure}}.

Unos días antes de su llegada le escribiremos de nuevo con todo lo que necesita. Si tiene alguna pregunta antes, responda a este mensaje.`,
    arriving: `Hola, {{guest.first_name}}:

¡Ya falta poco! Esto es lo que necesita para el {{booking.arrival}}.

[[Dirección: {{property.address}}]]
[[Entrada: a partir de las {{property.check_in_time}}]]

[[Cómo entrar: {{guide.arrival}}]]

[[Dónde aparcar: {{guide.parking}}]]

¿A qué hora cree que llegará, más o menos?`,
    door: `Hola, {{guest.first_name}}:

El código de la puerta de {{property.name}} es {{access.code}}. Funciona a partir del {{access.valid_from}}.

[[{{unit.access_instructions}}]]

[[Si algo no funciona, llámenos al {{property.contact_phone}}.]]

¡Buen viaje!`,
    settled: `Buenos días, {{guest.first_name}}:

Esperamos que haya dormido bien. ¿Está todo como esperaba? Si falta algo o algo no funciona, díganoslo ahora y nos ocupamos de ello.

[[La red Wi-Fi es {{guide.wifi_name}} y la contraseña es {{guide.wifi_password}}.]]

¡Que disfrute de su estancia!`,
    long: `Hola, {{guest.first_name}}:

Ya lleva unos días con nosotros. ¿Va todo bien en {{property.name}}? Si podemos hacer algo por usted, responda a este mensaje.`,
    leaving: `Hola, {{guest.first_name}}:

Su estancia en {{property.name}} termina el {{booking.departure}}. [[Por favor, deje el alojamiento antes de las {{property.check_out_time}}.]]

[[{{guide.departure}}]]

¡Buen viaje de vuelta!`,
    goodbye: `Hola, {{guest.first_name}}:

Gracias por alojarse en {{property.name}}. Esperamos que haya llegado bien a casa.

Si tiene un minuto, escriba una reseña: unas palabras sinceras ayudan a los próximos huéspedes a elegir. Y si algo no estuvo bien, cuéntenoslo también aquí para que podamos mejorar.

¡Nos encantaría volver a verle!`,
    cancelled: `Hola, {{guest.first_name}}:

Su reserva en {{property.name}} del {{booking.arrival}} al {{booking.departure}} está cancelada. Si tiene alguna pregunta, responda a este mensaje.

Si sus planes vuelven a cambiar, estaremos encantados de saber de usted.`,
  },
  pt: {
    booked: `Olá, {{guest.first_name}},

Agradecemos a sua reserva em {{property.name}}! Esperamos por si de {{booking.arrival}} a {{booking.departure}}.

Voltamos a escrever alguns dias antes da sua chegada, com tudo o que precisa. Se tiver alguma pergunta até lá, basta responder a esta mensagem.`,
    arriving: `Olá, {{guest.first_name}},

Já falta pouco! Aqui está o que precisa para {{booking.arrival}}.

[[Morada: {{property.address}}]]
[[Check-in: a partir das {{property.check_in_time}}]]

[[Como entrar: {{guide.arrival}}]]

[[Estacionamento: {{guide.parking}}]]

A que horas pensa chegar, mais ou menos?`,
    door: `Olá, {{guest.first_name}},

O código da porta de {{property.name}} é {{access.code}}. Funciona a partir de {{access.valid_from}}.

[[{{unit.access_instructions}}]]

[[Se alguma coisa não funcionar, ligue para {{property.contact_phone}}.]]

Boa viagem!`,
    settled: `Bom dia, {{guest.first_name}},

Esperamos que tenha dormido bem. Está tudo como esperava? Se faltar alguma coisa ou algo não funcionar, diga-nos agora e tratamos disso.

[[A rede Wi-Fi é {{guide.wifi_name}} e a palavra-passe é {{guide.wifi_password}}.]]

Boa estadia!`,
    long: `Olá, {{guest.first_name}},

Já está connosco há alguns dias. Está tudo bem em {{property.name}}? Se pudermos fazer alguma coisa por si, basta responder a esta mensagem.`,
    leaving: `Olá, {{guest.first_name}},

A sua estadia em {{property.name}} está a chegar ao fim ({{booking.departure}}). [[Por favor, saia até às {{property.check_out_time}}.]]

[[{{guide.departure}}]]

Boa viagem de regresso!`,
    goodbye: `Olá, {{guest.first_name}},

Agradecemos a sua estadia em {{property.name}}. Esperamos que tenha chegado bem a casa.

Se tiver um minuto, escreva uma avaliação: algumas palavras sinceras ajudam os próximos hóspedes a escolher. E se alguma coisa não correu bem, diga-nos também aqui, para podermos melhorar.

Esperamos por si numa próxima vez!`,
    cancelled: `Olá, {{guest.first_name}},

A sua reserva em {{property.name}}, de {{booking.arrival}} a {{booking.departure}}, está cancelada. Se tiver alguma pergunta, basta responder a esta mensagem.

Se os seus planos voltarem a mudar, teremos todo o gosto em ter notícias suas.`,
  },
  ar: {
    booked: `مرحبًا {{guest.first_name}}،

شكرًا لحجزك {{property.name}}! يسعدنا استقبالك من {{booking.arrival}} إلى {{booking.departure}}.

سنكتب إليك مجددًا قبل وصولك ببضعة أيام بكل ما تحتاج إليه. وإن كان لديك سؤال قبل ذلك، فيكفي أن ترد على هذه الرسالة.`,
    arriving: `مرحبًا {{guest.first_name}}،

اقترب الموعد! إليك ما تحتاج إليه ليوم {{booking.arrival}}.

[[العنوان: {{property.address}}]]
[[تسجيل الوصول: ابتداءً من {{property.check_in_time}}]]

[[كيفية الدخول: {{guide.arrival}}]]

[[موقف السيارات: {{guide.parking}}]]

في أي ساعة تقريبًا تتوقع الوصول؟`,
    door: `مرحبًا {{guest.first_name}}،

رمز باب {{property.name}} هو {{access.code}}، ويعمل ابتداءً من {{access.valid_from}}.

[[{{unit.access_instructions}}]]

[[إن واجهتك مشكلة، فاتصل بنا على {{property.contact_phone}}.]]

رحلة سعيدة!`,
    settled: `صباح الخير {{guest.first_name}}،

نأمل أنك نمت جيدًا. هل كل شيء كما توقعت؟ إن كان هناك شيء ناقص أو لا يعمل، فأخبرنا الآن وسنتولى الأمر.

[[شبكة الواي فاي هي {{guide.wifi_name}} وكلمة المرور {{guide.wifi_password}}.]]

إقامة سعيدة!`,
    long: `مرحبًا {{guest.first_name}}،

مضت بضعة أيام على إقامتك لدينا. هل كل شيء على ما يرام في {{property.name}}؟ إن كان بوسعنا أن نفعل شيئًا من أجلك، فيكفي أن ترد على هذه الرسالة.`,
    leaving: `مرحبًا {{guest.first_name}}،

تنتهي إقامتك في {{property.name}} يوم {{booking.departure}}. [[نرجو المغادرة قبل الساعة {{property.check_out_time}}.]]

[[{{guide.departure}}]]

نتمنى لك عودة آمنة!`,
    goodbye: `مرحبًا {{guest.first_name}}،

شكرًا لإقامتك في {{property.name}}. نأمل أنك وصلت إلى بيتك بسلامة.

إن كان لديك دقيقة، فاكتب لنا تقييمًا: كلمات صادقة قليلة تساعد الضيوف القادمين على الاختيار. وإن كان هناك ما لم يعجبك، فأخبرنا به هنا أيضًا كي نتحسن.

يسعدنا أن نراك مجددًا!`,
    cancelled: `مرحبًا {{guest.first_name}}،

أُلغي حجزك في {{property.name}} من {{booking.arrival}} إلى {{booking.departure}}. إن كان لديك سؤال عن ذلك، فيكفي أن ترد على هذه الرسالة.

وإن تغيرت خططك مجددًا، فسيسعدنا أن نسمع منك.`,
  },
};

export const readyMessage = (language: AutopilotLanguage, key: ReadyKey): string =>
  TEXTS[language][key];
