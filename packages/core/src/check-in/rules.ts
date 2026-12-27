/** The rules a guest reads and signs, and the signature (spec 10 §10.6a). */

/** What the text may take from the booking, as in the message templates: `{{booking.arrival}}`. */
export const RULES_VARIABLES = [
  "guest.first_name",
  "guest.last_name",
  "booking.arrival",
  "booking.departure",
  "booking.nights",
  "booking.guests",
  "booking.total",
  "booking.reference",
  "property.name",
  "property.address",
  "property.check_in_time",
  "property.check_out_time",
  "property.contact_phone",
] as const;
export type RulesVariable = (typeof RULES_VARIABLES)[number];
export type RulesValues = Readonly<Partial<Record<RulesVariable, string>>>;

/** `{{section.key}}`, or the single-brace form the guide editor shows. */
const VAR = /\{\{\s*([a-z_]+\.[a-z_]+)\s*\}\}|\{\s*([a-z_]+\.[a-z_]+)\s*\}/g;
/** Where a value is not known, the line is left to be filled in, as on paper. */
export const BLANK = "______";

export interface FilledRules {
  text: string;
  /** Known names without a value for this stay. */
  missing: string[];
  /** Names nothing can stand for. */
  unknown: string[];
}

/** The text as this guest reads it. */
export function fillRules(body: string, values: RulesValues): FilledRules {
  const missing = new Set<string>();
  const unknown = new Set<string>();
  const text = body.replace(VAR, (_, two: string | undefined, one: string | undefined) => {
    const name = (two ?? one)!;
    if (!RULES_VARIABLES.includes(name as RulesVariable)) unknown.add(name);
    else {
      const value = values[name as RulesVariable]?.trim();
      if (value) return value;
      missing.add(name);
    }
    return BLANK;
  });
  return { text, missing: [...missing], unknown: [...unknown] };
}

/** The box a signature is drawn in; every screen and the printed page scale it. */
export const SIGNATURE_BOX = { width: 600, height: 200 } as const;
const MAX_SIGNATURE = 30_000;

/** Strokes only: moves and lines between whole points inside the box, and nothing else. */
export function isSignature(path: string): boolean {
  if (path.length > MAX_SIGNATURE || !/^(?:[ML]\d{1,3} \d{1,3})+$/.test(path)) return false;
  let lines = 0;
  for (const [, kind, x, y] of path.matchAll(/([ML])(\d+) (\d+)/g)) {
    if (Number(x) > SIGNATURE_BOX.width || Number(y) > SIGNATURE_BOX.height) return false;
    if (kind === "L") lines++;
  }
  // a tap is not a signature
  return path.startsWith("M") && lines >= 2;
}

/** Blank lines make paragraphs; a short line of its own that ends without a stop is a heading. */
export function rulesBlocks(
  text: string,
): ReadonlyArray<{ kind: "heading" | "text" | "list"; lines: readonly string[] }> {
  return text
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim());
      if (lines.every((l) => /^[-•*]\s+/.test(l)))
        return { kind: "list" as const, lines: lines.map((l) => l.replace(/^[-•*]\s+/, "")) };
      const heading = lines.length === 1 && lines[0]!.length <= 80 && !/[.!?;:،؟]$/.test(lines[0]!);
      return { kind: heading ? ("heading" as const) : ("text" as const), lines };
    });
}

/**
 * A text to start from, in the languages guests are written to: what most hosts write, in
 * plain words. It is theirs to change, and says nothing about the law of any country.
 */
