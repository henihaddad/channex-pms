import type { AutopilotLanguage, AutopilotPhrases } from "@pms/core";
import { englishTime, GUEST_LOCALES, guestDay, time } from "./guest-format.js";
import { offerText } from "./stay-offer-text.js";

/**
 * The few sentences the autopilot has of its own (spec 09 §9.11), in the languages a guide
 * can be written in. Everything else it sends is the host's text. Core holds no copy, and
 * the console's catalogues do not have Spanish or Portuguese, so the words live here.
 */

const list = (language: AutopilotLanguage, things: readonly string[]): string =>
  new Intl.ListFormat(GUEST_LOCALES[language], { type: "conjunction" }).format(things);

const arabicCount = (n: number, one: string, two: string, few: string, many: string): string =>
  n === 1 ? one : n === 2 ? two : n % 100 >= 3 && n % 100 <= 10 ? `${n} ${few}` : `${n} ${many}`;

const EN: AutopilotPhrases = {
  greeting: (name) => (name ? `Hi ${name},` : "Hi,"),
  checkIn: (t) => `Check-in is from ${englishTime(t)}.`,
  checkOut: (t) => `Check-out is by ${englishTime(t)}.`,
  address: (a) => `The address is ${a}.`,
  code: (c) => `Your door code is ${c}.`,
  checkInFirst: (link) =>
    `The door code and the arrival details come once your online check-in is done. You can do it here: ${link}`,
  wifiName: "Wi-Fi network",
  wifiPassword: "Password",
  emergencyPhone: "Phone",
  has: (things) => `Yes, we have ${list("en", things)}.`,
  things: {
    towels: "towels",
    sheets: "bed linen",
    pillows: "pillows",
    blankets: "blankets",
    shampoo: "shampoo",
    soap: "soap",
    toilet_paper: "toilet paper",
    hairdryer: "a hairdryer",
    iron: "an iron",
    dishwasher: "a dishwasher",
    washing_machine: "a washing machine",
    dryer: "a tumble dryer",
    coffee: "a coffee machine",
    kettle: "a kettle",
    oven: "an oven",
    hob: "a hob",
    microwave: "a microwave",
    fridge: "a fridge",
    freezer: "a freezer",
    cookware: "cooking equipment",
    kitchen: "a kitchen",
    air_conditioning: "air conditioning",
    netflix: "Netflix",
    tv: "a TV",
    crib: "a cot",
    high_chair: "a high chair",
    pool: "a pool",
    gym: "a gym",
    lift: "a lift",
    balcony: "a balcony",
    garden: "a garden",
    barbecue: "a barbecue",
    workspace: "a place to work",
    fireplace: "a fireplace",
    wifi: "Wi-Fi",
    parking: "parking",
    heating: "heating",
  },
  allowed: {
    pets: "Yes, pets are welcome.",
    children: "Yes, children are welcome.",
    smoking: "Yes, smoking is allowed.",
  },
  stay: ({ arrivalDate, departureDate, nights, guests }) =>
    `Your booking is confirmed: ${guestDay("en", arrivalDate)} to ${guestDay("en", departureDate)}, ${nights} ${nights === 1 ? "night" : "nights"}, ${guests} ${guests === 1 ? "guest" : "guests"}.`,
  arrivalNoted: (t) => `Thank you, we have noted that you arrive around ${englishTime(t)}.`,
  offer: (o, how) => offerText("en", o, how),
  hello: (arrival) =>
    arrival
      ? `Thank you for your message. We look forward to welcoming you on ${guestDay("en", arrival)}. If you have a question before then, just write to us here.`
      : "Thank you for your message. If you have a question, just write to us here.",
  acknowledged:
    "Thank you for telling us. We have passed this on to the team, and somebody will answer you here.",
  acknowledgedUrgent: (phone) =>
    `Thank you for telling us. We have passed this on to the team, and somebody will answer you here. If it cannot wait, please call ${phone}.`,
};

