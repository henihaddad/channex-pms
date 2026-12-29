import { normaliseQuestion } from "../replies/intents.js";
import { latinDigits } from "../shared/digits.js";
import { bareWord, compile, list, TongueWords, TONGUES, type Phrases } from "./notation.js";
import type { Want } from "./types.js";

/**
 * "Is there a pool?" is answered by the sentence about the pool; "what time does it close?" only
 * by one with an hour in it. What the guest wants to hear of a thing, and whether a text says it.
 */
const COST = compile(
  list(
    "free !(from|on|between|until|till|to|time)|how much|cost|costs|price*|pay|paid|paying|charge !(our|my|the|a|an|it)|charges|charged|fee|fees",
    "gratuit*|combien !(de temps)|cout*|prix|payant*|payer|tarif*|frais",
    "gratis|gratuito|gratuita|cuanto (cuesta|es|vale|seria|costaria)|cuesta*|precio*|pagar|de pago",
    "gratis|gratuito|gratuita|quanto (custa|e|fica|seria)|custa*|preco*|pagar|pago|paga",
    "gratis|gratuito|gratuita|quanto (costa|viene|e|sarebbe)|costa|costano|prezzo|prezzi|pagare|a pagamento",
    "kostenlos*|gratis|umsonst|wie viel kostet|wieviel kostet|kostet|kosten|kostenpflichtig*|preis*|bezahlen|zahlen|gebuhr*",
    "gratis|hoeveel kost|kost|kosten|prijs|prijzen|betalen|betaald",
    "مجاني*|مجانا|بكم|سعر*|تكلفه|يكلف|رسوم|ندفع|كم السعر",
  ),
);
/** "Is the beach near?", and not "is there parking near the flat?", which asks for the parking. */
const DISTANCE = compile(
  list(
    "how (far|close|near|long)|(within)? walking distance|distance|far|(is|are) !(there|any) * (close|near) !(at|on|until|early|late)|close enough",
    "(a)? quelle distance|loin|distance|combien de temps",
    "(a)? que distancia|lejos|distancia|cuanto se tarda|cuanto tiempo",
    "(a)? que distancia|longe|distancia|quanto tempo",
    "(a)? che distanza|lontano|lontana|quanto dista|distanza|quanto tempo",
    "wie weit|entfernt|entfernung|weit|wie lange",
    "hoe ver|afstand|ver|hoe lang",
    "كم تبعد|كم يبعد|بعيد*|المسافه",
  ),
);
/** "What time does the pool close?" */
const WHEN = compile(
  list(
    "what time|which time|until when|till when|from when|how late|opening (hours|times)|when (does|do|is|are|can|may|will)|open|opens|closes|closed|close (at|until|on|early|late|today|tomorrow)|(does|do|will) * close !(to|by|enough|near)",
    "quelle heure|quelles heures|jusqu a quand|horaire*|quand (est|sont|ouvre|ouvrent|ferme|ferment|peut|peuvent|part|passe)|ouvert*|ferme",
    "que hora|que horas|hasta cuando|horario*|cuando (abre|abren|cierra|cierran|es|esta|sale|pasa|podemos|se)|abierto*|cerrado*",
    "que horas|que hora|ate quando|horario*|quando (abre|abrem|fecha|fecham|e|esta|sai|passa|podemos)|aberto*|fechado*",
    "che ora|che ore|fino a quando|orari*|quando (apre|aprono|chiude|chiudono|e|parte|passa|possiamo)|aperto|aperta|chiuso",
    "wie viel uhr|wieviel uhr|welcher uhrzeit|wann|offnungszeiten|geoffnet|geschlossen",
    "hoe laat|wanneer|openingstijden|open|gesloten",
    "متي|اي ساعه|الساعه كم|كم الساعه|مواعيد|اوقات|يفتح|يغلق",
  ),
);
const HOW = compile(
  list(
    "how * (use|work|works|turn|switch|operate|start|open)",
    "comment * (fonctionne|fonctionnent|marche|marchent|allumer|allume|utiliser|utilise|ouvrir|mettre|s en sert)",
    "como * (funciona|funcionan|enciende|encender|usar|usa|abre|abrir|pone|poner)",
    "como * (funciona|funcionam|liga|ligar|usar|usa|abre|abrir)",
    "come * (funziona|funzionano|accende|accendere|usa|usare|apre|aprire)",
    "wie * (funktioniert|funktionieren|bedient|benutzt|benutze|benutzen|schalte|schaltet|macht|offnet|offne)",
    "hoe * (werkt|werken|gebruik|gebruiken|zet|zetten|open|openen)",
    "كيف * (يعمل|تعمل|نشغل|تشغيل|استخدام|نستخدم|نفتح)",
  ),
);
/** "Is there an iron?", "do you have a cot?" */
const EXISTS = compile(
  list(
    "is there|are there|is any|will there be|(do|did) you (have|offer|provide)|(have|has) you got|do we (have|get)|(does|do) (it|the|your|this|our) * (have|offer|come with|provide)|(is|are) * (provided|included|supplied|available)|there is|there s|there are|if you have",
    "y a t il|il y a|il y aurait|y a|avez vous|vous avez|as tu|(dispose|disposez|disposons)|(est|sont) * (fourni*|inclus*|disponible*)|(appartement|logement|maison|studio) a|possede|equipe*",
    "hay !(que)|tienen|teneis|tienes|tiene|dispone*|cuenta con|habra|(esta|estan) * (incluid*|disponible*)",
    "ha !(que)|tem !(que|de)|tens !(que|de)|existe*|dispoe*|havera|(esta|estao) * (incluid*|disponive*)",
    "c e|ci sono|avete|hai|ha|ci sara|dispone|(e|sono) * (inclus*|fornit*|disponibil*|present*)|dotat*",
    "gibt es|gibt s|haben sie|hast du|habt ihr|haben wir|hat (die|das|der|ihre|eure)|verfugt|(ist|sind) * (vorhanden|verfugbar|inklusive|enthalten)|ausgestattet",
    "is er|zijn er|heeft u|heb je|hebben jullie|hebben we|heeft (het|de|uw|jullie)|(is|zijn) * (aanwezig|beschikbaar|inbegrepen)",
    "(هل)? (يوجد|توجد|يتوفر|تتوفر|هناك|لديكم|عندكم)|هل في|متوفر*|متاح*|موجود*",
  ),
);
/** Beside one of these, "is there" asks for more than a yes. */
const MORE_THAN_WHETHER = compile(
  list(
    "where|when|how|which|what|who|why",
    "ou (est|sont|se|peut|puis|pouvons|trouver|y)|quand|comment|quel*|qui|pourquoi|combien",
    "donde|cuando|como|cual*|quien|cuant*|que (tipo|clase|hora)",
    "onde|quando|como|qual|quais|quem|quant*|que (tipo|horas)",
    "dove|dov|quando|come|quale|quali|qual|chi|quant*|che (tipo|ora)",
    "wo|wohin|wann|wie|welche*|was fur|wer|wozu",
    "waar|wanneer|hoe|welk*|wat voor|wie",
    "اين|وين|متي|كيف|كم|اي|من (هو|هي)",
  ),
);

