/**
 * What the people who clean read in a mail (spec 08 §8.7a), in the five languages their page
 * speaks. Read on a phone between two flats: where, when, and what changed.
 */

export type CleanerNotice =
  | "link"
  | "task_new"
  | "task_changed"
  | "task_cancelled"
  | "task_given_away"
  | "guests_left"
  | "cleans_tomorrow";

export interface CleanerCopy {
  linkHint: string;
  button: string;
  linkButton: string;
  where: string;
  /** The hours of a clean, with and without somebody arriving after it. */
  between: string;
  after: string;
  /** Under a job that is new to them. */
  cannot: string;
  why: string;
  notices: Record<CleanerNotice, { subject: string; text: string }>;
}

export const CLEANER: Record<"en" | "fr" | "es" | "pt" | "ar", CleanerCopy> = {
  en: {
    linkHint: "If the button does not work, open this address:",
    button: "Open my jobs",
    linkButton: "Open my page",
    where: "Address",
    between: "From {from}, to be finished by {to}.",
    after: "Any time from {from}.",
    cannot: "If you cannot do it, say so on your page, so that somebody else can go.",
    why: "You get this because you clean for {host}.",
    notices: {
      link: {
        subject: "{host}: your page for cleaning",
        text: "Hello {name},\n\n{host} asks you to clean for them. Your page shows which homes, on which days and when, and how to get in. You need no account and no password.\n\nThe page is only for you: anybody who has its address can open it.",
      },
      task_new: { subject: "{property}: a clean for you on {date}", text: "{hours}" },
      task_changed: {
        subject: "{property}: your clean on {date} changed",
        text: "The time is a different one now.\n\n{hours}",
      },
      task_cancelled: {
        subject: "{property}: no clean on {date} after all",
        text: "The booking changed, so you do not need to go.",
      },
      task_given_away: {
        subject: "{property}: somebody else cleans on {date}",
        text: "You do not need to go.",
      },
      guests_left: {
        subject: "{property} is empty, you can start",
        text: "The guests wrote that they have left.",
      },
      cleans_tomorrow: { subject: "Tomorrow, {date}: your cleans", text: "{list}" },
    },
  },
  fr: {
    linkHint: "Si le bouton ne fonctionne pas, ouvrez cette adresse :",
    button: "Voir mes ménages",
    linkButton: "Ouvrir ma page",
    where: "Adresse",
    between: "À partir de {from}, à terminer avant {to}.",
    after: "À partir de {from}, à l’heure de votre choix.",
    cannot:
      "Si vous ne pouvez pas, dites-le sur votre page, pour que quelqu’un d’autre puisse y aller.",
    why: "Vous recevez ce message parce que vous faites le ménage pour {host}.",
    notices: {
      link: {
        subject: "{host} : votre page de ménage",
        text: "Bonjour {name},\n\n{host} vous demande de faire le ménage. Votre page montre dans quels logements, quels jours et à quelle heure, et comment entrer. Il ne faut ni compte ni mot de passe.\n\nCette page est pour vous seulement : toute personne qui a son adresse peut l’ouvrir.",
      },
      task_new: { subject: "{property} : un ménage pour vous le {date}", text: "{hours}" },
      task_changed: {
        subject: "{property} : votre ménage du {date} a changé",
        text: "L’horaire n’est plus le même.\n\n{hours}",
      },
      task_cancelled: {
        subject: "{property} : finalement pas de ménage le {date}",
        text: "La réservation a changé, vous n’avez pas besoin d’y aller.",
      },
      task_given_away: {
        subject: "{property} : quelqu’un d’autre fait le ménage le {date}",
        text: "Vous n’avez pas besoin d’y aller.",
      },
      guests_left: {
        subject: "{property} est vide, vous pouvez commencer",
        text: "Les voyageurs ont écrit qu’ils sont partis.",
      },
      cleans_tomorrow: { subject: "Demain, {date} : vos ménages", text: "{list}" },
    },
  },
  es: {
    linkHint: "Si el botón no funciona, abra esta dirección:",
    button: "Ver mis limpiezas",
    linkButton: "Abrir mi página",
    where: "Dirección",
    between: "Desde las {from}, terminada antes de las {to}.",
    after: "A partir de las {from}, a la hora que prefiera.",
    cannot: "Si no puede, dígalo en su página, para que pueda ir otra persona.",
    why: "Recibe este mensaje porque limpia para {host}.",
    notices: {
      link: {
        subject: "{host}: su página de limpiezas",
        text: "Hola, {name}:\n\n{host} le pide que limpie para ellos. Su página muestra qué alojamientos, qué días y a qué hora, y cómo entrar. No necesita cuenta ni contraseña.\n\nLa página es solo para usted: cualquiera que tenga su dirección puede abrirla.",
      },
      task_new: { subject: "{property}: una limpieza para usted el {date}", text: "{hours}" },
      task_changed: {
        subject: "{property}: su limpieza del {date} ha cambiado",
        text: "El horario ya no es el mismo.\n\n{hours}",
      },
      task_cancelled: {
        subject: "{property}: al final no hay limpieza el {date}",
        text: "La reserva ha cambiado, así que no hace falta que vaya.",
      },
      task_given_away: {
        subject: "{property}: otra persona limpia el {date}",
        text: "No hace falta que vaya.",
      },
      guests_left: {
        subject: "{property} está vacío, puede empezar",
        text: "Los huéspedes han escrito que ya se han ido.",
      },
      cleans_tomorrow: { subject: "Mañana, {date}: sus limpiezas", text: "{list}" },
    },
  },
  pt: {
    linkHint: "Se o botão não funcionar, abra este endereço:",
    button: "Ver as minhas limpezas",
    linkButton: "Abrir a minha página",
    where: "Morada",
    between: "A partir das {from}, para terminar antes das {to}.",
    after: "A partir das {from}, à hora que preferir.",
    cannot: "Se não puder, diga-o na sua página, para que outra pessoa possa ir.",
    why: "Recebe esta mensagem porque faz limpezas para {host}.",
    notices: {
      link: {
        subject: "{host}: a sua página de limpezas",
        text: "Olá, {name}!\n\n{host} pede-lhe que faça limpezas. A sua página mostra em que casas, em que dias e a que horas, e como entrar. Não precisa de conta nem de palavra-passe.\n\nA página é só para si: quem tiver o endereço pode abri-la.",
      },
      task_new: { subject: "{property}: uma limpeza para si, {date}", text: "{hours}" },
      task_changed: {
        subject: "{property}: a sua limpeza de {date} mudou",
        text: "O horário já não é o mesmo.\n\n{hours}",
      },
      task_cancelled: {
        subject: "{property}: afinal não há limpeza, {date}",
        text: "A reserva mudou, por isso não precisa de ir.",
      },
      task_given_away: {
        subject: "{property}: outra pessoa faz a limpeza, {date}",
        text: "Não precisa de ir.",
      },
      guests_left: {
        subject: "{property} está livre, pode começar",
        text: "Os hóspedes escreveram que já saíram.",
      },
      cleans_tomorrow: { subject: "Amanhã, {date}: as suas limpezas", text: "{list}" },
    },
  },
  ar: {
    linkHint: "إذا لم يعمل الزر، افتحوا هذا العنوان:",
    button: "عرض مهام التنظيف",
    linkButton: "فتح صفحتي",
    where: "العنوان",
    between: "ابتداءً من {from}، على أن ينتهي قبل {to}.",
    after: "في أي وقت بعد {from}.",
    cannot: "إذا تعذّر عليكم ذلك، فأخبرونا من صفحتكم ليذهب شخص آخر.",
    why: "وصلتكم هذه الرسالة لأنكم تتولّون التنظيف لدى {host}.",
    notices: {
      link: {
        subject: "{host}: صفحتكم الخاصة بالتنظيف",
        text: "مرحبًا {name}،\n\nيطلب منكم {host} تولّي التنظيف. تعرض صفحتكم الأماكن والأيام والمواعيد وطريقة الدخول. لا تحتاجون إلى حساب ولا إلى كلمة مرور.\n\nهذه الصفحة لكم وحدكم: من يملك عنوانها يستطيع فتحها.",
      },
      task_new: { subject: "{property}: مهمة تنظيف لكم يوم {date}", text: "{hours}" },
      task_changed: {
        subject: "{property}: تغيّر موعد التنظيف يوم {date}",
        text: "الموعد لم يعد نفسه.\n\n{hours}",
      },
      task_cancelled: {
        subject: "{property}: لا حاجة إلى التنظيف يوم {date}",
        text: "تغيّر الحجز، فلا داعي للذهاب.",
      },
      task_given_away: {
        subject: "{property}: شخص آخر يتولّى التنظيف يوم {date}",
        text: "لا داعي للذهاب.",
      },
      guests_left: {
        subject: "{property} فارغ، يمكنكم البدء",
        text: "كتب الضيوف أنهم غادروا.",
      },
      cleans_tomorrow: { subject: "غدًا، {date}: مهام التنظيف لديكم", text: "{list}" },
    },
  },
};
