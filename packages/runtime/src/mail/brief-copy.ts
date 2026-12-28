/**
 * The words of the morning brief (spec 11 §11.2a). Counted things come in the forms of their
 * language (`Intl.PluralRules`): Arabic has six of them. The rows of "needs you" say what the
 * Today page says, so that nobody looks for something they read under another name.
 */
import type { BriefNeedKind } from "@pms/core";

type Forms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

export interface BriefCopy {
  /** Before the counts, in the subject. */
  subject: string;
  comma: string;
  count: Record<
    | "needs"
    | "arrivals"
    | "departures"
    | "cleans"
    | "booked"
    | "cancelled"
    | "guests"
    | "nights"
    | "more"
    | "late",
    Forms
  >;
  nothing: string;
  title: Record<"needs" | "arrivals" | "departures" | "cleans" | "booked" | "done", string>;
  /** After a title: the time that it is about. */
  sinceYesterday: string;
  since: string;
  comes: string;
  leaves: string;
  form: string;
  owes: string;
  nobody: string;
  fromHour: string;
  /** Until when an answer counts. */
  answerBy: string;
  cancelled: string;
  /** Booked without a channel. */
  direct: string;
  today: string;
  tomorrow: string;
  need: Record<BriefNeedKind, { title: Forms; tail?: string }>;
  done: Record<"answers" | "messages" | "nights", Forms> & { paid: string };
  button: string;
  why: string;
  change: string;
}

