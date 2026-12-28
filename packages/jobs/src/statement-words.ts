/**
 * The words of an owner statement (spec 17 §17.2, STMT-6 and STMT-11), for the page the team reads, the
 * owner's page and the paper alike: one place, so that all three say the same. The lines themselves are
 * stored once, in English, and never change after a statement went out (INV-13); `readLine` takes them
 * apart and this words them for the reader.
 *
 * Written without "you", because the manager and the owner read the same line.
 */
export type StatementLanguage = "en" | "fr" | "ar";

export const statementLanguage = (locale: string): StatementLanguage => {
  const lang = locale.slice(0, 2).toLowerCase();
  return lang === "fr" || lang === "ar" ? lang : "en";
};

type Category = "cleaning" | "consumables" | "maintenance" | "linen" | "other";
type Basis = "gross" | "net_of_ota_commission" | "net_of_tax";
type Why = "gone" | "added" | "price" | "fee" | "restored";

export interface StatementWords {
  statement: string;
  accommodation: string;
  night: string;
  nights: (n: number) => string;
  /** "3 of 5 nights": what the period has of a stay that runs past it. */
  nightsOf: (n: number, all: number) => string;
  channelFee: string;
  channelFees: string;
  estimated: string;
  withheldBy: (channel: string) => string;
  withheld: string;
  cleaning: string;
  cleaningOf: (stays: number) => string;
  cleaningShare: (percent: string) => string;
  managementFee: string;
  /** "20% of €1,700, the revenue after channel commission" */
  feeOf: (percent: string, amount: string, of: Basis) => string;
  feeBand: (percent: string, amount: string, of: Basis) => string;
  feeFixed: string;
  forDays: (days: number, of: number) => string;
  feeRent: (rent: string) => string;
  topUp: string;
  topUpOf: (rent: string) => string;
  feeVat: string;
  category: Record<Category, string>;
  expenses: string;
  noReceipt: string;
  late: string;
  markup: (category: string) => string;
  markupAgreed: (percent: string) => string;
  ownerStay: string;
  ownerStays: string;
  stayFree: (used: number, allowance: number | null) => string;
  stayCharged: string;
  balance: string;
  balanceKept: string;
  balanceOwed: string;
  heldBack: string;
  heldBackOf: (percent: string) => string;
  released: string;
  releasedFrom: string;
  corrections: string;
  why: Record<Why, (month: string) => string>;
  whyUnknown: Record<"gone" | "price", string>;
  /** What a correction is made of. */
  parts: Record<
    | "accommodation"
    | "channelFee"
    | "withheld"
    | "cleaning"
    | "managementFee"
    | "feeVat"
    | "before",
    string
  >;
  written: string;
  note: {
    estimated: (nights: number) => string;
    belowMinimum: (net: string, minimum: string) => string;
    belowZero: string;
    noAgreement: (day: string) => string;
    revenueMoved: (percent: string, more: boolean) => string;
    corrected: (amount: string) => string;
    noReceipt: string;
  };
  /** How the manager is paid, one line for each version of the agreement. */
  terms: {
    percent: (percent: string, of: Basis) => string;
    bands: (bands: string, of: Basis) => string;
    upTo: (percent: string, amount: string) => string;
    above: (percent: string) => string;
    fixed: (amount: string) => string;
    rent: (amount: string) => string;
  };
  paper: {
    owner: string;
    property: string;
    period: string;
    number: string;
    issued: string;
    due: string;
    nothingDue: string;
    payable: string;
    carried: string;
    carriedOwed: string;
    stays: string;
    guest: string;
    dates: string;
    nights: string;
    /** The channel's fee, at the head of a narrow column. */
    fee: string;
    net: string;
    noStays: string;
    other: string;
    item: string;
    date: string;
    amount: string;
    howTitle: string;
    terms: string;
    notes: string;
    page: (n: number, of: number) => string;
    foot: string;
  };
}

const BASIS: Record<StatementLanguage, Record<Basis, string>> = {
  en: {
    gross: "the gross revenue",
    net_of_ota_commission: "the revenue after channel commission",
    net_of_tax: "the revenue after tax",
  },
  fr: {
    gross: "du revenu brut",
    net_of_ota_commission: "du revenu après commission du canal",
    net_of_tax: "du revenu après taxe",
  },
  ar: {
    gross: "الإيراد الإجمالي",
    net_of_ota_commission: "الإيراد بعد عمولة القناة",
    net_of_tax: "الإيراد بعد الضريبة",
  },
};
const FR_BASE = {
  gross: "le revenu brut",
  net_of_ota_commission: "le revenu après commission du canal",
  net_of_tax: "le revenu après taxe",
} as const;

