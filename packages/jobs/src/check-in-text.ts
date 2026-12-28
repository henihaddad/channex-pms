import type { AutopilotLanguage } from "@pms/core";

/**
 * What a guest is written about the online check-in (spec 10 §10.6a), as message templates:
 * the ready-made automatic messages start from these, one per language, and the button on the
 * check-in board sends the same words. No name of an authority and no reason in them: the page
 * behind the link says what is asked and why, for the country the listing is in.
 */
export type CheckInMessage = "invite" | "remind";
export const CHECK_IN_MESSAGES: readonly CheckInMessage[] = ["invite", "remind"];

interface Words {
  invite: string;
  remind: string;
  /** Where the door code waits for it. */
  code: string;
  bye: Record<CheckInMessage, string>;
}

const WORDS: Record<AutopilotLanguage, Words> = {
  en: {
    invite: `Hello {{guest.first_name}},

Please check in online before you come to {{property.name}}. It takes about two minutes, and you can stop and go on later:
{{stay.check_in}}`,
    remind: `Hello {{guest.first_name}},

Your online check-in for {{property.name}} is not finished yet. You can go on here:
{{stay.check_in}}`,
    code: "The door code comes as soon as it is done.",
    bye: { invite: "See you soon!", remind: "Thank you!" },
  },
  fr: {
    invite: `Bonjour {{guest.first_name}},

Merci de vous enregistrer en ligne avant votre arrivée à {{property.name}}. Cela prend environ deux minutes, et vous pouvez vous arrêter et reprendre plus tard :
{{stay.check_in}}`,
    remind: `Bonjour {{guest.first_name}},

Votre enregistrement en ligne pour {{property.name}} n’est pas encore terminé. Vous pouvez continuer ici :
{{stay.check_in}}`,
    code: "Le code de la porte vous est envoyé dès que c’est fait.",
    bye: { invite: "À bientôt !", remind: "Merci !" },
  },
  es: {
    invite: `Hola, {{guest.first_name}}:

Por favor, haga el registro en línea antes de llegar a {{property.name}}. Se tarda unos dos minutos, y puede parar y seguir más tarde:
{{stay.check_in}}`,
    remind: `Hola, {{guest.first_name}}:

Su registro en línea para {{property.name}} todavía no está completo. Puede continuar aquí:
{{stay.check_in}}`,
    code: "El código de la puerta le llega en cuanto lo termine.",
    bye: { invite: "¡Hasta pronto!", remind: "¡Gracias!" },
  },
  pt: {
    invite: `Olá, {{guest.first_name}},

Por favor, faça o check-in online antes de chegar a {{property.name}}. Demora cerca de dois minutos, e pode parar e continuar mais tarde:
{{stay.check_in}}`,
    remind: `Olá, {{guest.first_name}},

O seu check-in online para {{property.name}} ainda não está completo. Pode continuar aqui:
{{stay.check_in}}`,
    code: "O código da porta chega assim que terminar.",
    bye: { invite: "Até breve!", remind: "Agradecemos!" },
  },
  ar: {
    invite: `مرحبًا {{guest.first_name}}،

نرجو إتمام تسجيل الوصول عبر الإنترنت قبل قدومك إلى {{property.name}}. يستغرق ذلك نحو دقيقتين، ويمكنك التوقف ثم المتابعة لاحقًا:
{{stay.check_in}}`,
    remind: `مرحبًا {{guest.first_name}}،

لم يكتمل بعد تسجيل وصولك عبر الإنترنت إلى {{property.name}}. يمكنك المتابعة من هنا:
{{stay.check_in}}`,
    code: "يصلك رمز الباب فور إتمامه.",
    bye: { invite: "إلى اللقاء قريبًا!", remind: "شكرًا لك!" },
  },
};

/** A template body: the words, the link, and what waits for it. */
export function checkInMessage(
  language: AutopilotLanguage,
  which: CheckInMessage,
  holdsCode: boolean,
): string {
  const w = WORDS[language];
  return [w[which], ...(holdsCode ? [w.code] : []), w.bye[which]].join("\n\n");
}
