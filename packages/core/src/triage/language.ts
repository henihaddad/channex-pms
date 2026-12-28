/**
 * The language a guest wrote in, read from the words themselves (spec 09 §9.2a). No model and no
 * network: a list of small, very common words per language decides, which is enough to pick the
 * reply's language and to know when a host needs a translation. Unsure is an answer too (`null`).
 */
import { withoutEdges } from "../shared/trim.js";

/** Languages told apart by their words; the others below are told apart by their script. */
const COMMON: Readonly<Record<string, string>> = {
  en: "the and is are you we to of for with can could would please thanks thank hello hi have our your there it this that what where when how will be from my not do i at on was were any but if so need like just they us an been which much more morning evening also got get great nice see stay house flat hot water there's isn't doesn't working key keys room door tonight today tomorrow yesterday early late one two night nights bring know find still thank",
  fr: "le la les des du et est une un nous vous je pour avec dans que qui où à au aux sur merci bonjour bonsoir pouvez pouvons possible quelle quel notre votre c'est s'il plaît plait y a il ce cette pas mais sont avons serait ou l'appartement d'arriver près de en on peut-on puis-je j'ai nos vos très bien beaucoup avez cordialement heure ne sommes plus eau chaude venir depuis matin soir demain hier aujourd'hui chez fait marche fonctionne toujours encore aussi comment combien chambre clé clés porte arrivée départ peut pourrait pourrions voudrais voudrions souhaitons aimerions quelqu'un rien pourquoi",
  es: "el la los las de y es una un para con que por gracias hola buenos buenas días tardes podemos puedo hay dónde donde cómo como cuándo cuando cuál cual qué nuestro nuestra muy pero está usted ustedes desde hasta también tenemos necesitamos en del al se nos me mi si sí no llegar llegamos a tiene tienen saludos hora señor agua caliente llave llaves puerta habitación funciona mañana noche hoy ayer queremos quisiera podría podrían coche aparcar venir nada alguien",
  pt: "o a os as de da do das dos em um uma para com que por obrigado obrigada olá ola bom boa dia tarde noite podemos posso há onde como quando qual nosso nossa muito mas está você vocês não nao são chegar chegamos temos precisamos tem no na e é se nos me minha meu pode ser à cumprimentos hora água quente chave chaves porta quarto funciona amanhã hoje ontem queremos queria poderia poderíamos carro estacionar vir nada alguém",
  it: "il lo la gli le di e è una un per con che grazie ciao buongiorno buonasera possiamo posso c'è dove come quando quale nostro nostra molto ma non sono siamo arrivare arriviamo abbiamo vorremmo della del alla nel mille tutto qual a da si ci in al vorrei saluti ora prima acqua calda chiave chiavi porta camera funziona stamattina stasera domani oggi ieri vogliamo potremmo macchina parcheggiare venire niente qualcuno",
  de: "der die das und ist ein eine wir sie ich für mit zu im den dem nicht danke hallo guten können kann gibt wo wie wann was welche unser unsere sehr aber auch bitte haben sind uns es auf von bei am um morgen tag abend zum zur einen wäre möglich könnten viele grüße uhr noch wasser kein keine schlüssel tür zimmer funktioniert seit heute gestern früher später auto parken jemand nichts kommen",
  nl: "de het een en is wij we u jullie ik voor met te niet dank bedankt hallo goedemorgen goedendag goedenavond kunnen kan er waar hoe wanneer wat welke ons onze heel maar ook graag hebben zijn op van bij alstublieft om uur nog zou mogelijk groeten hebt heeft water geen sleutel sleutels deur kamer werkt sinds vandaag vanavond gisteren eerder later auto parkeren iemand niets komen",
  pl: "dzień dobry dziękuję czy jest nie się proszę na do w z mamy możemy gdzie jak kiedy pan pani pana dla i że to jesteśmy pozdrawiam o nas mój psów",
  cs: "dobrý den děkuji je se na můžeme kde jak kdy prosím máme jsme v a pro děkujeme bychom s to pes",
  tr: "merhaba teşekkürler teşekkür ederim var mı mi için bir ve nerede nasıl lütfen biz bu çok ne saat evet hayır günaydın",
  sv: "hej tack och är vi att det för med kan var hur på en ett inte ni vad när vår mycket klockan",
  da: "hej tak og er vi at det for med kan hvor hvordan på en et ikke i hvad hvornår vores meget klokken",
};