const plural = (n: number, one: string, other: string) => `${String(n)} ${n === 1 ? one : other}`;
/** Arabic counts one, two, a few (3 to 10) and many in words of their own. */
const arabic = (n: number, one: string, two: string, few: string, many: string): string => {
  if (n === 1) return one;
  if (n === 2) return two;
  const rest = n % 100;
  return `${String(n)} ${rest >= 3 && rest <= 10 ? few : many}`;
};

const en: StatementWords = {
  statement: "Owner statement",
  accommodation: "Accommodation",
  night: "night",
  nights: (n) => plural(n, "night", "nights"),
  nightsOf: (n, all) => `${String(n)} of ${plural(all, "night", "nights")}`,
  channelFee: "Channel fee",
  channelFees: "Channel fees",
  estimated: "estimated",
  withheldBy: (c) => `Tax withheld by ${c}`,
  withheld: "Tax withheld by the channel",
  cleaning: "Cleaning fee",
  cleaningOf: (n) => `Cleaning fees of ${plural(n, "stay", "stays")}`,
  cleaningShare: (p) => `the owner’s share is ${p}`,
  managementFee: "Management fee",
  feeOf: (p, amount, of) => `${p} of ${amount}, ${BASIS.en[of]}`,
  feeBand: (p, amount, of) => `${p} of ${amount}, ${BASIS.en[of]}: the rate agreed for this band`,
  feeFixed: "the fixed fee",
  forDays: (d, of) => `for ${String(d)} of ${String(of)} days`,
  feeRent: (rent) => `what is left above the guaranteed rent of ${rent}`,
  topUp: "Top-up to the guaranteed rent",
  topUpOf: (rent) => `the guaranteed rent is ${rent}`,
  feeVat: "VAT on the management fee",
  category: {
    cleaning: "Cleaning",
    consumables: "Consumables",
    maintenance: "Maintenance",
    linen: "Linen",
    other: "Other",
  },
  expenses: "Expenses",
  noReceipt: "no receipt",
  late: "approved after that month’s statement had gone out",
  markup: (c) => `Markup on ${c.toLowerCase()}`,
  markupAgreed: (p) => `${p}, as agreed`,
  ownerStay: "Owner stay",
  ownerStays: "Owner stays",
  stayFree: (used, of) =>
    of === null ? "free" : `free, ${String(used)} of ${String(of)} nights this year`,
  stayCharged: "charged per night",
  balance: "Balance from the statement before",
  balanceKept: "not paid out then",
  balanceOwed: "more had gone out than came in",
  heldBack: "Held back for coming expenses",
  heldBackOf: (p) => `${p}, as agreed; it comes back on the next statement`,
  released: "Held-back amount paid back",
  releasedFrom: "held back on the statement before",
  corrections: "Corrections to earlier statements",
  why: {
    gone: (m) => `cancelled or moved after the ${m} statement`,
    added: (m) => `came in after the ${m} statement`,
    price: (m) => `price changed after the ${m} statement`,
    fee: (m) => `channel fee reported after the ${m} statement`,
    restored: (m) => `stands again as on the ${m} statement`,
  },
  whyUnknown: {
    gone: "Night cancelled after its statement",
    price: "Price changed after its statement",
  },
  parts: {
    accommodation: "accommodation",
    channelFee: "channel fee",
    withheld: "tax withheld",
    cleaning: "cleaning fee",
    managementFee: "management fee",
    feeVat: "VAT on the fee",
    before: "corrected before",
  },
  written: "Correction",
  note: {
    estimated: (n) =>
      `The channel has not reported its fee for ${plural(n, "night", "nights")}. Its usual rate is used and marked as estimated.`,
    belowMinimum: (net, minimum) =>
      `${net} is below the agreed minimum payout of ${minimum}, so it is added to the next statement.`,
    belowZero:
      "More went out than came in. Nothing is paid now, and the amount comes off the next statement.",
    noAgreement: (d) => `The night of ${d} has no agreement and is not on this statement.`,
    revenueMoved: (p, more) =>
      `The revenue is ${p} ${more ? "higher" : "lower"} than on the statement before.`,
    corrected: (a) => `Earlier statements are corrected by ${a}.`,
    noReceipt: "An expense is billed without a receipt.",
  },
  terms: {
    percent: (p, of) => `The management fee is ${p} of ${BASIS.en[of]}.`,
    bands: (b, of) => `The management fee is taken of ${BASIS.en[of]}: ${b}.`,
    upTo: (p, a) => `${p} up to ${a}`,
    above: (p) => `${p} above`,
    fixed: (a) => `The management fee is ${a} for each period.`,
    rent: (a) => `The owner is guaranteed ${a} for each period.`,
  },
  paper: {
    owner: "Owner",
    property: "Property",
    period: "Period",
    number: "Statement",
    issued: "Issued",
    due: "Due to the owner",
    nothingDue: "Nothing is due",
    payable: "Paid out now",
    carried: "Added to the next statement",
    carriedOwed: "Taken off the next statement",
    stays: "Stays",
    guest: "Guest",
    dates: "Dates",
    nights: "Nights",
    fee: "Channel fee",
    net: "Net",
    noStays: "No nights in this period.",
    other: "Expenses, fees and corrections",
    item: "Item",
    date: "Date",
    amount: "Amount",
    howTitle: "How it adds up",
    terms: "What was agreed",
    notes: "Good to know",
    page: (n, of) => `Page ${String(n)} of ${String(of)}`,
    foot: "Every amount is counted for the nights stayed in this period.",
  },
};

