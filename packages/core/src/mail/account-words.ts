import type { Cadence } from "../analytics/reports.js";
import type { AccountLanguage } from "./types.js";

/**
 * What the product's own letters say, in the languages of the console: to the people who work in
 * it, to owners, and to whoever pays the subscription.
 */
export interface AccountWords {
  hello: string;
  signIn: { subject: string; title: string; lead: string; button: string; ignore: string };
  invitation: {
    subject: string;
    title: string;
    lead: string;
    role: string;
    by: string;
    button: string;
    valid: string;
  };
  statement: {
    subject: string;
    title: string;
    lead: string;
    due: string;
    button: string;
    why: string;
  };
  report: {
    /** `{shown}` and `{rows}` are numbers. */
    rows: string;
    button: string;
    /** `{cadence}` is one of the three below. */
    why: string;
    cadence: Record<Cadence, string>;
    change: string;
  };
  billing: { button: string; safe: string };
  paymentFailed: { subject: string; title: string; lead: string };
  dunning: { subject: string; title: string; lead: string; attempt: string };
  suspended: { subject: string; title: string; lead: string };
  closing: {
    subject: string;
    title: string;
    lead: string;
    by: string;
    button: string;
    after: string;
  };
  breakGlass: { subject: string; title: string; lead: string; reason: string };
  test: { subject: string; title: string; lead: string; missing: string; empty: string };
  why: string;
}

