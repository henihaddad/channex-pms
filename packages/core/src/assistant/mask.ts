/**
 * Private details never reach a model (spec 09 §9.3a, spec 13 §13.4). They are swapped for
 * placeholders before the text leaves and put back when the answer returns, so "Hi Ana" goes out
 * as "Hi [name_1]" and the guest still reads their name.
 */

type Kind = "name" | "email" | "phone" | "link" | "code";

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/giu;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/gu;
/** A passport, a booking reference, a serial number: letters and digits together, long enough. */
const REFERENCE =
  /(?<![\p{L}\p{N}_[])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{7,}(?![\p{L}\p{N}_])/gu;
const PHONE = /(?<![\p{L}\p{N}.,:/-])\+?\d(?:[\s().-]{0,2}\d){7,14}(?![\p{N}]|[.,:/-]\d)/gu;
/** "the code is 4471#", "PIN: 90 21": short figures are secret only next to a word that says so. */
const CODE =
  /((?<!\p{L})(?:door ?code|gate ?code|code|passcode|pin|kode|c[oó]digo|codice|رمز|الرمز)(?!\p{L})[^\d\n]{0,20}?)(\d(?:[ -]?\d){2,9}[#*]?)/giu;
const PASSWORD =
  /((?<!\p{L})(?:password|passwort|kennwort|mot de passe|mdp|contrase[ñn]a|clave|senha|palavra-passe|wachtwoord|كلمة السر|كلمة المرور)(?!\p{L})\s*(?:is|est|es|é|è|ist|:|=)?\s*:?\s*["“«]?)([^\s"”»]{4,})/giu;
const DATE =
  /^(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})(?:\D+\d{1,2}[./-]\d{1,2}[./-]\d{2,4})?$/u;
const TOKEN = /\[\s?(name|email|phone|link|code)[_ ](\d{1,3})\s?\]/giu;

const SPACED_TOKEN = /([^\S\n]*)\[\s?(name|email|phone|link|code)[_ ](\d{1,3})\s?\]/giu;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Details known from the booking and the guide, which no pattern would recognise. */
export interface Known {
  names: readonly string[];
  /** Door codes, Wi-Fi passwords. */
  secrets: readonly string[];
}

/**
 * One mask covers every text of one request: the same detail gets the same placeholder in the
 * guest's message, the guide and the draft, so the model can tell that they are one thing.
 */
export class Mask {
  private readonly held: Array<{ token: string; value: string }> = [];
  private readonly names: RegExp | null;
  private readonly secrets: readonly string[];

  constructor(known: Known = { names: [], secrets: [] }) {
    // "Ana Maria Silva" hides as a whole first, then each part that is long enough to be a name
    const names = known.names.flatMap((n) => [n.trim(), ...n.trim().split(/\s+/)]);
    const usable = [...new Set(names)].filter((n) => /\p{L}/u.test(n) && [...n].length >= 2);
    usable.sort((a, b) => b.length - a.length);
    this.names =
      usable.length > 0
        ? new RegExp(
            `(?<![\\p{L}\\p{N}_[])(?:${usable
              .flatMap((n) => [n, n.toUpperCase()])
              .map(escape)
              .join("|")})(?![\\p{L}\\p{N}_])`,
            "gu",
          )
        : null;
    this.secrets = [...new Set(known.secrets.map((s) => s.trim()))]
      .filter((s) => s.length >= 4)
      .sort((a, b) => b.length - a.length);
  }

  private token(kind: Kind, value: string): string {
    const had = this.held.find((h) => h.value === value && h.token.startsWith(`[${kind}_`));
    if (had) return had.token;
    const n = this.held.filter((h) => h.token.startsWith(`[${kind}_`)).length + 1;
    const token = `[${kind}_${String(n)}]`;
    this.held.push({ token, value });
    return token;
  }

  hide(text: string): string {
    let out = text;
    // placeholders of our own shape in somebody's text would be "restored" into something else
    out = out.replace(TOKEN, (m) => m.replace("[", "(").replace("]", ")"));
    for (const s of this.secrets)
      if (out.includes(s)) out = out.split(s).join(this.token("code", s));
    out = out.replace(EMAIL, (m) => this.token("email", m));
    out = out.replace(LINK, (m) => {
      const tail = /[.,;:!?]+$/u.exec(m)?.[0] ?? "";
      return this.token("link", m.slice(0, m.length - tail.length)) + tail;
    });
    out = out.replace(IBAN, (m) => this.token("code", m));
    for (const near of [CODE, PASSWORD])
      out = out.replace(near, (m, before: string, value: string) => {
        const secret = value.replace(/[.,;:!?)]+$/u, "");
        // too short once the full stop is off, or hidden already: "password is wrong." stays readable
        return value.startsWith("[") || secret.length < 3
          ? m
          : before + this.token("code", secret) + value.slice(secret.length);
      });
    out = out.replace(PHONE, (m) => (DATE.test(m.trim()) ? m : this.token("phone", m)));
    out = out.replace(REFERENCE, (m) => this.token("code", m));
    if (this.names) out = out.replace(this.names, (m) => this.token("name", m));
    return out;
  }

  /** The answer with the details back in place. A placeholder the model made up is taken out. */
  restore(text: string): string {
    return text.replace(SPACED_TOKEN, (_m, space: string, kind: string, n: string) => {
      const token = `[${kind.toLowerCase()}_${String(Number(n))}]`;
      const value = this.held.find((h) => h.token === token)?.value;
      return value === undefined ? "" : `${space}${value}`;
    });
  }

  /** Details of `source` that did not survive into `answer`: a translation must keep them all. */
  lost(source: string, answer: string): string[] {
    const kept = new Set(
      [...answer.matchAll(TOKEN)].map((m) => `${m[1]!.toLowerCase()}_${String(Number(m[2]))}`),
    );
    return [
      ...new Set(
        [...source.matchAll(TOKEN)].map((m) => `${m[1]!.toLowerCase()}_${String(Number(m[2]))}`),
      ),
    ]
      .filter((t) => !kept.has(t))
      .flatMap((t) => this.held.filter((h) => h.token === `[${t}]`).map((h) => h.value));
  }

  /** How many details were held back. */
  get count(): number {
    return this.held.length;
  }
}