const fr: StatementWords = {
  statement: "Relevé propriétaire",
  accommodation: "Hébergement",
  night: "nuit",
  nights: (n) => `${String(n)} ${n < 2 ? "nuit" : "nuits"}`,
  nightsOf: (n, all) => `${String(n)} sur ${String(all)} ${all < 2 ? "nuit" : "nuits"}`,
  channelFee: "Commission du canal",
  channelFees: "Commissions des canaux",
  estimated: "estimée",
  withheldBy: (c) => `Taxe retenue par ${c}`,
  withheld: "Taxe retenue par le canal",
  cleaning: "Frais de ménage",
  cleaningOf: (n) => `Frais de ménage de ${String(n)} ${n < 2 ? "séjour" : "séjours"}`,
  cleaningShare: (p) => `la part du propriétaire est de ${p}`,
  managementFee: "Frais de gestion",
  feeOf: (p, amount, of) => `${p} de ${amount}, ${FR_BASE[of]}`,
  feeBand: (p, amount, of) =>
    `${p} de ${amount}, ${FR_BASE[of]}, le taux convenu pour cette tranche`,
  feeFixed: "le forfait",
  forDays: (d, of) => `pour ${String(d)} jours sur ${String(of)}`,
  feeRent: (rent) => `ce qui reste au-dessus du loyer garanti de ${rent}`,
  topUp: "Complément au loyer garanti",
  topUpOf: (rent) => `le loyer garanti est de ${rent}`,
  feeVat: "TVA sur les frais de gestion",
  category: {
    cleaning: "Ménage",
    consumables: "Consommables",
    maintenance: "Entretien",
    linen: "Linge",
    other: "Autre",
  },
  expenses: "Dépenses",
  noReceipt: "sans justificatif",
  late: "approuvée après l’envoi du relevé de ce mois",
  markup: (c) => `Marge sur ${c.toLowerCase()}`,
  markupAgreed: (p) => `${p}, comme convenu`,
  ownerStay: "Séjour du propriétaire",
  ownerStays: "Séjours du propriétaire",
  stayFree: (used, of) =>
    of === null
      ? "gratuit"
      : `gratuit, ${String(used)} ${used < 2 ? "nuit" : "nuits"} sur ${String(of)} cette année`,
  stayCharged: "facturé par nuit",
  balance: "Solde du relevé précédent",
  balanceKept: "non versé alors",
  balanceOwed: "les dépenses avaient dépassé les recettes",
  heldBack: "Retenu pour les dépenses à venir",
  heldBackOf: (p) => `${p}, comme convenu ; rendu sur le prochain relevé`,
  released: "Montant retenu, rendu",
  releasedFrom: "retenu sur le relevé précédent",
  corrections: "Corrections de relevés précédents",
  why: {
    gone: (m) => `annulé ou déplacé après le relevé de ${m}`,
    added: (m) => `arrivé après le relevé de ${m}`,
    price: (m) => `prix modifié après le relevé de ${m}`,
    fee: (m) => `commission communiquée après le relevé de ${m}`,
    restored: (m) => `de nouveau comme sur le relevé de ${m}`,
  },
  whyUnknown: {
    gone: "Nuit annulée après son relevé",
    price: "Prix modifié après son relevé",
  },
  parts: {
    accommodation: "hébergement",
    channelFee: "commission du canal",
    withheld: "taxe retenue",
    cleaning: "frais de ménage",
    managementFee: "frais de gestion",
    feeVat: "TVA sur les frais",
    before: "déjà corrigé",
  },
  written: "Correction",
  note: {
    estimated: (n) =>
      `Le canal n’a pas communiqué sa commission pour ${String(n)} ${n < 2 ? "nuit" : "nuits"}. Son taux habituel est utilisé et indiqué comme estimé.`,
    belowMinimum: (net, minimum) =>
      `${net} est en dessous du versement minimum convenu de ${minimum} et s’ajoute au prochain relevé.`,
    belowZero:
      "Les dépenses dépassent les recettes. Rien n’est versé maintenant, et le montant est déduit du prochain relevé.",
    noAgreement: (d) => `La nuit du ${d} n’a pas de contrat et n’est pas sur ce relevé.`,
    revenueMoved: (p, more) =>
      `Le revenu est ${more ? "supérieur" : "inférieur"} de ${p} à celui du relevé précédent.`,
    corrected: (a) => `Des relevés précédents sont corrigés de ${a}.`,
    noReceipt: "Une dépense est facturée sans justificatif.",
  },
  terms: {
    percent: (p, of) => `Les frais de gestion sont de ${p} ${BASIS.fr[of]}.`,
    bands: (b, of) => `Les frais de gestion sont pris sur ${FR_BASE[of]} : ${b}.`,
    upTo: (p, a) => `${p} jusqu’à ${a}`,
    above: (p) => `${p} au-delà`,
    fixed: (a) => `Les frais de gestion sont de ${a} par période.`,
    rent: (a) => `Le propriétaire a ${a} garantis par période.`,
  },
  paper: {
    owner: "Propriétaire",
    property: "Logement",
    period: "Période",
    number: "Relevé",
    issued: "Établi le",
    due: "Dû au propriétaire",
    nothingDue: "Rien n’est dû",
    payable: "Versé maintenant",
    carried: "Ajouté au prochain relevé",
    carriedOwed: "Déduit du prochain relevé",
    stays: "Séjours",
    guest: "Voyageur",
    dates: "Dates",
    nights: "Nuits",
    fee: "Commission",
    net: "Net",
    noStays: "Aucune nuit dans cette période.",
    other: "Dépenses, frais et corrections",
    item: "Poste",
    date: "Date",
    amount: "Montant",
    howTitle: "Le calcul",
    terms: "Ce qui est convenu",
    notes: "Bon à savoir",
    page: (n, of) => `Page ${String(n)} sur ${String(of)}`,
    foot: "Chaque montant compte les nuits passées dans cette période.",
  },
};