const FR: AutopilotPhrases = {
  greeting: (name) => (name ? `Bonjour ${name},` : "Bonjour,"),
  checkIn: (t) => `L'arrivée est possible à partir de ${time(t)}.`,
  checkOut: (t) => `Le départ se fait avant ${time(t)}.`,
  address: (a) => `L'adresse est la suivante : ${a}.`,
  code: (c) => `Le code de la porte est le ${c}.`,
  checkInFirst: (link) =>
    `Vous recevrez le code de la porte et les informations d'arrivée une fois votre enregistrement en ligne terminé. C'est ici : ${link}`,
  wifiName: "Réseau Wi-Fi",
  wifiPassword: "Mot de passe",
  emergencyPhone: "Téléphone",
  has: (things) => `Oui, nous avons ${list("fr", things)}.`,
  things: {
    towels: "des serviettes",
    sheets: "du linge de lit",
    pillows: "des oreillers",
    blankets: "des couvertures",
    shampoo: "du shampooing",
    soap: "du savon",
    toilet_paper: "du papier toilette",
    hairdryer: "un sèche-cheveux",
    iron: "un fer à repasser",
    dishwasher: "un lave-vaisselle",
    washing_machine: "un lave-linge",
    dryer: "un sèche-linge",
    coffee: "une machine à café",
    kettle: "une bouilloire",
    oven: "un four",
    hob: "des plaques de cuisson",
    microwave: "un micro-ondes",
    fridge: "un réfrigérateur",
    freezer: "un congélateur",
    cookware: "des ustensiles de cuisine",
    kitchen: "une cuisine",
    air_conditioning: "la climatisation",
    netflix: "Netflix",
    tv: "une télévision",
    crib: "un lit bébé",
    high_chair: "une chaise haute",
    pool: "une piscine",
    gym: "une salle de sport",
    lift: "un ascenseur",
    balcony: "un balcon",
    garden: "un jardin",
    barbecue: "un barbecue",
    workspace: "un espace de travail",
    fireplace: "une cheminée",
    wifi: "le Wi-Fi",
    parking: "un parking",
    heating: "le chauffage",
  },
  allowed: {
    pets: "Oui, les animaux sont les bienvenus.",
    children: "Oui, les enfants sont les bienvenus.",
    smoking: "Oui, il est permis de fumer.",
  },
  stay: ({ arrivalDate, departureDate, nights, guests }) =>
    `Votre réservation est confirmée : du ${guestDay("fr", arrivalDate)} au ${guestDay("fr", departureDate)}, ${nights} ${nights < 2 ? "nuit" : "nuits"}, ${guests} ${guests < 2 ? "voyageur" : "voyageurs"}.`,
  arrivalNoted: (t) => `Merci, nous avons noté votre arrivée vers ${time(t)}.`,
  offer: (o, how) => offerText("fr", o, how),
  hello: (arrival) =>
    arrival
      ? `Merci pour votre message. Nous nous réjouissons de vous accueillir le ${guestDay("fr", arrival)}. Si vous avez une question d'ici là, écrivez-nous ici.`
      : "Merci pour votre message. Si vous avez une question, écrivez-nous ici.",
  acknowledged:
    "Merci de nous avoir prévenus. Nous avons transmis votre message à l'équipe, et quelqu'un vous répondra ici.",
  acknowledgedUrgent: (phone) =>
    `Merci de nous avoir prévenus. Nous avons transmis votre message à l'équipe, et quelqu'un vous répondra ici. Si cela ne peut pas attendre, appelez le ${phone}.`,
};

