import { filler } from "./fill.js";
import type { LinkLanguage } from "./types.js";

/**
 * What goes along with a link of somebody's own (spec 08 §8.7a), in their language: in a chat, where
 * somebody of the office sends it themselves, and as a letter. It says at once who it is from and
 * what it opens, because nobody should press an address out of nowhere.
 */

/** What a link opens: the cleans of a cleaner, the repairs of a technician. */
export type LinkWork = "cleans" | "repairs";

interface LinkWords {
  /** One message of a chat; the address comes after it, on a line of its own. */
  chat: Record<LinkWork, string>;
  letter: {
    hello: string;
    title: Record<LinkWork, string>;
    lead: Record<LinkWork, string>;
    button: string;
    keep: string;
  };
}

export const LINK_WORDS: Record<LinkLanguage, LinkWords> = {
  en: {
    chat: {
      cleans:
        "Hello {name}, here are your cleans for {org}: the days, the hours and how to get in. You need no account and no password.",
      repairs:
        "Hello {name}, here are your repairs for {org}: what is broken, where it is and how to get in. You need no account and no password.",
    },
    letter: {
      hello: "Hello {name},",
      title: { cleans: "Your cleans for {org}", repairs: "Your repairs for {org}" },
      lead: {
        cleans:
          "{org} asks you to clean for them. Your page shows the places, the days and the hours, and how to get in. You need no account and no password.",
        repairs:
          "{org} asks you to repair things for them. Your page shows what is broken, where it is and how to get in. You need no account and no password.",
      },
      button: "Open my page",
      keep: "The page is only for you: whoever has its address can open it.",
    },
  },
  fr: {
    chat: {
      cleans:
        "Bonjour {name}, voici vos ménages pour {org} : les jours, les heures et comment entrer. Pas besoin de compte ni de mot de passe.",
      repairs:
        "Bonjour {name}, voici vos réparations pour {org} : ce qui est cassé, où, et comment entrer. Pas besoin de compte ni de mot de passe.",
    },
    letter: {
      hello: "Bonjour {name},",
      title: { cleans: "Vos ménages pour {org}", repairs: "Vos réparations pour {org}" },
      lead: {
        cleans:
          "{org} vous demande de faire le ménage. Votre page montre les logements, les jours et les heures, et comment entrer. Il ne faut ni compte ni mot de passe.",
        repairs:
          "{org} vous demande de faire des réparations. Votre page montre ce qui est cassé, où, et comment entrer. Il ne faut ni compte ni mot de passe.",
      },
      button: "Ouvrir ma page",
      keep: "Cette page est pour vous seulement : toute personne qui a son adresse peut l'ouvrir.",
    },
  },
  es: {
    chat: {
      cleans:
        "Hola, {name}: aquí están sus limpiezas para {org}: los días, las horas y cómo entrar. No necesita cuenta ni contraseña.",
      repairs:
        "Hola, {name}: aquí están sus reparaciones para {org}: qué está roto, dónde y cómo entrar. No necesita cuenta ni contraseña.",
    },
    letter: {
      hello: "Hola, {name}:",
      title: { cleans: "Sus limpiezas para {org}", repairs: "Sus reparaciones para {org}" },
      lead: {
        cleans:
          "{org} le pide que se encargue de la limpieza. Su página muestra los alojamientos, los días y las horas, y cómo entrar. No necesita cuenta ni contraseña.",
        repairs:
          "{org} le pide que se encargue de unas reparaciones. Su página muestra qué está roto, dónde y cómo entrar. No necesita cuenta ni contraseña.",
      },
      button: "Abrir mi página",
      keep: "La página es solo para usted: cualquiera que tenga su dirección puede abrirla.",
    },
  },
  pt: {
    chat: {
      cleans:
        "Olá, {name}! Aqui estão as suas limpezas para {org}: os dias, as horas e como entrar. Não precisa de conta nem de palavra-passe.",
      repairs:
        "Olá, {name}! Aqui estão as suas reparações para {org}: o que está avariado, onde e como entrar. Não precisa de conta nem de palavra-passe.",
    },
    letter: {
      hello: "Olá, {name}!",
      title: { cleans: "As suas limpezas para {org}", repairs: "As suas reparações para {org}" },
      lead: {
        cleans:
          "{org} pede-lhe que faça limpezas. A sua página mostra as casas, os dias e as horas, e como entrar. Não precisa de conta nem de palavra-passe.",
        repairs:
          "{org} pede-lhe que faça reparações. A sua página mostra o que está avariado, onde e como entrar. Não precisa de conta nem de palavra-passe.",
      },
      button: "Abrir a minha página",
      keep: "A página é só para si: quem tiver o endereço pode abri-la.",
    },
  },
  ar: {
    chat: {
      cleans:
        "مرحبًا {name}، هذه مهام التنظيف لدى {org}: الأيام والساعات وطريقة الدخول. لا حاجة إلى حساب ولا إلى كلمة مرور.",
      repairs:
        "مرحبًا {name}، هذه أعمال الإصلاح لدى {org}: ما تعطّل ومكانه وطريقة الدخول. لا حاجة إلى حساب ولا إلى كلمة مرور.",
    },
    letter: {
      hello: "مرحبًا {name}،",
      title: { cleans: "مهام التنظيف لدى {org}", repairs: "أعمال الإصلاح لدى {org}" },
      lead: {
        cleans:
          "طُلب منك تولّي التنظيف لدى {org}. تعرض صفحتك الأماكن والأيام والساعات وطريقة الدخول. لا حاجة إلى حساب ولا إلى كلمة مرور.",
        repairs:
          "طُلب منك تولّي أعمال إصلاح لدى {org}. تعرض صفحتك ما تعطّل ومكانه وطريقة الدخول. لا حاجة إلى حساب ولا إلى كلمة مرور.",
      },
      button: "فتح صفحتي",
      keep: "هذه الصفحة لك وحدك: من يملك عنوانها يستطيع فتحها.",
    },
  },
};

/** The message somebody of the office sends themselves. The address stands alone, so that every chat makes a link of it. */
export const linkChat = (
  language: LinkLanguage,
  work: LinkWork,
  { url, ...who }: { name: string; org: string; url: string },
): string => `${filler(language)(LINK_WORDS[language].chat[work], who)}\n${url}`;