/**
 * Whether a sentence (`padded`) asks no more of something than that it is there; `bare` when it is
 * nothing but the name of it: "hairdryer?"
 */
export const onlyWhether = (text: string, bare: boolean): boolean =>
  (bare || EXISTS.in(text)) && !MORE_THAN_WHETHER.in(text);

/** The words instructions are made of: "press start" says how, "it is in the bathroom" does not. */
const INSTRUCTIONS = new TongueWords({
  en: "press* turn* push* use select* set switch* program* button* remote plug* hold put takes open* start* pull* choose wait* insert*",
  fr: "appuy* tourn* pouss* utilis* selectionn* regl* programme* bouton* telecommande branch* mettez mettre ouvr* tirez choisi* attend* inser*",
  es: "puls* gir* empuj* usa* seleccion* programa* boton* mando enchuf* pon* abr* tir* elig* esper* inser* enciend*",
  pt: "carreg* prem* gir* rod* empurr* us* selecion* programa* bota* comando lig* ponha coloqu* abr* pux* escolh* esper* inser*",
  it: "prem* gir* sping* usa* selezion* imposta* programma* pulsant* telecomando attacc* mett* apr* tir* scegli* attend* inser* accend*",
  de: "druck* dreh* benutz* wahl* stell* programm* knopf taste fernbedienung steck* halt* offn* zieh* wart* schalt* einschalt* leg*",
  nl: "druk* draai* duw* gebruik* kies* stel* programma* knop* afstandsbediening steek* houd* zet* open* trek* wacht* schakel*",
  ar: "اضغط* ادر استخدم* اختر زر جهاز ضع افتح شغل انتظر",
});