const ES: AutopilotPhrases = {
  greeting: (name) => (name ? `Hola, ${name}:` : "Hola:"),
  checkIn: (t) => `La entrada es a partir de las ${time(t)}.`,
  checkOut: (t) => `La salida es antes de las ${time(t)}.`,
  address: (a) => `La dirección es ${a}.`,
  code: (c) => `El código de la puerta es ${c}.`,
  checkInFirst: (link) =>
    `Recibirá el código de la puerta y los detalles de llegada cuando haya completado el registro en línea. Puede hacerlo aquí: ${link}`,
  wifiName: "Red wifi",
  wifiPassword: "Contraseña",
  emergencyPhone: "Teléfono",
  has: (things) => `Sí, tenemos ${list("es", things)}.`,
  things: {
    towels: "toallas",
    sheets: "ropa de cama",
    pillows: "almohadas",
    blankets: "mantas",
    shampoo: "champú",
    soap: "jabón",
    toilet_paper: "papel higiénico",
    hairdryer: "secador de pelo",
    iron: "plancha",
    dishwasher: "lavavajillas",
    washing_machine: "lavadora",
    dryer: "secadora",
    coffee: "cafetera",
    kettle: "hervidor",
    oven: "horno",
    hob: "placa de cocina",
    microwave: "microondas",
    fridge: "nevera",
    freezer: "congelador",
    cookware: "utensilios de cocina",
    kitchen: "cocina",
    air_conditioning: "aire acondicionado",
    netflix: "Netflix",
    tv: "televisión",
    crib: "cuna",
    high_chair: "trona",
    pool: "piscina",
    gym: "gimnasio",
    lift: "ascensor",
    balcony: "balcón",
    garden: "jardín",
    barbecue: "barbacoa",
    workspace: "un espacio para trabajar",
    fireplace: "chimenea",
    wifi: "wifi",
    parking: "aparcamiento",
    heating: "calefacción",
  },
  allowed: {
    pets: "Sí, las mascotas son bienvenidas.",
    children: "Sí, los niños son bienvenidos.",
    smoking: "Sí, se puede fumar.",
  },
  stay: ({ arrivalDate, departureDate, nights, guests }) =>
    `La reserva está confirmada: del ${guestDay("es", arrivalDate)} al ${guestDay("es", departureDate)}, ${nights} ${nights === 1 ? "noche" : "noches"}, ${guests} ${guests === 1 ? "huésped" : "huéspedes"}.`,
  arrivalNoted: (t) => `Gracias, hemos anotado la llegada sobre las ${time(t)}.`,
  offer: (o, how) => offerText("es", o, how),
  hello: (arrival) =>
    arrival
      ? `Gracias por el mensaje. ¡Hasta el ${guestDay("es", arrival)}! Si tiene alguna pregunta antes, escríbanos aquí.`
      : "Gracias por el mensaje. Si tiene alguna pregunta, escríbanos aquí.",
  acknowledged:
    "Gracias por avisarnos. Hemos pasado el mensaje al equipo y alguien le responderá aquí.",
  acknowledgedUrgent: (phone) =>
    `Gracias por avisarnos. Hemos pasado el mensaje al equipo y alguien le responderá aquí. Si no puede esperar, llame al ${phone}.`,
};

const PT: AutopilotPhrases = {
  greeting: (name) => (name ? `Olá ${name},` : "Olá,"),
  checkIn: (t) => `O check-in é a partir das ${time(t)}.`,
  checkOut: (t) => `O check-out é até às ${time(t)}.`,
  address: (a) => `A morada é ${a}.`,
  code: (c) => `O código da porta é ${c}.`,
  checkInFirst: (link) =>
    `O código da porta e as informações de chegada são enviados depois de concluir o check-in online. Pode fazê-lo aqui: ${link}`,
  wifiName: "Rede Wi-Fi",
  wifiPassword: "Palavra-passe",
  emergencyPhone: "Telefone",
  has: (things) => `Sim, temos ${list("pt", things)}.`,
  things: {
    towels: "toalhas",
    sheets: "roupa de cama",
    pillows: "almofadas",
    blankets: "cobertores",
    shampoo: "champô",
    soap: "sabonete",
    toilet_paper: "papel higiénico",
    hairdryer: "secador de cabelo",
    iron: "ferro de engomar",
    dishwasher: "máquina de lavar loiça",
    washing_machine: "máquina de lavar roupa",
    dryer: "máquina de secar roupa",
    coffee: "máquina de café",
    kettle: "chaleira elétrica",
    oven: "forno",
    hob: "placa de cozinha",
    microwave: "micro-ondas",
    fridge: "frigorífico",
    freezer: "congelador",
    cookware: "utensílios de cozinha",
    kitchen: "cozinha",
    air_conditioning: "ar condicionado",
    netflix: "Netflix",
    tv: "televisão",
    crib: "berço",
    high_chair: "cadeira alta",
    pool: "piscina",
    gym: "ginásio",
    lift: "elevador",
    balcony: "varanda",
    garden: "jardim",
    barbecue: "churrasqueira",
    workspace: "um espaço para trabalhar",
    fireplace: "lareira",
    wifi: "Wi-Fi",
    parking: "estacionamento",
    heating: "aquecimento",
  },
  allowed: {
    pets: "Sim, os animais são bem-vindos.",
    children: "Sim, as crianças são bem-vindas.",
    smoking: "Sim, é permitido fumar.",
  },
  stay: ({ arrivalDate, departureDate, nights, guests }) =>
    `A reserva está confirmada: de ${guestDay("pt", arrivalDate)} a ${guestDay("pt", departureDate)}, ${nights} ${nights === 1 ? "noite" : "noites"}, ${guests} ${guests === 1 ? "hóspede" : "hóspedes"}.`,
  arrivalNoted: (t) => `Obrigado, registámos a chegada por volta das ${time(t)}.`,
  offer: (o, how) => offerText("pt", o, how),
  hello: (arrival) =>
    arrival
      ? `Obrigado pela mensagem. Até ${guestDay("pt", arrival)}! Se tiver alguma pergunta antes, escreva-nos aqui.`
      : "Obrigado pela mensagem. Se tiver alguma pergunta, escreva-nos aqui.",
  acknowledged:
    "Obrigado por nos avisar. Passámos a mensagem à equipa e alguém vai responder aqui.",
  acknowledgedUrgent: (phone) =>
    `Obrigado por nos avisar. Passámos a mensagem à equipa e alguém vai responder aqui. Se não puder esperar, ligue para o ${phone}.`,
};

