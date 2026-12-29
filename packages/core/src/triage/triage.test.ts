import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { detectLanguage, readTime, triage } from "./index.js";

/** [what the guest wrote, language, what they want, mood, urgency] as a host would read it. */
const LETTERS: ReadonlyArray<
  [
    string,
    string | null,
    readonly string[],
    ("pleased" | "neutral" | "upset")?,
    ("now" | "today" | "normal")?,
  ]
> = [
  // the sample portfolio's own conversations
  [
    "The hot water stopped working this morning and we have to leave for the airport tonight. Can someone come and have a look please?",
    "en",
    ["problem:hot_water"],
    "neutral",
    "today",
  ],
  [
    "Merci ! Est-ce possible d’arriver à 13h ? Et y a-t-il un parking près de l’appartement ?",
    "fr",
    ["arrival_time@13:00", "parking"],
    "pleased",
  ],
  [
    "Hi! We are travelling with a baby and a toddler. Do you have a cot and a high chair, and is the garden closed off from the street?",
    "en",
    ["children", "amenities"],
  ],
  ["Qual è la password del Wi-Fi? Non la trovo da nessuna parte.", "it", ["wifi"]],
  [
    "Could we add one more person to our booking? My sister would like to join us for the weekend.",
    "en",
    ["extra_guest"],
  ],
  [
    "Great, how much more would that be? And can we stay one more night?",
    "en",
    ["price", "extra_night"],
    "pleased",
  ],
  ["I need an invoice with my company details, is that possible?", "en", ["invoice"]],
  ["One thing, I think I left my charger next to the bed. Could you check?", "en", ["lost_item"]],
  [
    "Good morning, we are a group of 8 arriving in two cars. Is breakfast included and where can we park?",
    "en",
    ["breakfast", "parking"],
  ],
  [
    "Hi, is the house free for a week in spring for 8 people? Would you do a discount for 7 nights?",
    "en",
    ["availability", "discount"],
  ],
  // English
  ["Hello! Could we check in a bit early?", "en", ["early_checkin"]],
  ["Would an early check-in around 11am be possible?", "en", ["early_checkin@11:00"]],
  ["Can we do a late check out at 2pm on Sunday?", "en", ["late_checkout@14:00"]],
  ["We will arrive around 18:30.", "en", ["arrival_time@18:30"]],
  ["We will be at the door around 19:15.", "en", ["arrival_time@19:15"]],
  ["Our flight lands at 9:15 pm, see you then!", "en", ["arrival_time@21:15"]],
  ["We are locked out, the code is not working!!", "en", ["problem:locked_out"], "neutral", "now"],
  [
    "There is water everywhere in the bathroom, please help",
    "en",
    ["problem:water"],
    "neutral",
    "now",
  ],
  ["Where can we leave our luggage before check-in?", "en", ["luggage"]],
  // the guide has no answer to this one, so nothing is claimed: it still wants a person
  ["Is the area noisy at night?", "en", []],
  ["How does the washing machine work?", "en", ["amenities"]],
  ["How does the hot water work?", "en", ["heating"]],
  [
    "The apartment is dirty and there is hair in the shower. This is unacceptable, I want a refund.",
    "en",
    ["problem:cleanliness", "refund"],
    "upset",
    "today",
  ],
  ["What time is check out, and where are the bins?", "en", ["hours_out", "departure"]],
  ["Can I cancel my booking?", "en", ["cancel"]],
  ["Can we bring our dog?", "en", ["pets"]],
  // French
  ["Bonjour, peut-on arriver plus tôt, vers 14h ?", "fr", ["early_checkin@14:00"]],
  ["Serait-il possible de partir plus tard dimanche ?", "fr", ["late_checkout"]],
  ["Où se trouve la clé et quel est le code de la porte ?", "fr", ["arrival"]],
  ["Il n'y a plus d'eau chaude depuis ce matin.", "fr", ["problem:hot_water"], "neutral", "today"],
  ["Pouvez-vous m'envoyer une facture au nom de ma société ?", "fr", ["invoice"]],
  ["Est-ce que les chiens sont acceptés ?", "fr", ["pets"]],
  ["Le wifi ne fonctionne pas.", "fr", ["problem:internet"], "neutral", "today"],
  ["Peut-on ajouter une nuit supplémentaire ?", "fr", ["extra_night"]],
  // Spanish
  ["Hola, ¿podemos llegar antes, sobre las 12?", "es", ["early_checkin@12:00"]],
  ["¿Hay aparcamiento cerca del apartamento?", "es", ["parking"]],
  ["No hay agua caliente en la ducha", "es", ["problem:hot_water"], "neutral", "today"],
  ["¿Podemos quedarnos una noche más?", "es", ["extra_night"]],
  ["Me olvidé el cargador en la habitación, ¿lo pueden buscar?", "es", ["lost_item"]],
  // Portuguese
  ["Olá, seria possível chegar mais cedo no sábado?", "pt", ["early_checkin"]],
  ["Onde podemos estacionar o carro?", "pt", ["parking"]],
  ["O código não funciona e estamos à porta", "pt", ["problem:locked_out"], "neutral", "now"],
  ["O pequeno-almoço está incluído?", "pt", ["breakfast"]],
  // Italian
  ["Buongiorno, è possibile fare il check-in anticipato?", "it", ["early_checkin"]],
  ["Possiamo lasciare i bagagli dopo il check-out?", "it", ["luggage"]],
  [
    "Il riscaldamento non funziona e fa molto freddo",
    "it",
    ["problem:heating"],
    "neutral",
    "today",
  ],
  // German
  ["Guten Tag, können wir früher einchecken, etwa um 13 Uhr?", "de", ["early_checkin@13:00"]],
  ["Gibt es einen Parkplatz in der Nähe der Wohnung?", "de", ["parking"]],
  [
    "Die Heizung funktioniert nicht, es ist sehr kalt hier.",
    "de",
    ["problem:heating"],
    "neutral",
    "today",
  ],
  ["Könnten wir eine Nacht länger bleiben?", "de", ["extra_night"]],
  ["Wir brauchen eine Rechnung mit unseren Firmendaten.", "de", ["invoice"]],
  // Dutch
  ["Hallo, kunnen we iets eerder inchecken?", "nl", ["early_checkin"]],
  ["Waar kunnen we de auto parkeren?", "nl", ["parking"]],
  ["Er is geen warm water.", "nl", ["problem:hot_water"], "neutral", "today"],
  // Arabic
  ["مرحبا، هل يمكن الوصول مبكرا يوم السبت؟", "ar", ["early_checkin"]],
  ["ما هي كلمة المرور للواي فاي؟", "ar", ["wifi"]],
  ["لا يوجد ماء ساخن في الحمام", "ar", ["problem:hot_water"], "neutral", "today"],
  ["هل يوجد موقف للسيارة قريب من الشقة؟", "ar", ["parking"]],
  // the way in, however it is asked, also beside the hour of the arrival
  [
    "Hallo! Wir landen erst um 22:15 Uhr. Wie kommen wir so spät noch in die Wohnung?",
    "de",
    ["arrival_time@22:15", "arrival"],
  ],
  ["We land at 23:40, how do we get into the flat?", "en", ["arrival_time@23:40", "arrival"]],
  ["Will someone be there to meet us?", "en", ["arrival"]],
  ["Can you send me the Wi-Fi password and the door code?", "en", ["wifi", "arrival"]],
  ["What is the code for the Wi-Fi?", "en", ["wifi"]],
  ["Quel est le code du wifi ?", "fr", ["wifi"]],
  ["Bonsoir, comment entrons-nous dans l’appartement ?", "fr", ["arrival"]],
  ["Est-ce que quelqu’un sera sur place pour nous accueillir ?", "fr", ["arrival"]],
  [
    "Hola, llegamos a las 23:30, ¿cómo entramos en el apartamento?",
    "es",
    ["arrival_time@23:30", "arrival"],
  ],
  ["Olá, como entramos no apartamento?", "pt", ["arrival"]],
  ["Ci sarà qualcuno ad accoglierci?", "it", ["arrival"]],
  ["Hoe komen we binnen als we laat zijn?", "nl", ["arrival"]],
  ["مرحبا، كيف ندخل إلى الشقة؟", "ar", ["arrival"]],
  // the hour of the arrival is asked: the answer is the hour, not the code of the door
  ["What time is check-in?", "en", ["hours_in"]],
  ["When can we get into the flat?", "en", ["hours_in"]],
  ["What are the check-in and check-out times?", "en", ["hours_in", "hours_out"]],
  ["What time is check-in and how do we get in?", "en", ["hours_in", "arrival"]],
  ["À partir de quelle heure peut-on arriver ?", "fr", ["hours_in"]],
  ["Quels sont les horaires d’arrivée et de départ ?", "fr", ["hours_in", "hours_out"]],
  ["¿A partir de qué hora podemos entrar?", "es", ["hours_in"]],
  ["A que horas é o check-in?", "pt", ["hours_in"]],
  ["Da che ora possiamo entrare?", "it", ["hours_in"]],
  ["Um wie viel Uhr können wir einchecken?", "de", ["hours_in"]],
  ["Hoe laat kunnen we inchecken?", "nl", ["hours_in"]],
  ["في أي ساعة يمكننا الدخول؟", "ar", ["hours_in"]],
  // how late they may still come is the host's to say
  ["Bis wann können wir einchecken?", "de", ["arrival"]],
  ["¿Hasta qué hora podemos llegar?", "es", []],
  // and the hour of the departure
  ["By what time do we have to be out?", "en", ["hours_out"]],
  ["Jusqu’à quelle heure peut-on rester dimanche ?", "fr", ["hours_out"]],
  ["¿A qué hora tenemos que dejar el apartamento?", "es", ["hours_out"]],
  ["A que horas temos de sair?", "pt", ["hours_out"]],
  ["Entro che ora dobbiamo lasciare l’appartamento?", "it", ["hours_out"]],
  ["Bis wann müssen wir raus sein?", "de", ["hours_out"]],
  ["Hoe laat moeten we uitchecken?", "nl", ["hours_out"]],
  ["ما هو موعد المغادرة؟", "ar", ["hours_out"]],
  // in a guest house it is a room that they leave
  ["By what time do we need to vacate the room?", "en", ["hours_out"]],
  ["À quelle heure faut-il libérer la chambre demain ?", "fr", ["hours_out"]],
  ["¿Hasta qué hora hay que dejar la habitación?", "es", ["hours_out"]],
  ["Até que horas devemos deixar o quarto?", "pt", ["hours_out"]],
  ["A che ora dobbiamo liberare la camera?", "it", ["hours_out"]],
  ["Bis wann müssen wir morgen aus dem Zimmer sein?", "de", ["hours_out"]],
  ["Hoe laat moeten we de kamer verlaten?", "nl", ["hours_out"]],
  ["في أي ساعة يجب تسليم الغرفة؟", "ar", ["hours_out"]],
  // and what is in it is another matter
  ["Um wie viel Uhr wird das Zimmer gereinigt?", "de", []],
  // somebody else's hour
  ["What time does the cleaner come?", "en", ["service"]],
  // where it is
  ["What is the address?", "en", ["address"]],
  ["Où se trouve l’appartement ?", "fr", ["address"]],
  ["¿Cuál es la dirección exacta?", "es", ["address"]],
  ["Onde fica o apartamento?", "pt", ["address"]],
  ["Qual è l’indirizzo?", "it", ["address"]],
  ["Wie lautet die Adresse?", "de", ["address"]],
  ["Wat is het adres?", "nl", ["address"]],
  ["ما هو العنوان وكيف نحصل على المفاتيح؟", "ar", ["address", "arrival"]],
  ["What is your email address?", "en", []],
  ["Where is the house key?", "en", ["arrival"]],
  ["Please send the invoice to our address in Porto", "en", ["invoice"]],
  // an access code that opens a network
  ["What is the access code for the Wi-Fi?", "en", ["wifi"]],
  ["What are the codes for the door and the Wi-Fi?", "en", ["wifi", "arrival"]],
  ["ما هو رمز الدخول للواي فاي؟", "ar", ["wifi"]],
  // Arabic writes "the", "and" and "for" onto the word, and a hamza on many
  ["كيف يعمل الإنترنت؟", "ar", ["wifi"]],
  ["أريد إلغاء الحجز", "ar", ["cancel"]],
  ["هل يمكن إضافة ليلة إضافية؟", "ar", ["extra_night"]],
  ["هناك فئران في المطبخ", "ar", ["problem:pests"], "neutral", "today"],
  // Polish, read by its one common question
  ["Dzień dobry, czy domek jest przyjazny dla psów?", "pl", ["pets"]],
];

