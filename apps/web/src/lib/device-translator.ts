/**
 * The browser's own translator (Chrome and Edge on a computer, spec 09 §9.3a): the words never leave
 * the machine, it costs nothing, and it needs no key. Other browsers do not have one, so every
 * caller has another way or says what would help.
 *
 * docs: https://developer.mozilla.org/docs/Web/API/Translator_and_Language_Detector_APIs
 */

type Ability = "unavailable" | "downloadable" | "downloading" | "available";
interface Pair {
  sourceLanguage: string;
  targetLanguage: string;
}
interface DeviceTranslator {
  translate(text: string): Promise<string>;
}
interface TranslatorApi {
  availability(pair: Pair): Promise<Ability>;
  create(
    pair: Pair & {
      signal?: AbortSignal;
      monitor?: (m: {
        addEventListener(type: "downloadprogress", listener: (e: { loaded: number }) => void): void;
      }) => void;
    },
  ): Promise<DeviceTranslator>;
}
interface DetectorApi {
  availability(): Promise<Ability>;
  create(): Promise<{
    detect(text: string): Promise<Array<{ detectedLanguage: string; confidence: number }>>;
  }>;
}

const api = <T>(name: string): T | null =>
  typeof window !== "undefined" && name in window
    ? (window as unknown as Record<string, T>)[name]!
    : null;

/** Some browsers have the translator and never answer about it: no answer in time is a no. */
const ANSWER_MS = 1_500;
const inTime = <T>(asked: Promise<T>): Promise<T | "unavailable"> =>
  Promise.race([
    asked,
    new Promise<"unavailable">((done) => setTimeout(() => done("unavailable"), ANSWER_MS)),
  ]);

/** Pairs this browser promised and did not deliver: not offered again until the page is loaded anew. */
const dead = new Set<string>();

/** Whether this browser can do it: right now, after a download, or not at all. */
export async function deviceAbility(from: string, to: string): Promise<Ability> {
  const translator = api<TranslatorApi>("Translator");
  if (!translator || from === to || dead.has(`${from}>${to}`)) return "unavailable";
  try {
    return await inTime(translator.availability({ sourceLanguage: from, targetLanguage: to }));
  } catch {
    return "unavailable";
  }
}

/** A download that shows no sign of life for this long is given up: there are other ways. */
const SILENT_MS = 10_000;

/** A translator for one pair. The browser may promise a download that never starts, so it is timed. */
function open(
  translator: TranslatorApi,
  from: string,
  to: string,
  onProgress?: (loaded: number) => void,
): Promise<DeviceTranslator> {
  const over = new AbortController();
  return new Promise((done, fail) => {
    const giveUp = () => {
      over.abort();
      fail(new Error("no answer"));
    };
    let timer = setTimeout(giveUp, SILENT_MS);
    translator
      .create({
        sourceLanguage: from,
        targetLanguage: to,
        signal: over.signal,
        monitor: (m) => {
          m.addEventListener("downloadprogress", (e) => {
            clearTimeout(timer);
            timer = setTimeout(giveUp, SILENT_MS);
            onProgress?.(e.loaded);
          });
        },
      })
      .then(done, fail)
      .finally(() => clearTimeout(timer));
  });
}

/** One translator per pair: making one loads a model, translating with it is quick. */
const made = new Map<string, Promise<DeviceTranslator>>();

/**
 * The text in another language, or null when this browser cannot. Must be called from a click when
 * the language has to be downloaded first; `onProgress` hears how far that is (0 to 1).
 */
export async function translateOnDevice(
  text: string,
  from: string,
  to: string,
  onProgress?: (loaded: number) => void,
): Promise<string | null> {
  const translator = api<TranslatorApi>("Translator");
  if (!translator) return null;
  const pair = `${from}>${to}`;
  try {
    const one = made.get(pair) ?? open(translator, from, to, onProgress);
    made.set(pair, one);
    const t = await one;
    // paragraph by paragraph: the translator joins lines, and an address or a list needs them
    const lines: string[] = [];
    for (const line of text.split("\n"))
      lines.push(line.trim() === "" ? line : await t.translate(line));
    return lines.join("\n");
  } catch {
    made.delete(pair);
    dead.add(pair);
    return null;
  }
}

/** The browser's guess at a language our own word lists do not know. */
export async function detectOnDevice(text: string): Promise<string | null> {
  const detector = api<DetectorApi>("LanguageDetector");
  if (!detector) return null;
  try {
    if ((await inTime(detector.availability())) === "unavailable") return null;
    const [best] = await (await detector.create()).detect(text);
    return best && best.confidence > 0.6 && best.detectedLanguage !== "und"
      ? best.detectedLanguage.slice(0, 2)
      : null;
  } catch {
    return null;
  }
}

/** Translate guests' messages without asking, on this computer only (`useRemembered`). */
export const AUTO_TRANSLATE = "pms.translate.auto";