const AR: AutopilotPhrases = {
  greeting: (name) => (name ? `مرحبًا ${name}،` : "مرحبًا،"),
  checkIn: (t) => `تسجيل الوصول ابتداءً من الساعة ${time(t)}.`,
  checkOut: (t) => `تسجيل المغادرة قبل الساعة ${time(t)}.`,
  address: (a) => `العنوان: ${a}`,
  code: (c) => `رمز الباب هو ${c}.`,
  checkInFirst: (link) =>
    `يصلكم رمز الباب وتفاصيل الوصول بعد إتمام تسجيل الوصول عبر الإنترنت. يمكنكم إتمامه من هنا: ${link}`,
  wifiName: "شبكة الواي فاي",
  wifiPassword: "كلمة المرور",
  emergencyPhone: "الهاتف",
  has: (things) => `نعم، لدينا ${list("ar", things)}.`,
  things: {
    towels: "مناشف",
    sheets: "بياضات أسرّة",
    pillows: "وسائد",
    blankets: "بطانيات",
    shampoo: "شامبو",
    soap: "صابون",
    toilet_paper: "ورق حمام",
    hairdryer: "مجفف شعر",
    iron: "مكواة",
    dishwasher: "غسالة صحون",
    washing_machine: "غسالة ملابس",
    dryer: "مجفف ملابس",
    coffee: "ماكينة قهوة",
    kettle: "غلاية ماء",
    oven: "فرن",
    hob: "موقد",
    microwave: "ميكروويف",
    fridge: "ثلاجة",
    freezer: "مجمّد",
    cookware: "أدوات طبخ",
    kitchen: "مطبخ",
    air_conditioning: "تكييف",
    netflix: "نتفليكس",
    tv: "تلفاز",
    crib: "سرير أطفال",
    high_chair: "كرسي أطفال",
    pool: "مسبح",
    gym: "صالة رياضية",
    lift: "مصعد",
    balcony: "شرفة",
    garden: "حديقة",
    barbecue: "شواية",
    workspace: "مكان للعمل",
    fireplace: "مدفأة",
    wifi: "واي فاي",
    parking: "موقف سيارات",
    heating: "تدفئة",
  },
  allowed: {
    pets: "نعم، الحيوانات الأليفة مرحّب بها.",
    children: "نعم، الأطفال مرحّب بهم.",
    smoking: "نعم، التدخين مسموح.",
  },
  stay: ({ arrivalDate, departureDate, nights, guests }) =>
    `الحجز مؤكد: من ${guestDay("ar", arrivalDate)} إلى ${guestDay("ar", departureDate)}، ${arabicCount(nights, "ليلة واحدة", "ليلتان", "ليالٍ", "ليلة")}، ${arabicCount(guests, "ضيف واحد", "ضيفان", "ضيوف", "ضيفًا")}.`,
  arrivalNoted: (t) => `شكرًا، سجّلنا وصولكم نحو الساعة ${time(t)}.`,
  offer: (o, how) => offerText("ar", o, how),
  hello: (arrival) =>
    arrival
      ? `شكرًا على رسالتكم. يسعدنا استقبالكم يوم ${guestDay("ar", arrival)}. إن كان لديكم أي سؤال قبل ذلك، فاكتبوا إلينا هنا.`
      : "شكرًا على رسالتكم. إن كان لديكم أي سؤال، فاكتبوا إلينا هنا.",
  acknowledged: "شكرًا على إبلاغنا. نقلنا رسالتكم إلى الفريق، وسيردّ عليكم أحدنا هنا.",
  acknowledgedUrgent: (phone) =>
    `شكرًا على إبلاغنا. نقلنا رسالتكم إلى الفريق، وسيردّ عليكم أحدنا هنا. إن كان الأمر لا يحتمل الانتظار، فاتصلوا على ${phone}.`,
};

const PHRASES: Record<AutopilotLanguage, AutopilotPhrases> = {
  en: EN,
  fr: FR,
  es: ES,
  pt: PT,
  ar: AR,
};

export const autopilotPhrases = (language: AutopilotLanguage): AutopilotPhrases =>
  PHRASES[language];