const shape = (t: ReturnType<typeof triage>): string[] =>
  t.asks.map((a) => `${a.kind}${a.problem ? `:${a.problem}` : ""}${a.time ? `@${a.time}` : ""}`);

describe("what a guest wants, read without a model (spec 09 §9.2a)", () => {
  it.each(LETTERS)("%s", (text, language, asks, mood, urgency) => {
    const t = triage([text]);
    expect({ language: t.language, asks: shape(t) }).toEqual({ language, asks });
    if (mood) expect(t.mood).toBe(mood);
    expect(t.urgency).toBe(urgency ?? "normal");
    expect(t.answerNeeded).toBe(true);
  });

  it.each([
    "Grazie mille! Tutto perfetto.",
    "Thank you!",
    "Thanks so much, see you tomorrow!",
    "Ok perfect 👍",
    "👍",
    "Merci beaucoup, bonne journée !",
    "Perfecto, muchas gracias.",
    "Muito obrigada, até amanhã!",
    "Vielen Dank, bis morgen!",
    "Super, bedankt!",
    "شكرا جزيلا",
    "Dziękuję!",
    "Hello, we have arrived, the loft is lovely!",
    "We left the keys in the box. Thank you, we had a wonderful stay!",
    "Great, thanks a lot for the info!",
  ])("needs no answer: %s", (text) => {
    expect(triage([text]).answerNeeded).toBe(false);
  });

  it.each([
    "Ok, we will take the bus then",
    "Thanks! One more thing: the balcony light",
    "I am at the building",
    "Thanks, but the oven is broken",
    "???",
    "Dziękuję! Zastanowię się i wrócę do Pana.",
    "The place is dirty",
    "Your place is a scam",
  ])("is never waved through when it says more than thanks: %s", (text) => {
    expect(triage([text]).answerNeeded).toBe(true);
  });

  it("reads the faces, too: an angry one says more than the words beside it", () => {
    const mood = (s: string) => triage([s]).mood;
    expect(["What is the wifi password? 😡", "Danke 😡", "👎"].map(mood)).toEqual(
      Array(3).fill("upset"),
    );
    // sorry to leave, or sorry about something: nobody can tell, so it is not called pleased
    expect(mood("Thank you for everything 😢")).toBe("neutral");
    expect(mood("Thank you for everything 😊")).toBe("pleased");
  });

  it("reads a burst of messages as one", () => {
    const t = triage(["Hi", "is there parking nearby?", "thanks!"]);
    expect(shape(t)).toEqual(["parking"]);
    expect(t.answerNeeded).toBe(true);
    expect(shape(triage(["Early check-in please", "we could be there at 13:00"]))).toEqual([
      "early_checkin@13:00",
    ]);
  });

  it("somebody has to look at a photo, whatever was written with it", () => {
    for (const words of [[], [""], ["Thank you!"], ["Is there parking?"]]) {
      expect(triage(words, { files: true })).toMatchObject({ files: true, answerNeeded: true });
      expect(triage(words).files).toBe(false);
    }
    expect(triage([""]).answerNeeded).toBe(false);
  });

  it("tells the hour of a plane or a train from the hour at the door", () => {
    for (const s of [
      "Our flight lands at 21:15",
      "Notre train arrive à 18h05",
      "Nuestro vuelo aterriza a las 22:10",
      "O nosso voo chega às 20:40",
      "Il nostro volo atterra alle 19:25",
      "Unser Flug landet um 17:50 Uhr",
      "Onze vlucht landt om 16:35",
      "رحلتنا تهبط الساعة 20:15",
    ])
      expect(triage([s]).asks[0], s).toMatchObject({ kind: "arrival_time", landing: true });
    expect(triage(["We will be there around 18:30"]).asks[0]).not.toHaveProperty("landing");
    const [both] = triage(["We land at 21:15.", "We should be there around 22:30."]).asks;
    expect(both).toMatchObject({ time: "22:30", quote: "We should be there around 22:30." });
    expect(both).not.toHaveProperty("landing");
    // the other way round, the plane takes nothing back
    const [door] = triage(["We should be there around 22:30.", "We land at 21:15."]).asks;
    expect(door).toMatchObject({ time: "22:30" });
    expect(door).not.toHaveProperty("landing");
    const [early] = triage(["Early check-in please, we land at 9:15", "we arrive at 11:00"]).asks;
    expect(early).toMatchObject({ kind: "early_checkin", time: "11:00" });
  });

  it("puts what cannot wait first and keeps the guest's own sentence", () => {
    const t = triage([
      "Where can I park? Also we need an invoice. The door code does not work, we are outside!",
    ]);
    expect(t.asks[0]).toMatchObject({
      kind: "problem",
      problem: "locked_out",
      quote: "The door code does not work, we are outside!",
    });
    expect(t.urgency).toBe("now");
    // the rest keeps the guest's order, except what may end the stay
    expect(t.asks.map((a) => a.kind)).toEqual(["problem", "parking", "invoice"]);
    expect(
      triage(["Is there wifi? Can we check in at 12:00? If not we want to cancel."]).asks.map(
        (a) => a.kind,
      ),
    ).toEqual(["cancel", "wifi", "arrival_time"]);
  });

  it("never throws, never invents a time, and always wants an answer to a question", () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 80, unit: "grapheme" }), { maxLength: 4 }),
        (xs) => {
          const t = triage(xs);
          for (const a of t.asks) {
            expect(a.quote.length).toBeLessThanOrEqual(200);
            if (a.time) expect(a.time).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
          }
          if (xs.some((x) => x.includes("?"))) expect(t.answerNeeded).toBe(true);
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("a time of day, as guests write it", () => {
  it.each([
    ["à 13h", "13:00"],
    ["vers 13h30", "13:30"],
    ["at 1pm", "13:00"],
    ["at 1 p.m.", "13:00"],
    ["12 am", "00:00"],
    ["12 pm", "12:00"],
    ["around 9:15 pm", "21:15"],
    ["um 14 Uhr", "14:00"],
    ["alle 15", "15:00"],
    ["a las 11", "11:00"],
    ["at 2", "14:00"],
    ["at noon", "12:00"],
    ["الساعة ١٣", "13:00"],
    ["at 25:00", null],
    ["for 8 people", null],
    ["at 2 nights", null],
    ["on 12/05", null],
    ["room 101", null],
    ["at 100 euros", null],
  ])("%s", (text, time) => {
    expect(readTime(text)).toBe(time);
  });
});

describe("the language a guest writes in", () => {
  it.each([
    ["Bonjour, à quelle heure pouvons-nous arriver ? Notre vol atterrit à 11h.", "fr"],
    ["We left the keys in the box.", "en"],
    ["Wo können wir parken?", "de"],
    ["Merci !", "fr"],
    ["Grazie", "it"],
    // short, and full of words that lost a letter
    ["Il n’y a plus d’eau chaude, pouvez-vous venir ?", "fr"],
    ["J'ai perdu la clé", "fr"],
    ["Non c'è acqua calda", "it"],
    ["It's cold, the heating isn't on", "en"],
    ["No hay agua caliente", "es"],
    ["Não há água quente", "pt"],
    ["Kein warmes Wasser seit heute", "de"],
    ["Er is geen warm water", "nl"],
    ["Obrigado pela ajuda", "pt"],
    ["¿Dónde está la llave?", "es"],
    ["Добрый день, во сколько можно заехать?", "ru"],
    ["Доброго дня, чи є паркінг?", "uk"],
    ["駐車場はありますか？", "ja"],
    ["请问可以提前入住吗？", "zh"],
    ["Hej, kan vi checka in tidigare? Tack!", "sv"],
    ["ok", null],
    ["👍", null],
    ["", null],
  ])("%s", (text, language) => {
    expect(detectLanguage(text)).toBe(language);
  });
});