export const BRIEF: Record<"en" | "fr" | "ar", BriefCopy> = {
  en: {
    subject: "Today: {what}",
    comma: ", ",
    count: {
      needs: { one: "{n} thing needs you", other: "{n} things need you" },
      arrivals: { one: "{n} arrival", other: "{n} arrivals" },
      departures: { one: "{n} departure", other: "{n} departures" },
      cleans: { one: "{n} clean", other: "{n} cleans" },
      booked: { one: "{n} new booking", other: "{n} new bookings" },
      cancelled: { one: "{n} cancellation", other: "{n} cancellations" },
      guests: { one: "{n} guest", other: "{n} guests" },
      nights: { one: "{n} night", other: "{n} nights" },
      more: { one: "and {n} more", other: "and {n} more" },
      late: {
        one: "{n} has waited longer than you promise",
        other: "{n} have waited longer than you promise",
      },
    },
    nothing: "Nothing waits for you.",
    title: {
      needs: "Needs you",
      arrivals: "Arriving",
      departures: "Leaving",
      cleans: "Cleaning",
      booked: "Bookings",
      done: "Done for you",
    },
    sinceYesterday: "since yesterday",
    since: "since {day}",
    comes: "comes at {at}",
    leaves: "out by {at}",
    form: "check-in form not finished",
    owes: "{amount} still to pay",
    nobody: "nobody yet",
    fromHour: "from {from}",
    answerBy: "answer by {at}",
    cancelled: "cancelled",
    direct: "Direct",
    today: "today",
    tomorrow: "tomorrow",
    need: {
      double_booking: {
        title: { one: "{home} is booked twice", other: "{n} double bookings" },
        tail: "somebody needs another bed",
      },
      request: {
        title: { one: "An Airbnb request to answer", other: "{n} Airbnb requests to answer" },
        tail: "without an answer it lapses",
      },
      unmapped: {
        title: {
          one: "{site} reservation needs a room",
          other: "{n} reservations need a room",
        },
        tail: "until then its nights can be sold again",
      },
      waiting: {
        title: { one: "{n} guest message to answer", other: "{n} guest messages to answer" },
      },
      quote: {
        title: { one: "A quote ends today without an answer", other: "{n} quotes end today" },
      },
      clean: {
        title: { one: "A clean with nobody to do it", other: "{n} cleans with nobody to do them" },
      },
      room: {
        title: {
          one: "{n} arrival this week has no unit",
          other: "{n} arrivals this week have no unit",
        },
      },
      registration: {
        title: {
          one: "{n} stay to report to the authorities",
          other: "{n} stays to report to the authorities",
        },
        tail: "due today or late",
      },
      payout: { title: { one: "An owner payout failed", other: "{n} owner payouts failed" } },
      statement: {
        title: {
          one: "{n} owner statement ready to review",
          other: "{n} owner statements ready to review",
        },
      },
      sync: {
        title: {
          one: "{n} night a channel did not accept",
          other: "{n} nights a channel did not accept",
        },
      },
      calendar: {
        title: {
          one: "The calendar from {site} can’t be read",
          other: "{n} calendars from other sites can’t be read",
        },
        tail: "new bookings there don’t close your nights",
      },
    },
    done: {
      answers: {
        one: "{n} question of a guest answered, in your own words",
        other: "{n} questions of guests answered, in your own words",
      },
      messages: { one: "{n} message sent by your rules", other: "{n} messages sent by your rules" },
      nights: {
        one: "{n} night got another price from smart pricing",
        other: "{n} nights got another price from smart pricing",
      },
      paid: "{amount} came in by card",
    },
    button: "Open Today",
    why: "This comes at the hour you chose, and only when there is something to say.",
    change: "Change the hour or switch it off",
  },
  fr: {
    subject: "Aujourd’hui : {what}",
    comma: ", ",
    count: {
      needs: { one: "{n} chose à faire", other: "{n} choses à faire" },
      arrivals: { one: "{n} arrivée", other: "{n} arrivées" },
      departures: { one: "{n} départ", other: "{n} départs" },
      cleans: { one: "{n} ménage", other: "{n} ménages" },
      booked: { one: "{n} nouvelle réservation", other: "{n} nouvelles réservations" },
      cancelled: { one: "{n} annulation", other: "{n} annulations" },
      guests: { one: "{n} voyageur", other: "{n} voyageurs" },
      nights: { one: "{n} nuit", other: "{n} nuits" },
      more: { one: "et {n} de plus", other: "et {n} de plus" },
      late: {
        one: "{n} attend depuis plus longtemps que promis",
        other: "{n} attendent depuis plus longtemps que promis",
      },
    },
    nothing: "Rien ne vous attend.",
    title: {
      needs: "À faire",
      arrivals: "Arrivées",
      departures: "Départs",
      cleans: "Ménages",
      booked: "Réservations",
      done: "Fait pour vous",
    },
    sinceYesterday: "depuis hier",
    since: "depuis {day}",
    comes: "arrive à {at}",
    leaves: "départ avant {at}",
    form: "formulaire d’arrivée incomplet",
    owes: "reste {amount} à payer",
    nobody: "personne pour l’instant",
    fromHour: "à partir de {from}",
    answerBy: "répondre avant {at}",
    cancelled: "annulée",
    direct: "Direct",
    today: "aujourd’hui",
    tomorrow: "demain",
    need: {
      double_booking: {
        title: { one: "{home} est réservé deux fois", other: "{n} doubles réservations" },
        tail: "quelqu’un a besoin d’un autre lit",
      },
      request: {
        title: {
          one: "Une demande Airbnb attend votre réponse",
          other: "{n} demandes Airbnb attendent votre réponse",
        },
        tail: "sans réponse, elle expire",
      },
      unmapped: {
        title: {
          one: "Réservation {site} sans logement",
          other: "{n} réservations sans logement",
        },
        tail: "d’ici là, ses nuits peuvent être revendues",
      },
      waiting: {
        title: {
          one: "{n} message de voyageur à traiter",
          other: "{n} messages de voyageurs à traiter",
        },
      },
      quote: {
        title: {
          one: "Un devis expire aujourd’hui sans réponse",
          other: "{n} devis expirent aujourd’hui",
        },
      },
      clean: {
        title: { one: "Un ménage que personne ne fait", other: "{n} ménages que personne ne fait" },
      },
      room: {
        title: {
          one: "{n} arrivée cette semaine sans logement attribué",
          other: "{n} arrivées cette semaine sans logement attribué",
        },
      },
      registration: {
        title: {
          one: "{n} séjour à déclarer aux autorités",
          other: "{n} séjours à déclarer aux autorités",
        },
        tail: "à faire aujourd’hui ou en retard",
      },
      payout: {
        title: {
          one: "Un virement à un propriétaire a échoué",
          other: "{n} virements aux propriétaires ont échoué",
        },
      },
      statement: {
        title: {
          one: "{n} relevé propriétaire à vérifier",
          other: "{n} relevés propriétaires à vérifier",
        },
      },
      sync: {
        title: { one: "{n} nuit refusée par un canal", other: "{n} nuits refusées par un canal" },
      },
      calendar: {
        title: {
          one: "Le calendrier de {site} est illisible",
          other: "{n} calendriers d’autres sites sont illisibles",
        },
        tail: "les réservations faites là-bas ne ferment plus vos nuits",
      },
    },
    done: {
      answers: {
        one: "{n} question de voyageur a reçu une réponse, avec vos propres mots",
        other: "{n} questions de voyageurs ont reçu une réponse, avec vos propres mots",
      },
      messages: {
        one: "{n} message envoyé par vos règles",
        other: "{n} messages envoyés par vos règles",
      },
      nights: {
        one: "{n} nuit a changé de prix grâce aux prix intelligents",
        other: "{n} nuits ont changé de prix grâce aux prix intelligents",
      },
      paid: "{amount} reçus par carte",
    },
    button: "Ouvrir Aujourd’hui",
    why: "Ce message arrive à l’heure que vous avez choisie, et seulement quand il y a quelque chose à dire.",
    change: "Changer l’heure ou l’arrêter",
  },
  ar: {
    subject: "اليوم: {what}",
    comma: "، ",
    count: {
      needs: {
        one: "أمر واحد ينتظركم",
        two: "أمران ينتظرانكم",
        few: "{n} أمور تنتظركم",
        many: "{n} أمرًا ينتظركم",
        other: "{n} أمر ينتظركم",
      },
      arrivals: {
        one: "وصول واحد",
        two: "وصولان",
        few: "{n} عمليات وصول",
        other: "{n} عملية وصول",
      },
      departures: {
        one: "مغادرة واحدة",
        two: "مغادرتان",
        few: "{n} مغادرات",
        other: "{n} مغادرة",
      },
      cleans: {
        one: "عملية تنظيف واحدة",
        two: "عمليتا تنظيف",
        few: "{n} عمليات تنظيف",
        other: "{n} عملية تنظيف",
      },
      booked: {
        one: "حجز جديد واحد",
        two: "حجزان جديدان",
        few: "{n} حجوزات جديدة",
        many: "{n} حجزًا جديدًا",
        other: "{n} حجز جديد",
      },
      cancelled: {
        one: "إلغاء واحد",
        two: "إلغاءان",
        few: "{n} إلغاءات",
        many: "{n} إلغاءً",
        other: "{n} إلغاء",
      },
      guests: {
        one: "ضيف واحد",
        two: "ضيفان",
        few: "{n} ضيوف",
        many: "{n} ضيفًا",
        other: "{n} ضيف",
      },
      nights: {
        one: "ليلة واحدة",
        two: "ليلتان",
        few: "{n} ليالٍ",
        other: "{n} ليلة",
      },
      more: { other: "و{n} غيرها" },
      late: {
        one: "رسالة واحدة تجاوزت المهلة التي تعدون بها",
        two: "رسالتان تجاوزتا المهلة التي تعدون بها",
        few: "{n} رسائل تجاوزت المهلة التي تعدون بها",
        other: "{n} رسالة تجاوزت المهلة التي تعدون بها",
      },
    },
    nothing: "لا شيء ينتظركم.",
    title: {
      needs: "ما ينتظركم",
      arrivals: "الوصول",
      departures: "المغادرة",
      cleans: "التنظيف",
      booked: "الحجوزات",
      done: "أُنجز نيابةً عنكم",
    },
    sinceYesterday: "منذ أمس",
    since: "منذ {day}",
    comes: "الوصول عند {at}",
    leaves: "الخروج قبل {at}",
    form: "استمارة الوصول غير مكتملة",
    owes: "بقي {amount} للدفع",
    nobody: "لا أحد بعد",
    fromHour: "ابتداءً من {from}",
    answerBy: "الرد قبل {at}",
    cancelled: "أُلغي",
    direct: "مباشر",
    today: "اليوم",
    tomorrow: "غدًا",
    need: {
      double_booking: {
        title: {
          one: "{home} محجوز مرتين",
          two: "حجزان مزدوجان",
          few: "{n} حجوزات مزدوجة",
          many: "{n} حجزًا مزدوجًا",
          other: "{n} حجز مزدوج",
        },
        tail: "هناك من يحتاج إلى سرير آخر",
      },
      request: {
        title: {
          one: "طلب من Airbnb ينتظر ردكم",
          two: "طلبان من Airbnb ينتظران ردكم",
          few: "{n} طلبات من Airbnb تنتظر ردكم",
          many: "{n} طلبًا من Airbnb ينتظر ردكم",
          other: "{n} طلب من Airbnb ينتظر ردكم",
        },
        tail: "ينتهي الطلب دون رد",
      },
      unmapped: {
        title: {
          one: "حجز {site} يحتاج إلى وحدة",
          two: "حجزان يحتاجان إلى وحدة",
          few: "{n} حجوزات تحتاج إلى وحدة",
          many: "{n} حجزًا يحتاج إلى وحدة",
          other: "{n} حجز يحتاج إلى وحدة",
        },
        tail: "إلى ذلك الحين يمكن بيع لياليه من جديد",
      },
      waiting: {
        title: {
          one: "رسالة ضيف واحدة بانتظار الرد",
          two: "رسالتا ضيوف بانتظار الرد",
          few: "{n} رسائل ضيوف بانتظار الرد",
          other: "{n} رسالة ضيوف بانتظار الرد",
        },
      },
      quote: {
        title: {
          one: "عرض سعر ينتهي اليوم دون رد",
          two: "عرضا سعر ينتهيان اليوم",
          few: "{n} عروض أسعار تنتهي اليوم",
          other: "{n} عرض سعر ينتهي اليوم",
        },
      },
      clean: {
        title: {
          one: "عملية تنظيف لا يقوم بها أحد",
          two: "عمليتا تنظيف لا يقوم بهما أحد",
          few: "{n} عمليات تنظيف لا يقوم بها أحد",
          other: "{n} عملية تنظيف لا يقوم بها أحد",
        },
      },
      room: {
        title: {
          one: "وصول واحد هذا الأسبوع بلا وحدة",
          two: "وصولان هذا الأسبوع بلا وحدة",
          few: "{n} عمليات وصول هذا الأسبوع بلا وحدة",
          other: "{n} عملية وصول هذا الأسبوع بلا وحدة",
        },
      },
      registration: {
        title: {
          one: "إقامة واحدة يجب إبلاغ السلطات بها",
          two: "إقامتان يجب إبلاغ السلطات بهما",
          few: "{n} إقامات يجب إبلاغ السلطات بها",
          other: "{n} إقامة يجب إبلاغ السلطات بها",
        },
        tail: "موعدها اليوم أو فات",
      },
      payout: {
        title: {
          one: "فشل تحويل المبلغ إلى أحد الملاك",
          two: "فشل تحويلان إلى الملاك",
          few: "فشلت {n} تحويلات إلى الملاك",
          many: "فشل {n} تحويلًا إلى الملاك",
          other: "فشل {n} تحويل إلى الملاك",
        },
      },
      statement: {
        title: {
          one: "كشف مالك واحد جاهز للمراجعة",
          two: "كشفا ملاك جاهزان للمراجعة",
          few: "{n} كشوف ملاك جاهزة للمراجعة",
          many: "{n} كشفًا للملاك جاهزًا للمراجعة",
          other: "{n} كشف للملاك جاهز للمراجعة",
        },
      },
      sync: {
        title: {
          one: "ليلة واحدة لم تقبلها قناة",
          two: "ليلتان لم تقبلهما قناة",
          few: "{n} ليالٍ لم تقبلها قناة",
          other: "{n} ليلة لم تقبلها قناة",
        },
      },
      calendar: {
        title: {
          one: "تعذّرت قراءة تقويم {site}",
          two: "تعذّرت قراءة تقويمين من مواقع أخرى",
          few: "تعذّرت قراءة {n} تقاويم من مواقع أخرى",
          many: "تعذّرت قراءة {n} تقويمًا من مواقع أخرى",
          other: "تعذّرت قراءة {n} تقويم من مواقع أخرى",
        },
        tail: "الحجوزات الجديدة هناك لا تغلق لياليكم",
      },
    },
    done: {
      answers: {
        one: "أُجيب عن سؤال واحد من ضيف بكلماتكم",
        two: "أُجيب عن سؤالين من الضيوف بكلماتكم",
        few: "أُجيب عن {n} أسئلة من الضيوف بكلماتكم",
        many: "أُجيب عن {n} سؤالًا من الضيوف بكلماتكم",
        other: "أُجيب عن {n} سؤال من الضيوف بكلماتكم",
      },
      messages: {
        one: "أرسلت قواعدكم رسالة واحدة",
        two: "أرسلت قواعدكم رسالتين",
        few: "أرسلت قواعدكم {n} رسائل",
        other: "أرسلت قواعدكم {n} رسالة",
      },
      nights: {
        one: "غيّر التسعير الذكي سعر ليلة واحدة",
        two: "غيّر التسعير الذكي سعر ليلتين",
        few: "غيّر التسعير الذكي سعر {n} ليالٍ",
        other: "غيّر التسعير الذكي سعر {n} ليلة",
      },
      paid: "وصل {amount} بالبطاقة",
    },
    button: "فتح صفحة اليوم",
    why: "تصل هذه الرسالة في الساعة التي اخترتموها، وفقط حين يوجد ما يُقال.",
    change: "تغيير الساعة أو إيقافها",
  },
};