const ar: StatementWords = {
  statement: "كشف المالك",
  accommodation: "الإقامة",
  night: "ليلة",
  nights: (n) => arabic(n, "ليلة واحدة", "ليلتان", "ليالٍ", "ليلة"),
  nightsOf: (n, all) => `${String(n)} من ${arabic(all, "ليلة واحدة", "ليلتين", "ليالٍ", "ليلة")}`,
  channelFee: "عمولة القناة",
  channelFees: "عمولات القنوات",
  estimated: "تقديرية",
  withheldBy: (c) => `ضريبة اقتطعتها ${c}`,
  withheld: "ضريبة اقتطعتها القناة",
  cleaning: "رسوم التنظيف",
  cleaningOf: (n) => `رسوم التنظيف عن ${arabic(n, "إقامة واحدة", "إقامتين", "إقامات", "إقامة")}`,
  cleaningShare: (p) => `حصة المالك ${p}`,
  managementFee: "رسوم الإدارة",
  feeOf: (p, amount, of) => `${p} من ${amount}، ${BASIS.ar[of]}`,
  feeBand: (p, amount, of) =>
    `${p} من ${amount}، ${BASIS.ar[of]}، وهي النسبة المتفق عليها لهذه الشريحة`,
  feeFixed: "الرسم الثابت",
  forDays: (d, of) => `عن ${String(d)} من ${String(of)} يومًا`,
  feeRent: (rent) => `ما زاد على الإيجار المضمون ${rent}`,
  topUp: "تكملة الإيجار المضمون",
  topUpOf: (rent) => `الإيجار المضمون ${rent}`,
  feeVat: "ضريبة القيمة المضافة على رسوم الإدارة",
  category: {
    cleaning: "تنظيف",
    consumables: "مستهلكات",
    maintenance: "صيانة",
    linen: "بياضات",
    other: "أخرى",
  },
  expenses: "المصاريف",
  noReceipt: "بلا إيصال",
  late: "اعتُمد بعد إرسال كشف ذلك الشهر",
  markup: (c) => `هامش على ${c}`,
  markupAgreed: (p) => `${p} كما هو متفق عليه`,
  ownerStay: "إقامة المالك",
  ownerStays: "إقامات المالك",
  stayFree: (used, of) =>
    of === null ? "مجانية" : `مجانية، ${String(used)} من ${String(of)} ليلة هذه السنة`,
  stayCharged: "محسوبة لكل ليلة",
  balance: "رصيد الكشف السابق",
  balanceKept: "لم يُدفع حينها",
  balanceOwed: "كان المصروف أكثر من الوارد",
  heldBack: "مبلغ محجوز لمصاريف قادمة",
  heldBackOf: (p) => `${p} كما هو متفق عليه، ويعود في الكشف القادم`,
  released: "إعادة المبلغ المحجوز",
  releasedFrom: "حُجز في الكشف السابق",
  corrections: "تصحيحات على كشوف سابقة",
  why: {
    gone: (m) => `أُلغيت أو نُقلت بعد كشف ${m}`,
    added: (m) => `وردت بعد كشف ${m}`,
    price: (m) => `تغيّر السعر بعد كشف ${m}`,
    fee: (m) => `أُبلغ عن عمولة القناة بعد كشف ${m}`,
    restored: (m) => `عادت كما كانت في كشف ${m}`,
  },
  whyUnknown: {
    gone: "ليلة أُلغيت بعد كشفها",
    price: "سعر تغيّر بعد كشفه",
  },
  parts: {
    accommodation: "الإقامة",
    channelFee: "عمولة القناة",
    withheld: "الضريبة المقتطعة",
    cleaning: "رسوم التنظيف",
    managementFee: "رسوم الإدارة",
    feeVat: "ضريبة الرسوم",
    before: "صُحح من قبل",
  },
  written: "تصحيح",
  note: {
    estimated: (n) =>
      `لم تُبلغ القناة عن عمولتها عن ${arabic(n, "ليلة واحدة", "ليلتين", "ليالٍ", "ليلة")}. استُخدمت نسبتها المعتادة وكُتب بجانبها أنها تقديرية.`,
    belowMinimum: (net, minimum) =>
      `${net} أقل من الحد الأدنى المتفق عليه للدفع ${minimum}، ويُضاف إلى الكشف القادم.`,
    belowZero: "المصروف أكثر من الوارد. لا يُدفع شيء الآن، ويُخصم المبلغ من الكشف القادم.",
    noAgreement: (d) => `ليلة ${d} بلا اتفاقية وليست في هذا الكشف.`,
    revenueMoved: (p, more) => `الإيراد ${more ? "أعلى" : "أقل"} بنسبة ${p} من الكشف السابق.`,
    corrected: (a) => `صُححت كشوف سابقة بمبلغ ${a}.`,
    noReceipt: "هناك مصروف محسوب بلا إيصال.",
  },
  terms: {
    percent: (p, of) => `رسوم الإدارة ${p} من ${BASIS.ar[of]}.`,
    bands: (b, of) => `تُحسب رسوم الإدارة من ${BASIS.ar[of]}: ${b}.`,
    upTo: (p, a) => `${p} حتى ${a}`,
    above: (p) => `${p} لما فوقه`,
    fixed: (a) => `رسوم الإدارة ${a} عن كل فترة.`,
    rent: (a) => `للمالك ${a} مضمونة عن كل فترة.`,
  },
  paper: {
    owner: "المالك",
    property: "الوحدة",
    period: "الفترة",
    number: "الكشف",
    issued: "صدر في",
    due: "المستحق للمالك",
    nothingDue: "لا شيء مستحق",
    payable: "يُدفع الآن",
    carried: "يُضاف إلى الكشف القادم",
    carriedOwed: "يُخصم من الكشف القادم",
    stays: "الإقامات",
    guest: "الضيف",
    dates: "التواريخ",
    nights: "الليالي",
    fee: "العمولة",
    net: "الصافي",
    noStays: "لا ليالي في هذه الفترة.",
    other: "المصاريف والرسوم والتصحيحات",
    item: "البند",
    date: "التاريخ",
    amount: "المبلغ",
    howTitle: "كيف حُسب",
    terms: "المتفق عليه",
    notes: "للعلم",
    page: (n, of) => `صفحة ${String(n)} من ${String(of)}`,
    foot: "كل مبلغ محسوب عن الليالي المقضية في هذه الفترة.",
  },
};

const WORDS: Record<StatementLanguage, StatementWords> = { en, fr, ar };
export const statementWords = (locale: string): StatementWords => WORDS[statementLanguage(locale)];