const WORDS: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const [lang, list] of Object.entries(COMMON))
    for (const w of new Set(list.split(" "))) m.set(w, [...(m.get(w) ?? []), lang]);
  return m;
})();

/**
 * What a word loses or glues on: "d'eau", "pouvez-vous", "it's". French alone shortens je, ne, me,
 * te and que; de, le, la and se it shares with Italian.
 */
const GLUED: ReadonlyArray<[RegExp, ReadonlyArray<[string, number]>]> = [
  [/^(j|n|m|t|qu|jusqu|lorsqu|puisqu)'\p{L}/u, [["fr", 0.8]]],
  [
    /^(d|l|s|c)'\p{L}/u,
    [
      ["fr", 0.45],
      ["it", 0.4],
    ],
  ],
  [/^\p{L}+'(t|re|s|ll|ve|m|d)$/u, [["en", 0.8]]],
];

/** Letters only one or two of these languages use. */
const LETTERS: ReadonlyArray<[RegExp, string, number]> = [
  [/[ãõ]/g, "pt", 1.5],
  [/[ñ¿¡]/g, "es", 2],
  [/ß/g, "de", 2],
  [/[äöü]/g, "de", 0.5],
  [/[œêîû]/g, "fr", 1],
  [/[łąęśżźćń]/g, "pl", 1.5],
  [/[řěů]/g, "cs", 2],
  [/[ışğ]/g, "tr", 1.5],
  [/å/g, "sv", 1],
  [/[æø]/g, "da", 2],
];

/** Scripts that name their language on their own, near enough to translate from. */
const SCRIPTS: ReadonlyArray<[RegExp, string]> = [
  [/\p{Script=Arabic}/u, "ar"],
  [/\p{Script=Hebrew}/u, "he"],
  [/\p{Script=Greek}/u, "el"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "ja"],
  [/\p{Script=Hangul}/u, "ko"],
  [/\p{Script=Han}/u, "zh"],
  [/\p{Script=Devanagari}/u, "hi"],
  [/\p{Script=Thai}/u, "th"],
  [/[іїєґ]/iu, "uk"],
  [/\p{Script=Cyrillic}/u, "ru"],
];

/** The language of a text as a two-letter code, or `null` when its words do not settle it. */
export function detectLanguage(text: string): string | null {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return null;
  for (const [re, lang] of SCRIPTS) {
    const hits = text.match(new RegExp(re.source, `${re.flags.replace("g", "")}g`))?.length ?? 0;
    // Ukrainian is decided by a few letters of its own; the other scripts must carry the text
    if (lang === "uk" ? hits > 0 : hits / letters > 0.4) return lang;
  }
  const lower = text.toLowerCase().replace(/[’`´]/g, "'");
  const score = new Map<string, number>();
  const add = (lang: string, n: number) => score.set(lang, (score.get(lang) ?? 0) + n);
  for (const raw of lower.match(/[\p{L}'-]+/gu) ?? []) {
    const w = withoutEdges(raw, "'-");
    // a word many languages share says little; a word only one uses says a lot
    const say = (word: string): boolean => {
      const langs = WORDS.get(word) ?? [];
      for (const l of langs) add(l, 1 / langs.length);
      return langs.length > 0;
    };
    if (say(w)) continue;
    for (const [re, langs] of GLUED) if (re.test(w)) for (const [l, n] of langs) add(l, n);
    if (/['-]/.test(w)) for (const part of w.split(/['-]/)) if (part.length > 1) say(part);
  }
  for (const [re, lang, weight] of LETTERS) if (lower.match(re)) add(lang, weight);
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 0.9) return null;
  return second && best[1] < second[1] * 1.2 ? null : best[0];
}
