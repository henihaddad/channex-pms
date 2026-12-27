/**
 * The language a guest wrote in, read from the words themselves (spec 09 §9.2a). No model and no
 * network: a list of small, very common words per language decides, which is enough to pick the
 * reply's language and to know when a host needs a translation. Unsure is an answer too (`null`).
 */

/** Languages told apart by their words; the others below are told apart by their script. */
const COMMON: Readonly<Record<string, string>> = {
  en: "the and is are you we to of for with can could would please thanks thank hello hi have our your there it this that what where when how will be from my not do i at on was were any but if so need like just they us an been which much more morning evening also got get great nice see stay house flat",
  fr: "le la les des du et est une un nous vous je pour avec dans que qui où à au aux sur merci bonjour bonsoir pouvez pouvons possible quelle quel notre votre c'est s'il plaît plait y a il ce cette pas mais sont avons serait ou l'appartement d'arriver près de en on peut-on puis-je j'ai nos vos très bien beaucoup avez cordialement heure ne sommes",
  es: "el la los las de y es una un para con que por gracias hola buenos buenas días tardes podemos puedo hay dónde donde cómo como cuándo cuando cuál cual qué nuestro nuestra muy pero está usted ustedes desde hasta también tenemos necesitamos en del al se nos me mi si sí no llegar llegamos a tiene tienen saludos hora señor",
  pt: "o a os as de da do das dos em um uma para com que por obrigado obrigada olá ola bom boa dia tarde noite podemos posso há onde como quando qual nosso nossa muito mas está você vocês não nao são chegar chegamos temos precisamos tem no na e é se nos me minha meu pode ser à cumprimentos hora",
  it: "il lo la gli le di e è una un per con che grazie ciao buongiorno buonasera possiamo posso c'è dove come quando quale nostro nostra molto ma non sono siamo arrivare arriviamo abbiamo vorremmo della del alla nel mille tutto qual a da si ci in al vorrei saluti ora prima",
  de: "der die das und ist ein eine wir sie ich für mit zu im den dem nicht danke hallo guten können kann gibt wo wie wann was welche unser unsere sehr aber auch bitte haben sind uns es auf von bei am um morgen tag abend zum zur einen wäre möglich könnten viele grüße uhr noch",
  nl: "de het een en is wij we u jullie ik voor met te niet dank bedankt hallo goedemorgen goedendag goedenavond kunnen kan er waar hoe wanneer wat welke ons onze heel maar ook graag hebben zijn op van bij alstublieft om uur nog zou mogelijk groeten hebt heeft",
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
    const w = raw.replace(/^['-]+|['-]+$/g, "");
    // a word many languages share says little; a word only one uses says a lot
    const langs = WORDS.get(w) ?? [];
    for (const l of langs) add(l, 1 / langs.length);
  }
  for (const [re, lang, weight] of LETTERS) if (lower.match(re)) add(lang, weight);
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 0.9) return null;
  return second && best[1] < second[1] * 1.2 ? null : best[0];
}