export const ACCOUNT_WORDS: Record<AccountLanguage, AccountWords> = {
  en: {
    hello: "Hello,",
    signIn: {
      subject: "Your sign-in link",
      title: "Sign in to {product}",
      lead: "Press the button to sign in. The link works once, for {minutes} minutes.",
      button: "Sign in",
      ignore:
        "If you did not ask for this, ignore this email. Nobody can sign in without the link.",
    },
    invitation: {
      subject: "{org} invites you",
      title: "Join {org}",
      lead: "{org} looks after its places with {product} and wants you there too. Accept the invitation and you can start.",
      role: "Your role",
      by: "Invited by",
      button: "Accept the invitation",
      valid: "The invitation can be used until {date}.",
    },
    statement: {
      subject: "Your statement for {month}: {place}",
      title: "Your statement for {month}",
      lead: "The statement for {place} is ready.",
      due: "Due to you",
      button: "Open the statement",
      why: "You get this email because {brand} looks after {place} for you.",
    },
    report: {
      rows: "These are the first {shown} of {rows} rows. The attached file has them all.",
      button: "Open this report",
      why: "You get this email {cadence} because someone at {brand} put your address on this report.",
      cadence: {
        daily: "every morning",
        weekly: "every Monday",
        monthly: "on the 1st of the month",
      },
      change: "Change or stop it",
    },
    billing: {
      button: "Open billing",
      safe: "Your calendars, prices and bookings keep in step with the channels meanwhile.",
    },
    paymentFailed: {
      subject: "Your payment did not go through",
      title: "Your payment did not go through",
      lead: "We could not take {amount} for your subscription. Please check your card. We try again after 3, 5 and 7 days.",
    },
    dunning: {
      subject: "Your subscription is still unpaid",
      title: "Your card was refused again",
      lead: "We tried your card once more and your bank refused it. Please check it, so that your account stays open.",
      attempt: "Attempt",
    },
    suspended: {
      subject: "Your account is closed until it is paid",
      title: "Your account is closed until it is paid",
      lead: "The last payment did not arrive in time, so the console is closed. It opens again as soon as you pay, with everything as you left it.",
    },
    closing: {
      subject: "{org}: your account is closing",
      title: "{org} is closing",
      lead: "Everything in this account is deleted on {date}. Until then you can keep it as it was with one button, or download your data.",
      by: "Closed by",
      button: "Keep it or download the data",
      after: "If nobody on your team meant to do this, keep the account.",
    },
    breakGlass: {
      subject: "Our support team asked to open your account",
      title: "Support asked to open your account",
      lead: "Because of an incident, our support team asked to open your account without waiting for your approval. A second person of ours has to agree first. They can look, not change anything, and everything they do is written in your activity log.",
      reason: "Reason given",
    },
    test: {
      subject: "Test: {rule}",
      title: "What this rule sends",
      lead: "This is the message of the rule “{rule}”, written for your next booking.",
      missing: "Without a value for that booking, so left out: {missing}.",
      empty: "The message is empty for that booking.",
    },
    why: "You get this email because you have an account with {product}.",
  },
  fr: {
    hello: "Bonjour,",
    signIn: {
      subject: "Votre lien de connexion",
      title: "Connexion à {product}",
      lead: "Appuyez sur le bouton pour vous connecter. Le lien fonctionne une seule fois, pendant {minutes} minutes.",
      button: "Se connecter",
      ignore:
        "Si vous n'avez rien demandé, ignorez cet e-mail. Personne ne peut se connecter sans ce lien.",
    },
    invitation: {
      subject: "Invitation de {org}",
      title: "Rejoindre {org}",
      lead: "{org} gère ses logements avec {product} et vous invite à y participer. Acceptez l'invitation pour commencer.",
      role: "Votre rôle",
      by: "Invitation de",
      button: "Accepter l'invitation",
      valid: "L'invitation peut être utilisée jusqu'au {date}.",
    },
    statement: {
      subject: "Votre relevé, {month} : {place}",
      title: "Votre relevé, {month}",
      lead: "Le relevé de {place} est prêt.",
      due: "Montant qui vous revient",
      button: "Ouvrir le relevé",
      why: "Vous recevez cet e-mail parce que {brand} gère {place} pour vous.",
    },
    report: {
      rows: "Voici les {shown} premières lignes sur {rows}. Le fichier joint les contient toutes.",
      button: "Ouvrir ce rapport",
      why: "Vous recevez cet e-mail {cadence} parce qu'une personne de {brand} a ajouté votre adresse à ce rapport.",
      cadence: {
        daily: "chaque matin",
        weekly: "chaque lundi",
        monthly: "le 1er du mois",
      },
      change: "Modifier ou arrêter l'envoi",
    },
    billing: {
      button: "Ouvrir la facturation",
      safe: "Pendant ce temps, vos calendriers, prix et réservations restent synchronisés avec les canaux.",
    },
    paymentFailed: {
      subject: "Votre paiement n'est pas passé",
      title: "Votre paiement n'est pas passé",
      lead: "Nous n'avons pas pu prélever {amount} pour votre abonnement. Vérifiez votre carte. Nous réessayons après 3, 5 et 7 jours.",
    },
    dunning: {
      subject: "Votre abonnement n'est toujours pas payé",
      title: "Votre carte a encore été refusée",
      lead: "Nous avons réessayé votre carte et votre banque a refusé. Vérifiez-la pour que votre compte reste ouvert.",
      attempt: "Tentative",
    },
    suspended: {
      subject: "Votre compte est fermé jusqu'au paiement",
      title: "Votre compte est fermé jusqu'au paiement",
      lead: "Le dernier paiement n'est pas arrivé à temps, la console est donc fermée. Elle rouvre dès que vous payez, avec tout ce que vous y aviez laissé.",
    },
    closing: {
      subject: "{org} : votre compte va être fermé",
      title: "Le compte {org} va être fermé",
      lead: "Tout ce que contient ce compte sera supprimé le {date}. D'ici là, un bouton suffit pour le garder tel qu'il était, et vous pouvez télécharger vos données.",
      by: "Fermé par",
      button: "Garder le compte ou télécharger",
      after: "Si personne dans votre équipe ne l'a voulu, gardez le compte.",
    },
    breakGlass: {
      subject: "Notre support a demandé à ouvrir votre compte",
      title: "Le support a demandé à ouvrir votre compte",
      lead: "À cause d'un incident, notre support a demandé à ouvrir votre compte sans attendre votre accord. Une deuxième personne de chez nous doit d'abord donner le sien. Le support peut regarder, sans rien modifier, et tout ce qui est fait est inscrit dans votre journal d'activité.",
      reason: "Motif donné",
    },
    test: {
      subject: "Test : {rule}",
      title: "Ce que cette règle envoie",
      lead: "Voici le message de la règle « {rule} », écrit pour votre prochaine réservation.",
      missing: "Sans valeur pour cette réservation, donc laissé de côté : {missing}.",
      empty: "Le message est vide pour cette réservation.",
    },
    why: "Vous recevez cet e-mail parce que vous avez un compte {product}.",
  },
  ar: {
    hello: "مرحبًا،",
    signIn: {
      subject: "رابط الدخول الخاص بك",
      title: "الدخول إلى {product}",
      lead: "اضغط على الزر للدخول. يعمل الرابط مرة واحدة، لمدة {minutes} دقيقة.",
      button: "الدخول",
      ignore: "إذا لم تطلب هذا فتجاهل الرسالة. لا يمكن لأحد الدخول من دون الرابط.",
    },
    invitation: {
      subject: "دعوة من {org}",
      title: "انضم إلى {org}",
      lead: "تُدار أماكن {org} باستخدام {product}، ووصلتك دعوة للمشاركة. اقبل الدعوة للبدء.",
      role: "دورك",
      by: "الدعوة من",
      button: "قبول الدعوة",
      valid: "يمكن استخدام الدعوة حتى {date}.",
    },
    statement: {
      subject: "كشف {month}: {place}",
      title: "كشف {month}",
      lead: "كشف {place} جاهز.",
      due: "المبلغ المستحق لك",
      button: "فتح الكشف",
      why: "تصلك هذه الرسالة لأن إدارة {place} موكلة إلى {brand}.",
    },
    report: {
      rows: "هذه أول {shown} سطرًا من أصل {rows}. الملف المرفق يحتوي عليها كلها.",
      button: "فتح هذا التقرير",
      why: "تصلك هذه الرسالة {cadence} لأن أحد العاملين لدى {brand} أضاف عنوانك إلى هذا التقرير.",
      cadence: {
        daily: "كل صباح",
        weekly: "كل يوم اثنين",
        monthly: "في اليوم الأول من كل شهر",
      },
      change: "تغيير الإرسال أو إيقافه",
    },
    billing: {
      button: "فتح الفوترة",
      safe: "في هذه الأثناء تبقى تقويماتك وأسعارك وحجوزاتك متزامنة مع القنوات.",
    },
    paymentFailed: {
      subject: "لم تتم عملية الدفع",
      title: "لم تتم عملية الدفع",
      lead: "تعذّر خصم {amount} عن اشتراكك. يرجى التحقق من بطاقتك. سنحاول مجددًا بعد 3 و5 و7 أيام.",
    },
    dunning: {
      subject: "اشتراكك لم يُدفع بعد",
      title: "رُفضت بطاقتك مرة أخرى",
      lead: "جرّبنا بطاقتك مرة أخرى ورفضها مصرفك. يرجى التحقق منها ليبقى حسابك مفتوحًا.",
      attempt: "المحاولة",
    },
    suspended: {
      subject: "حسابك مغلق حتى يتم الدفع",
      title: "حسابك مغلق حتى يتم الدفع",
      lead: "لم تصل الدفعة الأخيرة في موعدها، لذلك أُغلقت لوحة التحكم. تُفتح من جديد فور الدفع، وفيها كل شيء كما تركته.",
    },
    closing: {
      subject: "حساب {org} قيد الإغلاق",
      title: "حساب {org} قيد الإغلاق",
      lead: "سيُحذف كل ما في هذا الحساب يوم {date}. حتى ذلك الحين يمكنك الاحتفاظ به كما كان بضغطة واحدة، أو تنزيل بياناتك.",
      by: "أُغلق بواسطة",
      button: "الاحتفاظ به أو تنزيل البيانات",
      after: "إذا لم يقصد أحد من فريقك ذلك فاحتفظ بالحساب.",
    },
    breakGlass: {
      subject: "طلب فريق الدعم فتح حسابك",
      title: "طلب فريق الدعم فتح حسابك",
      lead: "بسبب حادث طارئ، طلب فريق الدعم لدينا فتح حسابك من دون انتظار موافقتك. يجب أن يوافق شخص ثانٍ من فريقنا أولًا. يمكنهم الاطلاع فقط من دون تغيير أي شيء، ويُسجَّل كل ما يُفعل في سجل نشاطك.",
      reason: "السبب المذكور",
    },
    test: {
      subject: "تجربة: {rule}",
      title: "ما ترسله هذه القاعدة",
      lead: "هذه رسالة القاعدة «{rule}» مكتوبة لحجزك القادم.",
      missing: "بلا قيمة لهذا الحجز، لذلك حُذفت: {missing}.",
      empty: "الرسالة فارغة لهذا الحجز.",
    },
    why: "تصلك هذه الرسالة لأن لديك حسابًا في {product}.",
  },
};