const LISTS: ReadonlyArray<readonly [Want, Phrases]> = [
  ["price", COST],
  ["hour", WHEN],
  ["distance", DISTANCE],
  ["how", HOW],
];

/** What is asked of the things in a sentence (`padded`), beside that they are there. */
export const wantsIn = (text: string): Want[] =>
  LISTS.flatMap(([want, said]) => (said.in(text) ? [want] : []));

/** The list a want is found by: its words are understood wherever it is asked. */
export const WANT_WORDS: Readonly<Record<Want, Phrases>> = {
  price: COST,
  hour: WHEN,
  distance: DISTANCE,
  how: HOW,
};

const MONEY =
  /[€$£]|(?:^|\s)\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|gbp|pounds?|chf|tnd|dt|dinars?|mad|dh|dirhams?|aed|sar|brl|reais)(?=\W|$)/iu;
const CLOCK =
  /(?:^|\D)\d{1,2}(?:[:.h]\d{2}|\s?(?:am|pm|h|hs|uhr|uur|heures?|horas?|ore))(?=\W|$)|24\s?\/\s?7/iu;

/** "200 m away", "5 minutes on foot", and not "every 20 minutes". */
const LENGTH =
  /(?<!(?:every|toutes les|tous les|cada|ogni|alle|elke|كل)\s)(?<![\d.,:])\d+(?:[.,]\d+)?\s?(?:k?m|mts?|kms?|(?:kilo)?(?:met(?:er|re|ro)s?|mètres?|metri)|streets?|rues?|calles?|cuadras?|ruas?|strade|isolati|stra(?:ß|ss)en|straten|min(?:s|\.|ut(?:e[sn]?|os?|i))?|minuut|miles?|yards?|blocks?|متر|أمتار|كم|كيلومتر|دقيقة|دقائق)(?=[^\p{L}\p{N}]|$)/iu;
/** Said without a number, and enough to find it. */
const NEXT_TO = compile(
  list(
    "next door|(around|round) the corner|on the corner|opposite|across (the|from)|in front of|downstairs|(in|on) the (same|ground) (street|building|floor)|(at|to) the end of the (street|road)|(one|two|three|a few) (streets|street|blocks|block|doors|steps)",
    "(juste)? a cote|en face|au coin|au bout de la rue|en bas (de|du)|au rez de chaussee|dans la (meme)? rue|a (une|deux|trois|quelques) (rue|rues|pas|portes)",
    "al lado|enfrente|en la esquina|a la vuelta|en la misma calle|en la planta baja|al final de la calle|a (una|dos|tres|pocas|pocos) (calle|calles|cuadra|cuadras|puertas|pasos)",
    "ao lado|em frente|na esquina|na mesma rua|no res do chao|ao fundo da rua|a (uma|duas|tres|poucas|poucos) (rua|ruas|portas|passos)",
    "accanto|di fronte|dietro l angolo|all angolo|sotto casa|nella stessa (via|strada)|al piano terra|a (una|due|tre|poche|pochi) (via|vie|strada|strade|isolati|porte|passi)",
    "nebenan|gegenuber|um die ecke|an der ecke|im erdgeschoss|im selben haus|in (derselben|der gleichen) strasse|(eine|zwei|drei|ein paar) (strasse|strassen|hauser|schritte|turen) (weiter|entfernt)",
    "hiernaast|tegenover|om de hoek|op de hoek|op de begane grond|in dezelfde straat|(een|twee|drie|een paar) (straat|straten|huizen|deuren|stappen) (verder|verderop)",
    "بجوار|بجانب|مقابل|امام|في نفس الشارع|الطابق الارضي|علي بعد (شارع|شارعين|خطوات)",
  ),
);

/** Whether a text of the host says what was wanted: a price, an hour, a distance, a way to do it. */
export function tells(want: Want, text: string): boolean {
  const words = ` ${normaliseQuestion(text)} `;
  switch (want) {
    case "price":
      return MONEY.test(text) || COST.in(words);
    case "hour":
      return CLOCK.test(latinDigits(text));
    case "distance":
      return LENGTH.test(latinDigits(text)) || NEXT_TO.in(words);
    case "how":
      return words.split(" ").some((w) => w !== "" && INSTRUCTIONS.has(bareWord(w), TONGUES));
  }
}
