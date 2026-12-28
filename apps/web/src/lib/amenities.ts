/**
 * What a place has, in the guest's language (spec 10 §10.3). A host writes these words freely, in
 * one language; the usual ones are known here, and whatever is not stays in the host's own words.
 * No guess: "heated pool" is not shortened to "pool".
 */

/** The host's word, small and without dashes: [French, Arabic]. */
const KNOWN = new Map<string, readonly [string, string]>(
  Object.entries({
    "air conditioning": ["Climatisation", "تكييف"],
    balcony: ["Balcon", "شرفة"],
    barbecue: ["Barbecue", "مشواة"],
    beach: ["Plage", "شاطئ"],
    beachfront: ["Au bord de la plage", "على الشاطئ مباشرة"],
    bicycles: ["Vélos", "دراجات"],
    breakfast: ["Petit déjeuner", "فطور"],
    "breakfast included": ["Petit déjeuner compris", "الفطور مشمول"],
    "city view": ["Vue sur la ville", "إطلالة على المدينة"],
    "coffee machine": ["Machine à café", "آلة قهوة"],
    cot: ["Lit bébé", "سرير للرضّع"],
    dishwasher: ["Lave-vaisselle", "غسالة صحون"],
    "ev charger": ["Borne de recharge", "شاحن للسيارات الكهربائية"],
    "family friendly": ["Familles bienvenues", "مناسب للعائلات"],
    fireplace: ["Cheminée", "مدفأة"],
    "free parking": ["Parking gratuit", "موقف سيارات مجاني"],
    fridge: ["Réfrigérateur", "ثلاجة"],
    garage: ["Garage", "مرآب"],
    garden: ["Jardin", "حديقة"],
    gym: ["Salle de sport", "صالة رياضية"],
    "hair dryer": ["Sèche-cheveux", "مجفف شعر"],
    heating: ["Chauffage", "تدفئة"],
    "heated pool": ["Piscine chauffée", "مسبح مدفّأ"],
    "high chair": ["Chaise haute", "كرسي مرتفع للأطفال"],
    "hot tub": ["Jacuzzi", "جاكوزي"],
    iron: ["Fer à repasser", "مكواة"],
    kitchen: ["Cuisine", "مطبخ"],
    kitchenette: ["Coin cuisine", "مطبخ صغير"],
    lift: ["Ascenseur", "مصعد"],
    "luggage storage": ["Consigne à bagages", "حفظ الأمتعة"],
    microwave: ["Micro-ondes", "ميكروويف"],
    "mountain view": ["Vue sur la montagne", "إطلالة على الجبل"],
    "no smoking": ["Non-fumeurs", "ممنوع التدخين"],
    oven: ["Four", "فرن"],
    parking: ["Parking", "موقف سيارات"],
    patio: ["Patio", "فناء"],
    "pets allowed": ["Animaux acceptés", "يُسمح بالحيوانات الأليفة"],
    pool: ["Piscine", "مسبح"],
    "private pool": ["Piscine privée", "مسبح خاص"],
    "private parking": ["Parking privé", "موقف سيارات خاص"],
    "river view": ["Vue sur le fleuve", "إطلالة على النهر"],
    "roof terrace": ["Toit-terrasse", "تراس على السطح"],
    sauna: ["Sauna", "ساونا"],
    "sea view": ["Vue sur la mer", "إطلالة على البحر"],
    "self check in": ["Arrivée autonome", "دخول ذاتي"],
    "shared pool": ["Piscine partagée", "مسبح مشترك"],
    surf: ["Surf", "ركوب الأمواج"],
    terrace: ["Terrasse", "تراس"],
    towels: ["Serviettes", "مناشف"],
    "tumble dryer": ["Sèche-linge", "مجفف ملابس"],
    tv: ["Télévision", "تلفاز"],
    "washing machine": ["Lave-linge", "غسالة ملابس"],
    "wheelchair accessible": ["Accessible en fauteuil roulant", "مناسب للكراسي المتحركة"],
    wifi: ["Wi-Fi", "واي فاي"],
    workspace: ["Espace de travail", "مساحة للعمل"],
  } satisfies Record<string, readonly [string, string]>),
);

/** Other words for the same thing. */
const SAME = new Map<string, string>(
  Object.entries({
    ac: "air conditioning",
    "air con": "air conditioning",
    aircon: "air conditioning",
    bbq: "barbecue",
    "bbq grill": "barbecue",
    bikes: "bicycles",
    "coffee maker": "coffee machine",
    crib: "cot",
    "dedicated workspace": "workspace",
    desk: "workspace",
    dryer: "tumble dryer",
    "electric car charger": "ev charger",
    elevator: "lift",
    "fitness room": "gym",
    hairdryer: "hair dryer",
    internet: "wifi",
    jacuzzi: "hot tub",
    "non smoking": "no smoking",
    "ocean view": "sea view",
    "pet friendly": "pets allowed",
    pets: "pets allowed",
    rooftop: "roof terrace",
    "swimming pool": "pool",
    television: "tv",
    washer: "washing machine",
    "wi fi": "wifi",
  }),
);

export function amenityName(raw: string, locale: string): string {
  const words = raw.replace(/_/g, " ").trim();
  const key = words.toLowerCase().replace(/[-\s]+/g, " ");
  const thing = SAME.get(key) ?? key;
  const known = KNOWN.get(thing);
  if (known && locale === "fr") return known[0];
  if (known && locale === "ar") return known[1];
  if (thing === "wifi") return "Wi-Fi";
  return words.charAt(0).toUpperCase() + words.slice(1);
}