export const STARTER_RULES: Readonly<Record<string, string>> = {
  en: `Your stay

{{guest.first_name}} {{guest.last_name}} has booked {{property.name}} from {{booking.arrival}} to {{booking.departure}} ({{booking.nights}} nights) for {{booking.guests}} guests.

Arriving and leaving

- The place is ready from {{property.check_in_time}}.
- Please leave by {{property.check_out_time}} on your last day.

Who stays

- Only the guests of this booking stay overnight. Tell us before you bring anyone else.
- An adult is with children at all times.

Living here

- No parties or events.
- Please keep noise down between 22:00 and 8:00: people live next door.
- No smoking indoors.
- Pets only if we have agreed on it.

Taking care of the place

- Tell us right away if something breaks or does not work, so that we can fix it.
- You pay for damage that you or the people with you cause, beyond normal wear.
- Lock the doors and windows when you go out.`,
  fr: `Votre séjour

{{guest.first_name}} {{guest.last_name}} a réservé {{property.name}} du {{booking.arrival}} au {{booking.departure}} ({{booking.nights}} nuits) pour {{booking.guests}} personnes.

Arrivée et départ

- Le logement est prêt à partir de {{property.check_in_time}}.
- Merci de le quitter avant {{property.check_out_time}} le dernier jour.

Qui séjourne

- Seules les personnes de cette réservation dorment sur place. Prévenez-nous avant de venir avec quelqu’un d’autre.
- Un adulte reste avec les enfants à tout moment.

Vivre ici

- Pas de fête ni d’événement.
- Merci d’éviter le bruit entre 22 h et 8 h : des gens habitent à côté.
- On ne fume pas à l’intérieur.
- Animaux seulement si nous l’avons convenu.

Prendre soin du logement

- Dites-nous tout de suite si quelque chose casse ou ne marche pas, pour que nous le réparions.
- Vous payez les dégâts causés par vous ou par les personnes qui vous accompagnent, au-delà de l’usure normale.
- Fermez portes et fenêtres quand vous sortez.`,
  es: `Su estancia

{{guest.first_name}} {{guest.last_name}} ha reservado {{property.name}} del {{booking.arrival}} al {{booking.departure}} ({{booking.nights}} noches) para {{booking.guests}} personas.

Llegada y salida

- El alojamiento está listo a partir de las {{property.check_in_time}}.
- Por favor, déjelo antes de las {{property.check_out_time}} el último día.

Quién se aloja

- Solo duermen aquí las personas de esta reserva. Avísenos antes de venir con alguien más.
- Los niños están siempre con un adulto.

Vivir aquí

- Sin fiestas ni eventos.
- Por favor, evite el ruido entre las 22:00 y las 8:00: al lado viven vecinos.
- No se fuma dentro.
- Mascotas, solo si lo hemos acordado.

Cuidar del alojamiento

- Díganos enseguida si algo se rompe o no funciona, para que podamos arreglarlo.
- Usted paga los daños que causen usted o sus acompañantes, más allá del uso normal.
- Cierre las puertas y las ventanas al salir.`,
  pt: `A sua estadia

{{guest.first_name}} {{guest.last_name}} reservou {{property.name}} de {{booking.arrival}} a {{booking.departure}} ({{booking.nights}} noites) para {{booking.guests}} pessoas.

Chegada e partida

- O alojamento está pronto a partir das {{property.check_in_time}}.
- Por favor, saia até às {{property.check_out_time}} no último dia.

Quem fica

- Só dormem aqui as pessoas desta reserva. Avise-nos antes de trazer mais alguém.
- As crianças estão sempre com um adulto.

Viver aqui

- Sem festas nem eventos.
- Por favor, evite o ruído entre as 22:00 e as 8:00: há vizinhos ao lado.
- Não se fuma dentro de casa.
- Animais de estimação só se o tivermos combinado.

Cuidar do alojamento

- Diga-nos logo se algo se partir ou não funcionar, para o podermos arranjar.
- Paga os danos causados por si ou por quem o acompanha, para além do uso normal.
- Feche as portas e as janelas quando sair.`,
  ar: `إقامتك

حجز {{guest.first_name}} {{guest.last_name}} {{property.name}} من {{booking.arrival}} إلى {{booking.departure}} (عدد الليالي: {{booking.nights}}، عدد الضيوف: {{booking.guests}}).

الوصول والمغادرة

- يكون المكان جاهزًا ابتداءً من الساعة {{property.check_in_time}}.
- نرجو المغادرة قبل الساعة {{property.check_out_time}} في اليوم الأخير.

من يقيم هنا

- لا يبيت في المكان إلا ضيوف هذا الحجز. أخبرنا قبل أن تأتي بأي شخص آخر.
- يبقى شخص بالغ مع الأطفال طوال الوقت.

أثناء الإقامة

- الحفلات والمناسبات غير مسموحة.
- نرجو الهدوء بين الساعة 22:00 والساعة 8:00، فهناك جيران يسكنون بجوارك.
- التدخين داخل المكان غير مسموح.
- الحيوانات الأليفة فقط إذا اتفقنا على ذلك.

العناية بالمكان

- أخبرنا فورًا إذا انكسر شيء أو تعطل حتى نصلحه.
- تدفع مقابل الأضرار التي تسببها أنت أو من معك، ما عدا الاستهلاك العادي.
- أغلق الأبواب والنوافذ عند الخروج.`,
};
