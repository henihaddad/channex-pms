import { normaliseQuestion } from "../replies/intents.js";

/**
 * What guests ask for, in the words they use: English, French, Spanish, Portuguese, Italian,
 * German, Dutch and Arabic. Matched against a text as `normaliseQuestion` leaves it, and normalised
 * the same way, so an accent may stand or not; what a hyphen joins is two words ("check in"). `*`
 * ends a word stem or stands for up to four words.
 *
 * A list is wrong sometimes, which is why it only ever sorts and drafts: a person sends.
 */

/** One line per language keeps a list easy to read and to extend. */
const list = (...lines: string[]): readonly string[] =>
  lines.flatMap((l) => l.split("|").map((x) => x.trim())).filter(Boolean);

/** Every way to ask with everything asked for: "what time" with "check in" finds "what time can we check in". */
const asks = (questions: string, things: string): string =>
  questions
    .split("|")
    .flatMap((q) => things.split("|").map((t) => `${q} * ${t}`))
    .join("|");

/** Turns the list into one expression over ` text with spaces around it `. */
function compile(phrases: readonly string[]): RegExp {
  const one = (p: string) =>
    p
      .split(" ")
      .map((w) =>
        w === "*"
          ? "(?:\\S+ ){0,4}?"
          : // the star goes with the other signs
            `${normaliseQuestion(w)}${w.endsWith("*") ? "\\S* " : " "}`,
      )
      .join("");
  return new RegExp(`(?<= )(?:${phrases.map(one).join("|")})`, "u");
}

/**
 * Something is wrong and somebody has to act; the category becomes the issue's. The first match
 * wins, so the narrower one stands first ("no hot water" before "no water").
 */
export type ProblemKind =
  | "locked_out"
  | "power"
  | "water"
  | "hot_water"
  | "heating"
  | "internet"
  | "pests"
  | "cleanliness"
  | "noise"
  | "broken";

export const PROBLEMS: ReadonlyArray<[ProblemKind, RegExp]> = (
  [
    [
      "locked_out",
      list(
        "locked out|can t get in|cannot get in|can not get in|cant get in|unable to get in|code * not work*|code * doesn t work|door * not open*|door * won t open|key * not work*|key * doesn t work|lockbox * not open*",
        "enferme* dehors|code ne marche pas|code ne fonctionne pas|porte ne s ouvre pas|impossible d entrer|n arrivons pas a entrer|n arrive pas a entrer",
        "no podemos entrar|no puedo entrar|codigo no funciona|puerta no abre|puerta no se abre|llave no funciona",
        "nao conseguimos entrar|nao consigo entrar|codigo nao funciona|porta nao abre|chave nao funciona",
        "non riusciamo a entrare|non riesco a entrare|codice non funziona|porta non si apre|chiusi fuori|chiave non funziona",
        "ausgesperrt|kommen nicht rein|komme nicht rein|kommen nicht hinein|code funktioniert nicht|code geht nicht|tur geht nicht auf|schlussel passt nicht",
        "komen er niet in|kom er niet in|kunnen niet binnen|code werkt niet|deur gaat niet open|sleutel werkt niet|buitengesloten",
        "لا نستطيع الدخول|لا استطيع الدخول|الرمز لا يعمل|الباب لا يفتح|المفتاح لا يعمل",
      ),
    ],
    [
      "power",
      list(
        "no power|no electricity|power cut|power is out|power went out|electricity * off|electricity went|lights * not work*|smell* gas|smell of gas",
        "pas d electricite|plus d electricite|panne de courant|coupure de courant|plus de courant|odeur de gaz",
        "no hay luz|sin luz|no hay electricidad|se fue la luz|olor a gas",
        "sem luz|nao ha luz|sem eletricidade|faltou a luz|nao tem luz|cheiro a gas",
        "non c e corrente|senza corrente|manca la corrente|non c e luce|odore di gas",
        "kein strom|stromausfall|strom ist weg|gasgeruch|riecht nach gas",
        "geen stroom|stroomstoring|stroom is uitgevallen|gaslucht|ruikt naar gas",
        "لا توجد كهرباء|لا يوجد كهرباء|انقطعت الكهرباء|انقطاع الكهرباء|رائحه غاز",
      ),
    ],
    [
      "hot_water",
      list(
        "no hot water|hot water * not work*|hot water * stop*|hot water * isn t|hot water is not|hot water doesn t|water is cold|shower is cold|cold shower*|only cold water|boiler * not work*|boiler * error",
        "pas d eau chaude|plus d eau chaude|eau est froide|douche froide|eau chaude ne|chauffe eau * panne|ballon d eau * panne",
        "no hay agua caliente|sin agua caliente|agua caliente no|agua sale fria|agua esta fria|ducha fria",
        "nao ha agua quente|sem agua quente|nao tem agua quente|agua quente nao|agua esta fria|agua fria no",
        "non c e acqua calda|senza acqua calda|manca l acqua calda|acqua calda non|acqua e fredda|doccia fredda",
        "kein warmes wasser|kein warmwasser|kein heisses wasser|nur kaltes wasser|warmwasser * nicht|wasser * nicht warm|wasser ist kalt",
        "geen warm water|alleen koud water|water is koud|warm water * niet",
        "لا يوجد ماء ساخن|لا يوجد ماء حار|الماء بارد|الماء الساخن لا|سخان * لا يعمل",
      ),
    ],
    [
      "water",
      list(
        "leak*|flood*|water everywhere|no water|toilet * block*|toilet * clog*|drain * block*|sink * block*|toilet * not flush*|clogged|water is coming",
        "fuite|inond*|pas d eau|plus d eau|toilettes * bouche*|evier * bouche*|canalisation*",
        "fuga|gotera*|inundad*|no hay agua|sin agua|vater * atascad*|atascad*|atasco",
        "fuga de agua|vazamento|inundad*|nao ha agua|sem agua|entupid*|sanita * nao",
        "perdita d acqua|perde acqua|allagat*|non c e acqua|senza acqua|intasat*|otturat*",
        "wasserschaden|undicht|uberschwemm*|kein wasser|verstopft|leck|tropft",
        "lekkage|lekt|overstrom*|geen water|verstopt",
        "تسريب|تسرب|لا يوجد ماء|لا توجد مياه|مسدود|فيضان",
      ),
    ],
    [
      "heating",
      list(
        "heating * not work*|heating * doesn t|heating * stop*|no heating|heater * not work*|radiator* * not work*|radiator* * cold|it s freezing|it is freezing|very cold in|too cold in|air con* * not work*|ac * not work*|aircon * not work*",
        "chauffage ne|chauffage * panne|pas de chauffage|plus de chauffage|radiateur* ne|tres froid dans|clim* ne|climatisation * panne",
        "calefaccion no|sin calefaccion|no hay calefaccion|hace mucho frio|aire acondicionado no",
        "aquecimento nao|sem aquecimento|muito frio no|muito frio na|ar condicionado nao",
        "riscaldamento non|senza riscaldamento|termosifon* * fredd*|fa molto freddo|aria condizionata non|condizionatore non",
        "heizung * nicht|keine heizung|heizung ist kalt|heizung ist aus|sehr kalt in|klimaanlage * nicht",
        "verwarming * niet|geen verwarming|erg koud in|heel koud in|airco * niet",
        "التدفئه لا تعمل|لا توجد تدفئه|المكيف لا يعمل|التكييف لا يعمل",
      ),
    ],
    [
      "internet",
      list(
        "wifi * not work*|wi fi * not work*|internet * not work*|wifi * doesn t|wi fi * doesn t|internet * doesn t|no wifi|no wi fi|no internet|wifi is down|internet is down|wifi * very slow|internet * very slow|can t connect|cannot connect|password * not work*|password * doesn t work|password is wrong",
        "wifi ne|wi fi ne|internet ne|pas de wifi|pas d internet|plus d internet|plus de wifi|mot de passe ne",
        "wifi no funciona|wi fi no funciona|internet no funciona|no hay wifi|no hay internet|sin internet|contrasena no funciona",
        "wifi nao|wi fi nao|internet nao|sem internet|sem wifi|senha nao funciona|password nao funciona",
        "wifi non|wi fi non|internet non|senza internet|password non funziona",
        "wlan * nicht|wifi * nicht|internet * nicht|kein internet|kein wlan|passwort * nicht",
        "wifi werkt niet|wifi doet het niet|internet werkt niet|geen internet|geen wifi|wachtwoord werkt niet",
        "الانترنت لا يعمل|الواي فاي لا يعمل|لا يوجد انترنت|كلمه المرور لا تعمل",
      ),
    ],
    [
      "pests",
      list(
        "cockroach*|bed bug*|bedbug*|mice|mouse in|rat in|rats|ants|insects in|wasps",
        "cafard*|punaise*|souris dans|rats|fourmis",
        "cucaracha*|chinches|ratones|hormigas",
        "barata*|percevejo*|ratos|formigas",
        "scarafagg*|cimici|topi|formiche",
        "kakerlake*|bettwanze*|mause|ameisen",
        "kakkerlak*|bedwants*|muizen|mieren",
        "صراصير|حشرات|فئران|نمل",
      ),
    ],
    [
      "cleanliness",
      list(
        "dirty|filthy|not clean|isn t clean|wasn t clean|not been cleaned|hasn t been cleaned|hair in the|stain*",
        "sale|sales|pas propre*|pas ete nettoye*|malpropre*|taches",
        "sucio|sucia|sucios|sucias|no esta limpi*|manchas",
        "sujo|suja|sujos|sujas|nao esta limp*|manchas",
        "sporco|sporca|sporchi|sporche|non e pulit*|non pulit*|macchie",
        "schmutzig*|dreckig*|nicht sauber|flecken|nicht gereinigt",
        "vies|vieze|vuil|vuile|niet schoon|vlekken|niet schoongemaakt",
        "متسخ*|وسخ*|غير نظيف*|قذر*",
      ),
    ],
    [
      "noise",
      list(
        "so noisy|very noisy|too noisy|too loud|very loud|loud music|so much noise|too much noise|can t sleep|couldn t sleep|noise from",
        "tres bruyant*|trop bruyant*|trop de bruit|beaucoup de bruit|musique forte|impossible de dormir",
        "mucho ruido|demasiado ruido|muy ruidos*|musica alta|no podemos dormir",
        "muito barulho|demasiado barulho|muito barulhent*|musica alta|nao conseguimos dormir",
        "molto rumor*|troppo rumor*|musica alta|non riusciamo a dormire",
        "sehr laut|zu laut|viel larm|laute musik|konnen nicht schlafen",
        "erg luid|te luid|veel lawaai|harde muziek|kunnen niet slapen",
        "ضجيج|ضوضاء|ازعاج|لا نستطيع النوم",
      ),
    ],
    [
      "broken",
      list(
        "not working|doesn t work|does not work|don t work|isn t working|aren t working|stopped working|broken|broke|out of order|won t turn on|won t start|won t open|won t close",
        "ne fonctionne* pas|ne marche* pas|ne fonctionne* plus|ne marche* plus|est casse*|en panne|s est casse*",
        "no funciona*|roto|rota|rotos|averiad*|estropead*|no enciende",
        "nao funciona*|avariad*|quebrad*|estragad*|nao liga|nao acende",
        "non funziona*|rotto|rotta|guasto|guasta|non si accende",
        "funktioniert nicht|funktionieren nicht|kaputt|defekt|geht nicht an",
        "werkt niet|werken niet|kapot|defect|doet het niet",
        "لا يعمل|لا تعمل|معطل*|مكسور*|تعطل*",
      ),
    ],
  ] as const
).map(([k, l]) => [k, compile(l)]);

/** What a guest wants decided or done, beside the questions the guide answers. */
export type RequestKind =
  | "early_checkin"
  | "late_checkout"
  | "extra_night"
  | "change_dates"
  | "extra_guest"
  | "cancel"
  | "refund"
  | "discount"
  | "price"
  | "availability"
  | "invoice"
  | "luggage"
  | "breakfast"
  | "children"
  | "pets"
  | "lost_item";

export const REQUESTS: ReadonlyArray<[RequestKind, RegExp]> = (
  [
    [
      "early_checkin",
      list(
        "early check in|early checkin|check in early|check in earlier|check in * early|check in * earlier|check in before|checkin early|earlier check in|early arrival|arrive early|arrive earlier|arrive * early|arrive * earlier|arrive before|come early|come earlier|get in earlier|get in early|earlier than * check in|have the keys earlier",
        "arriver plus tot|arriver * plus tot|arrivee anticipee|check in anticipe|check in plus tot|arriver avant|venir plus tot|entrer plus tot|avoir les cles plus tot",
        "llegar antes|llegar mas temprano|llegar mas pronto|entrada anticipada|check in anticipado|entrar antes|check in antes|check in temprano|llegada anticipada",
        "chegar mais cedo|chegar antes|check in antecipado|check in mais cedo|entrar mais cedo|entrada antecipada|chegada antecipada",
        "arrivare prima|arrivare * prima|check in anticipato|check in prima|entrare prima|arrivo anticipato",
        "fruher einchecken|fruher * einchecken|fruher anreisen|fruher ankommen|fruher kommen|fruher * check in|fruhe* check in|fruhe* anreise|vor * uhr einchecken|schon * einchecken",
        "eerder inchecken|vroeger inchecken|vroeg inchecken|eerder aankomen|vroeger aankomen|eerder komen|vroege* check in|eerder * huis",
        "الوصول مبكرا|وصول مبكر|دخول مبكر|الدخول مبكرا|الدخول المبكر|الوصول المبكر|تسجيل * مبكر*|نصل مبكرا|قبل موعد الدخول",
      ),
    ],
    [
      "late_checkout",
      list(
        "late check out|late checkout|check out late|check out later|check out * later|later check out|later checkout|leave later|leave * later|leave late|stay a bit longer|stay a little longer|late departure|check out after|keep the * until",
        "depart tardif|partir plus tard|partir * plus tard|check out tardif|check out plus tard|rester * plus tard|liberer * plus tard|rendre * plus tard|quitter * plus tard",
        "salida tardia|salir mas tarde|check out tardio|check out mas tarde|dejar * mas tarde|irnos mas tarde",
        "saida tardia|sair mais tarde|sair * mais tarde|check out tardio|check out mais tarde|deixar * mais tarde",
        "check out tardivo|check out piu tardi|partire piu tardi|uscire piu tardi|lasciare * piu tardi|partenza posticipata",
        "spater auschecken|spater * auschecken|spater abreisen|spate* check out|spate* abreise|erst * auschecken|langer im * bleiben",
        "later uitchecken|laat uitchecken|later vertrekken|late* check out|later * uitchecken",
        "مغادره متاخره|المغادره المتاخره|الخروج متاخرا|تاخير المغادره|تاخير الخروج|خروج متاخر|المغادره لاحقا",
      ),
    ],
    [
      "extra_night",
      list(
        "one more night|1 more night|extra night*|another night|additional night*|add a night|add one night|two more nights|2 more nights|more nights|stay longer|extend our stay|extend my stay|extend the stay|extend the booking|extend our booking",
        "une nuit de plus|nuit supplementaire|nuits supplementaires|nuit en plus|deux nuits de plus|prolonger|rester plus longtemps|rester une nuit",
        "una noche mas|otra noche|noche extra|noche adicional|dos noches mas|noches adicionales|prolongar|alargar|quedarnos mas|extender",
        "mais uma noite|noite extra|noite adicional|mais duas noites|prolongar|ficar mais tempo|estender",
        "una notte in piu|un altra notte|notte extra|altre due notti|prolungare|restare di piu|fermarci di piu",
        "eine nacht langer|noch eine nacht|zusatzliche nacht|weitere nacht|zwei nachte langer|verlangern|langer bleiben",
        "extra nacht|nog een nacht|een nacht langer|langer blijven|verlengen",
        "ليله اضافيه|ليله اخري|ليالي اضافيه|تمديد|نمدد",
      ),
    ],
    [
      "change_dates",
      list(
        "change the date*|change our date*|change my date*|change dates|different dates|other dates|move our booking|move the booking|move our reservation|modify * booking|modify * reservation|change our booking|change our reservation|change my booking|change my reservation|reschedule|postpone|a day earlier|a day later|one day later|one day earlier",
        "changer les dates|changer * dates|modifier les dates|modifier * reservation|decaler|reporter|un jour plus tot|un jour plus tard|changer notre reservation",
        "cambiar las fechas|cambiar la fecha|cambiar * fechas|modificar la reserva|modificar * reserva|aplazar|posponer|un dia antes|un dia despues",
        "mudar as datas|alterar as datas|alterar a data|alterar a reserva|mudar a reserva|adiar|um dia antes|um dia depois",
        "cambiare le date|cambiare la data|modificare la prenotazione|spostare la prenotazione|spostare le date|un giorno prima|un giorno dopo",
        "datum andern|daten andern|umbuchen|verschieben|buchung andern|reservierung andern|einen tag fruher|einen tag spater",
        "datum wijzigen|data wijzigen|boeking wijzigen|reservering wijzigen|verplaatsen|verzetten|een dag eerder|een dag later",
        "تغيير التاريخ|تغيير التواريخ|تغيير موعد|تعديل الحجز|تاجيل",
      ),
    ],
    [
      "extra_guest",
      list(
        "one more person|1 more person|extra person|additional person|another person|extra guest*|additional guest*|one more guest|add a guest|add a person|bring a friend|another guest|more people",
        "une personne de plus|personne supplementaire|personne en plus|ajouter une personne|un invite de plus|une autre personne",
        "una persona mas|otra persona|persona extra|persona adicional|un huesped mas|anadir una persona",
        "mais uma pessoa|outra pessoa|pessoa extra|pessoa adicional|mais um hospede|adicionar uma pessoa",
        "una persona in piu|un altra persona|persona aggiuntiva|persona extra|un ospite in piu|aggiungere una persona",
        "eine person mehr|weitere person|zusatzliche person|noch eine person|eine weitere person|einen gast mehr",
        "een extra persoon|extra persoon|nog een persoon|extra gast|een persoon meer|persoon toevoegen",
        "شخص اضافي|شخص اخر|ضيف اضافي|شخص زياده|اضافه شخص",
      ),
    ],
    [
      "cancel",
      list(
        "cancel*",
        "annuler|annulation|annule",
        "cancelar|cancelacion|cancelo|anular",
        "cancelar|cancelamento",
        "cancellare|cancellazione|annullare|disdire|disdetta",
        "stornieren|stornierung|absagen",
        "annuleren|annulering",
        "الغاء|الغي|نلغي",
      ),
    ],
    [
      "refund",
      list(
        "refund*|money back|reimburse*|compensation",
        "rembours*|dedommag*|compensation",
        "reembols*|devolucion|devolver * dinero|compensacion",
        "reembols*|devolver o dinheiro|compensacao",
        "rimbors*|risarciment*|compensazione",
        "ruckerstattung|erstatt*|geld zuruck|entschadigung",
        "terugbetal*|geld terug|vergoeding",
        "استرداد|استرجاع|ارجاع المبلغ|تعويض",
      ),
    ],
    [
      "discount",
      list(
        "discount*|better price|best price|cheaper|lower price|special price|special offer|reduced rate|any deal|a deal",
        "reduction|remise|rabais|meilleur prix|moins cher|geste commercial|offre speciale",
        "descuento|rebaja|mejor precio|mas barato|oferta especial",
        "desconto|melhor preco|mais barato|preco especial",
        "sconto|prezzo migliore|miglior prezzo|meno caro|offerta speciale",
        "rabatt|nachlass|gunstiger|besserer preis|besseren preis|sonderpreis",
        "korting|goedkoper|betere prijs|beste prijs|aanbieding",
        "خصم|تخفيض|سعر افضل|ارخص",
      ),
    ],
    [
      "price",
      list(
        "how much|what price|the price|what would it cost|what does it cost|total cost|what is the cost",
        "combien|quel prix|quel est le prix|quel tarif|le tarif|cout total|coute",
        "cuanto cuesta|cuanto seria|cuanto es|cuanto costaria|que precio|el precio",
        "quanto custa|quanto seria|quanto fica|qual o preco|qual e o preco|o preco",
        "quanto costa|quanto costerebbe|quanto viene|che prezzo|il prezzo",
        "wie viel|wieviel|was kostet|was wurde * kosten|der preis|den preis|welcher preis",
        "hoeveel|wat kost|wat zou * kosten|de prijs|welke prijs",
        "كم السعر|كم سعر|كم يكلف|كم تكلفه|ما السعر|السعر",
      ),
    ],
    [
      "availability",
      list(
        "available|availability|is it free|house free|flat free|apartment free|place free|room free|still free|free for|free from|free on|any vacancies|vacancy",
        "disponible*|disponibilite*|est libre|encore libre|libre du|libre pour",
        "disponible*|disponibilidad|esta libre|queda libre|libre del|libre para",
        "disponivel|disponiveis|disponibilidade|esta livre|livre de|livre para",
        "disponibil*|e libero|e libera|ancora liber*|libero dal|libera dal",
        "verfugbar*|noch frei|ist frei|frei vom|frei fur",
        "beschikbaar*|nog vrij|is vrij|vrij van|vrij voor",
        "متاح*|متوفر*|شاغر*|متاحه",
      ),
    ],
    [
      "invoice",
      list(
        "invoice*|receipt|company details|vat number|tax number|proof of payment",
        "facture*|recu|justificatif|numero de tva|coordonnees de l entreprise",
        "factura*|recibo|datos fiscales|datos de la empresa|justificante",
        "fatura*|factura*|recibo|dados da empresa|dados fiscais|comprovativo",
        "fattura*|ricevuta|partita iva|dati aziendali|dati dell azienda",
        "rechnung*|quittung|beleg|firmendaten|umsatzsteuer*",
        "factuur*|bonnetje|kwitantie|btw nummer|bedrijfsgegevens",
        "فاتوره|ايصال|بيانات الشركه|الرقم الضريبي",
      ),
    ],
    [
      "luggage",
      list(
        "luggage|our bags|the bags|my bags|leave bags|drop bags|suitcase*|baggage|store our|bag drop",
        "bagage*|valise*|consigne|poser nos affaires|laisser nos affaires",
        "equipaje|maleta*|consigna",
        "bagagem|bagagens|as malas|nossas malas|mala|malas",
        "bagagl*|valigi*|deposito bagagli",
        "gepack|koffer*|taschen abstellen",
        "bagage|koffers|koffer|tassen achterlaten",
        "امتعه|الامتعه|حقائب|الحقائب|شنط",
      ),
    ],
    [
      "breakfast",
      list(
        "breakfast",
        "petit dejeuner|petits dejeuners",
        "desayuno*",
        "pequeno almoco|cafe da manha",
        "colazione",
        "fruhstuck*",
        "ontbijt*",
        "فطور|الفطور|افطار|الافطار",
      ),
    ],
    [
      "children",
      list(
        "cot|crib|high chair|highchair|baby bed|baby cot|travel cot|stair gate|baby gate|baby bath",
        "lit bebe|lit pour bebe|lit parapluie|chaise haute|barriere de securite|berceau",
        "cuna|trona|silla alta|barrera de seguridad",
        "berco|cadeira alta|cadeira de bebe|cadeirinha|cama de bebe",
        "culla|lettino|seggiolone|cancelletto",
        "babybett|kinderbett|reisebett|hochstuhl|treppengitter|gitterbett",
        "babybedje|kinderbedje|campingbedje|kinderstoel|traphekje",
        "سرير اطفال|سرير للاطفال|سرير رضيع|كرسي اطفال|كرسي مرتفع",
      ),
    ],
    [
      "pets",
      list(
        "pet|pets|dog|dogs|puppy|our cat|a cat|cats",
        "chien|chiens|animal|animaux|notre chat|un chat|chats",
        "perro|perros|perrito|mascota*|gato|gatos",
        "cao|caes|cachorro*|animais|animal de estimacao|gato|gatos",
        "cane|cani|cagnolino|animali|animale|gatto|gatti",
        "hund|hunde|hunden|haustier*|katze|katzen",
        "hond|honden|hondje|huisdier*|kat|katten",
        "كلب|كلاب|كلبنا|حيوان*|الحيوانات|قطه|قطط",
        // Polish and Czech guests ask this one more than any other
        "psa|psow|psem|pies|pes|psem",
      ),
    ],
    [
      "lost_item",
      list(
        "left my|left our|left a|left behind|left something|forgot|forgotten|i lost|we lost|lost property|lost and found|think i left|think we left",
        "oublie*|j ai laisse|nous avons laisse|perdu|objet trouve",
        "olvid*|me deje|nos dejamos|he perdido|hemos perdido",
        "esquec*|deixei|deixamos|perdi|perdemos",
        "dimenticat*|ho lasciato|abbiamo lasciato|ho perso|abbiamo perso",
        "vergessen|liegen gelassen|liegengelassen|verloren|liegen lassen",
        "vergeten|laten liggen|achtergelaten|kwijt|verloren",
        "نسيت|نسينا|فقدت|تركت",
      ),
    ],
  ] as const
).map(([k, l]) => [k, compile(l)]);

/**
 * "How do we get into the flat?", "Will somebody meet us?", "Where are the keys?": the way in, which
 * is something else than the hour of the arrival. The code of the Wi-Fi is not meant: a sentence
 * about the network needs one of these words as well.
 */
export const GETTING_IN = compile(
  list(
    "how * get in|how * get into|how * get inside|how * enter|how * let * in|who * let us in|who * let me in|who * meet us|who * meet me|someone * meet|somebody * meet|someone * let us in|somebody * let us in|someone * there|somebody * there|anyone * there|anybody * there|self check in|self checkin|door|doors|entrance|access code*|entry code*|key|keys|lockbox|lock box|key box|keybox|reception",
    "comment * entrer|comment * entrons|comment on entre|comment entre t on|comment * rentrer|comment * accede*|qui * accueill*|quelqu un * accueill*|quelqu un sera|y aura t il quelqu un|arrivee autonome|porte|code d entree|code* d acces|digicode|cle|cles|boite a cles|reception",
    "como * entrar|como * entramos|como entro|como se entra|como * acced*|quien * recib*|alguien * recib*|habra alguien|estara alguien|puerta|portal|codigo de acceso|codigo de entrada|llave|llaves|recepcion",
    "como * entrar|como * entramos|como entro|como se entra|como * aced*|quem * receb*|alguem * receb*|havera alguem|vai estar alguem|estara alguem|porta|codigo de acesso|codigo de entrada|chave|chaves|rececao|recepcao",
    "come * entrare|come * entriamo|come entro|come si entra|come * acced*|chi * accogli*|qualcuno * accogli*|ci sara qualcuno|porta|portone|codice di accesso|codice d accesso|codice d ingresso|chiave|chiavi|reception",
    "wie * rein|wie * hinein|wie * reinkommen|wie * hineinkommen|komm* * in die wohnung|komm* * in die unterkunft|komm* * in das haus|komm* * ins haus|komm* * in das apartment|komm* * ins apartment|komm* * in das studio|komm* * ins studio|wer * empfang*|jemand * empfang*|jemand da|jemand vor ort|tur|hausture|eingang|zugangscode|turcode|schlussel|schlusselubergabe|schlusselbox|schlusselkasten|schlusseltresor|rezeption",
    "hoe * binnen|hoe * in het appartement|hoe * in het huis|hoe * erin|wie * ontvang*|iemand * ontvang*|is er iemand|deur|voordeur|toegangscode|deurcode|sleutel|sleutels|sleutelkastje|sleutelkluis|receptie",
    "كيف ندخل|كيف ادخل|كيف * ندخل|كيف * الدخول|من * يستقبلنا|من سيستقبلنا|احد * يستقبلنا|احد * استقبالنا|احد * لاستقبالنا|الباب|رمز الدخول|المفتاح|المفاتيح|الاستقبال",
  ),
);

/** "The access code of the Wi-Fi" opens no door, whatever the word says elsewhere. */
export const NETWORK_CODE = compile(
  list(
    asks(
      "access code|access codes|entry code|code d acces|codes d acces|code d entree|codigo de acceso|codigo de entrada|codigo de acesso|codice di accesso|codice d accesso|codice d ingresso|zugangscode|toegangscode|رمز الدخول",
      "wifi|wi fi|internet|wlan|network|reseau|رمز الواي فاي|الواي فاي|للواي فاي|واي فاي|وايفاي|الانترنت|للانترنت|الشبكه|للشبكه",
    ),
  ),
);

/**
 * "What time is check-in?": the hour is asked, and the hour is the answer, not the code of the door.
 * Verbs that others do as well ("come", "arrive") count for the guests themselves only: "what time
 * does the cleaner come?" is about somebody else.
 */
export const HOURS_IN = compile(
  list(
    asks(
      "what time|which time|from when|when can|when could|when may|when should|when is|when does|when do",
      "check in|checkin|the arrival|we arrive|i arrive|we get in|i get in|we get into|i get into|we enter|i enter|we come|i come|we move in|can arrive|can enter|get the keys|get the key|pick up the keys|pick up the key|collect the keys",
    ),
    "check in time*|checkin time*|check in hour*|the arrival time|check in and check out|check in and out|checkin and checkout",
    asks(
      "a quelle heure|quelle heure|a partir de quand|des quand|quand peut on|quand pouvons nous|quand pourrons nous|quand puis je|quand est",
      "check in|checkin|l arrivee|on arriver|nous arriver|je arriver|peut arriver|peux arriver|pouvons arriver|possible d arriver|on entrer|nous entrer|je entrer|peut entrer|pouvons entrer|possible d entrer|on venir|nous venir|je venir|avoir les cles|recuperer les cles|prendre les cles",
    ),
    asks(
      "quand peut on|quand pouvons nous|quand pourrons nous|quand puis je",
      "arriver|entrer|venir",
    ),
    "l heure d arrivee|heures d arrivee|horaire* d arrivee|heure du check in|heure de check in|horaire* du check in|horaire* de check in|check in et check out|check in et du check out|d arrivee et de depart",
    asks(
      "a que hora|que hora|desde que hora",
      "check in|checkin|la entrada|la llegada|podemos entrar|puedo entrar|podriamos entrar|se puede entrar|podemos llegar|puedo llegar|podriamos llegar|se puede llegar",
    ),
    asks(
      "cuando podemos|cuando puedo|cuando podriamos|cuando se puede|cuando es",
      "check in|checkin|entrar|llegar|la entrada|la llegada",
    ),
    "hora de check in|hora del check in|horario* de check in|horario* del check in|hora de entrada|la hora de llegada|horario* de entrada|horario* de llegada|check in y check out|check in y el check out|entrada y salida|entrada y de salida",
    asks(
      "a que horas|a que hora|que horas|desde que horas|partir de que horas|partir de que hora",
      "check in|checkin|a entrada|a chegada|podemos entrar|posso entrar|poderiamos entrar|se pode entrar|podemos chegar|posso chegar|poderiamos chegar|se pode chegar",
    ),
    asks(
      "quando podemos|quando posso|quando poderiamos|quando se pode|quando e",
      "check in|checkin|entrar|chegar|a entrada|a chegada",
    ),
    "hora do check in|horario* do check in|a hora de chegada|horario* de chegada|check in e check out|check in e o check out|entrada e saida|entrada e de saida",
    asks(
      "a che ora|che ora|da che ora|dalle che ora",
      "check in|checkin|l arrivo|l ingresso|possiamo entrare|posso entrare|potremmo entrare|si puo entrare|possiamo arrivare|posso arrivare|potremmo arrivare|si puo arrivare|possiamo venire|posso venire",
    ),
    asks(
      "quando possiamo|quando posso|quando potremmo|quando si puo|quando e",
      "check in|checkin|entrare|arrivare|l arrivo|l ingresso",
    ),
    "orari* del check in|orari* di check in|orari* check in|l orario di arrivo|l orario d arrivo|orari* di ingresso|check in e il check out|check in e del check out|arrivo e di partenza",
    asks(
      "wie viel uhr|wieviel uhr|ab wann|welcher uhrzeit|welche uhrzeit|wann konnen|wann kann|wann konnten|wann durfen|wann ist",
      "einchecken|check in|checkin|anreisen|die anreise|wir ankommen|ich ankommen|wir kommen|ich kommen|wir rein|ich rein|man rein|in die wohnung|in das haus|ins haus|in die unterkunft|in das apartment|ins apartment",
    ),
    "check in zeit*|checkin zeit*|check in uhrzeit*|anreisezeit*|check in und check out|check in und out|an und abreisezeit*",
    asks(
      "hoe laat|vanaf wanneer|wanneer kunnen|wanneer kan|wanneer mogen|wanneer is",
      "inchecken|check in|checkin|de aankomst|we aankomen|ik aankomen|wij aankomen|we terecht|wij terecht|ik terecht|we binnen|wij binnen|we komen|wij komen",
    ),
    "inchecktijd*|check in tijd*|incheck tijd*|check in en check out|inchecken en uitchecken|in en uitchecken|in en uitchecktijd*",
    "موعد الدخول|وقت الدخول|ساعه الدخول|موعد الوصول|وقت الوصول|موعد تسجيل الدخول|وقت تسجيل الدخول|مواعيد الدخول|اوقات الدخول|مواعيد الوصول",
    asks(
      "متي|اي ساعه|الساعه كم|كم الساعه",
      "الدخول|الوصول|ندخل|ادخل|نصل|اصل|نستلم الشقه|استلام الشقه|نستلم المفتاح|استلام المفتاح",
    ),
  ),
);

/** "By when do we have to leave?" */
export const HOURS_OUT = compile(
  list(
    asks(
      "what time|which time|when do|when should|when must|when is|when does|by when|until when|how late",
      "check out|checkout|the departure|we leave|i leave|we have to leave|we need to leave|we vacate|we be out|to be out|we stay",
    ),
    "check out time*|checkout time*|check out hour*|the departure time|check in and check out|check in and out|checkin and checkout",
    asks(
      "a quelle heure|quelle heure|jusqu a quand|quand doit on|quand devons nous|quand faut il|quand est",
      "check out|checkout|le depart|on partir|nous partir|je partir|il partir|doit partir|devons partir|quitter l appartement|quitter le logement|quitter la maison|quitter les lieux|liberer l appartement|liberer le logement|liberer la maison|liberer les lieux|rendre les cles|on rester|nous rester",
    ),
    asks("quand doit on|quand devons nous|quand faut il", "partir|quitter|liberer"),
    "l heure de depart|l heure du depart|heure de depart|heures de depart|horaire* de depart|horaire* du depart|heure du check out|heure de check out|horaire* du check out|horaire* de check out|check in et check out|check in et du check out|d arrivee et de depart",
    asks(
      "a que hora|que hora|hasta cuando|cuando es",
      "check out|checkout|la salida|tenemos que salir|hay que salir|debemos salir|tengo que salir|tenemos que dejar|hay que dejar|debemos dejar|podemos quedarnos|puedo quedarme|podemos estar",
    ),
    asks("cuando tenemos que|cuando hay que|cuando debemos", "salir|dejar|check out"),
    "hora de check out|hora del check out|horario* de check out|horario* del check out|hora de salida|horario* de salida|check in y check out|check in y el check out|entrada y salida|entrada y de salida",
    asks(
      "a que horas|a que hora|que horas|ate quando|quando e",
      "check out|checkout|a saida|temos de sair|temos que sair|devemos sair|tenho de sair|tenho que sair|temos de deixar|temos que deixar|podemos ficar|posso ficar",
    ),
    asks("quando temos de|quando temos que|quando devemos", "sair|deixar|check out"),
    "hora do check out|horario* do check out|hora de saida|horario* de saida|check in e check out|check in e o check out|entrada e saida|entrada e de saida",
    asks(
      "a che ora|che ora|fino a quando|quando e",
      "check out|checkout|la partenza|dobbiamo uscire|dobbiamo partire|dobbiamo lasciare|devo uscire|devo lasciare|bisogna lasciare|possiamo restare|possiamo rimanere|possiamo stare|lasciare l appartamento|lasciare la casa|lasciare l alloggio",
    ),
    asks("quando dobbiamo|quando devo|quando bisogna", "uscire|partire|lasciare|check out"),
    "orari* del check out|orari* di check out|orari* check out|orari* di partenza|orari* di uscita|check in e il check out|check in e del check out|arrivo e di partenza",
    asks(
      "wie viel uhr|wieviel uhr|bis wann|welcher uhrzeit|wann mussen|wann muss|wann sollen|wann ist",
      "auschecken|check out|checkout|abreisen|die abreise|raus|die wohnung verlassen|das haus verlassen|die unterkunft verlassen|das apartment verlassen|wir bleiben|ich bleiben",
    ),
    "check out zeit*|checkout zeit*|check out uhrzeit*|abreisezeit*|check in und check out|check in und out|an und abreisezeit*",
    asks(
      "hoe laat|tot wanneer|wanneer moeten|wanneer moet|wanneer is",
      "uitchecken|check out|checkout|het vertrek|we vertrekken|wij vertrekken|moeten vertrekken|eruit|weg zijn|het huis uit|het appartement uit|we blijven|wij blijven",
    ),
    "uitchecktijd*|check out tijd*|check in en check out|inchecken en uitchecken|in en uitchecken|in en uitchecktijd*",
    "موعد المغادره|وقت المغادره|ساعه المغادره|موعد الخروج|وقت الخروج|موعد تسجيل الخروج|وقت تسجيل الخروج|مواعيد الدخول والخروج|اوقات الدخول والخروج|مواعيد المغادره",
    asks(
      "متي|اي ساعه|الساعه كم|كم الساعه",
      "المغادره|الخروج|نغادر|اغادر|نخرج|نسلم الشقه|تسليم الشقه",
    ),
  ),
);

/** "How late can we still arrive?" asks for the other end of the evening, which only the host knows. */
export const AS_LATE_AS = compile(
  list(
    "until what time|until when|till what time|till when|how late|latest|by what time|by when",
    "jusqu a quelle heure|jusqu a quand|plus tard|avant quelle heure",
    "hasta que hora|hasta cuando|mas tarde|mas tardar|antes de que hora",
    "ate que hora|ate que horas|ate quando|mais tarde|mais tardar",
    "fino a che ora|fino a quando|piu tardi|entro che ora",
    "bis wann|bis wie viel uhr|bis wieviel uhr|bis zu welcher uhrzeit|wie spat|spatestens",
    "tot hoe laat|tot wanneer|uiterlijk",
    "حتي اي ساعه|حتي متي|اخر موعد|اخر وقت|اقصي",
  ),
);

/** "What is the address?", "Where is the flat?" */
export const ADDRESS = compile(
  list(
    "the address|your address|full address|exact address|complete address|what address|which address|address please|exact location|send * location|share * location|what is the location|where is the location|location please|where are you located|where is it located|where is the flat|where is the apartment|where is the house|where is the place|where is the property|where is the studio|where is the villa|where is your place|where is your flat|where is your apartment|where is your house",
    "l adresse|votre adresse|adresse exacte|adresse complete|adresse precise|quelle adresse|adresse svp|adresse s il vous plait|la localisation|ou se trouve l appartement|ou se trouve le logement|ou se trouve la maison|ou se trouve le studio|ou se trouve la villa|ou se situe l appartement|ou se situe le logement|ou se situe la maison|ou est situe l appartement|ou est situe le logement|ou est situee la maison|ou est l appartement|ou est le logement|ou est la maison",
    "la direccion|su direccion|tu direccion|vuestra direccion|direccion exacta|direccion completa|que direccion|direccion por favor|la ubicacion|ubicacion exacta|donde esta el apartamento|donde esta el piso|donde esta la casa|donde esta el alojamiento|donde se encuentra el apartamento|donde se encuentra el piso|donde se encuentra la casa|donde se encuentra el alojamiento|donde queda el apartamento|donde queda la casa",
    "a morada|sua morada|vossa morada|morada exata|morada completa|morada por favor|o endereco|seu endereco|endereco exato|endereco completo|endereco por favor|a localizacao|localizacao exata|onde fica o apartamento|onde fica a casa|onde fica o alojamento|onde e o apartamento|onde e a casa",
    "l indirizzo|vostro indirizzo|suo indirizzo|tuo indirizzo|indirizzo esatto|indirizzo completo|indirizzo preciso|indirizzo per favore|posizione esatta|dove si trova l appartamento|dove si trova la casa|dove si trova l alloggio|dove e l appartamento|dove e la casa",
    "die adresse|der adresse|ihre adresse|eure adresse|deine adresse|genaue adresse|welche adresse|adresse bitte|die anschrift|genaue anschrift|genauer standort|den standort|wo liegt die wohnung|wo ist die wohnung|wo befindet sich die wohnung|wo liegt die unterkunft|wo ist die unterkunft|wo befindet sich die unterkunft|wo liegt das haus|wo ist das haus|wo befindet sich das haus|wo liegt das apartment|wo ist das apartment|wo befindet sich das apartment",
    "het adres|uw adres|jullie adres|je adres|exacte adres|volledige adres|precieze adres|welk adres|adres graag|adres alstublieft|exacte locatie|waar ligt het appartement|waar is het appartement|waar bevindt zich het appartement|waar ligt het huis|waar is het huis|waar bevindt zich het huis",
    "العنوان|عنوان الشقه|عنوان البيت|عنوان المنزل|عنوان السكن|عنوان المكان|عنوانكم|ما هو عنوان|ما عنوان|الموقع بالضبط|موقع الشقه|موقع البيت|موقع المنزل|موقع السكن|اين تقع الشقه|اين يقع البيت|اين يقع المنزل|اين يقع السكن|اين الشقه|اين البيت|اين المنزل|اين السكن|اللوكيشن|لوكيشن",
  ),
);

/** An address that is not the one of the place, and things that only begin like it. */
export const OTHER_ADDRESS = compile(
  list(
    "email address|e mail address|mail address|billing address|house key|house keys|house rules|flat key|flat keys|apartment key|apartment keys",
    "adresse mail|adresse e mail|adresse email|adresse electronique|adresse de facturation",
    "direccion de correo|correo electronico|direccion de email|direccion de facturacion|direccion fiscal",
    "endereco de email|endereco de e mail|endereco eletronico|morada fiscal|morada de faturacao",
    "indirizzo mail|indirizzo email|indirizzo e mail|indirizzo di posta|indirizzo di fatturazione",
    "mail adresse|email adresse|mailadresse|rechnungsadresse",
    "mail adres|email adres|mailadres|factuuradres",
    "عنوان البريد|البريد الالكتروني|عنوان الفاتوره",
  ),
);

/** Something else is asked in the same breath: "…and how do we give the keys back?" */
export const ALSO_ASKS = compile(
  list(
    "how do|how can|how should|how to|where",
    "comment|ou est|ou sont|ou se|ou peut on|ou laisser|ou rendre|ou deposer|ou recuperer",
    "como|donde",
    "onde",
    "come si|come faccio|come facciamo|come posso|come possiamo|dove",
    "wie kommen|wie komme|wie funktioniert|wie geht|wie geben|wie gebe|wo",
    "hoe kunnen|hoe kan|hoe moeten|hoe moet|hoe werkt|waar",
    "كيف|اين",
  ),
);

/** "We will be there at six": a time to keep, not a question. */
export const ARRIVING = compile(
  list(
    "arrive|arriving|arrives|arrival|we ll be there|we will be there|be there around|be there at|be there by|be at the apartment|be at the flat|be at the house|be at the door|be at the property|be at your place|check in at|check in around|checking in at|checking in around|get there|reach|land|lands|landing|touch down|flight|eta",
    "arrive|arriver|arrivons|arriverons|arrivee|serons la|atterrit|atterrir|atterrissons|atterrirons|atterrissage|vol|venir",
    "llegar|llegamos|llegaremos|llegada|estaremos|aterriza|aterrizar|aterrizamos|aterrizaremos|vuelo|entrar",
    "chegar|chegamos|chegaremos|chegada|estaremos|aterra|aterrar|aterramos|aterrissamos|pousamos|voo|entrar",
    "arrivare|arriviamo|arriveremo|arrivo|saremo|atterra|atterrare|atterriamo|atterreremo|volo|entrare",
    "ankommen|ankunft|kommen|anreisen|anreise|landet|landen|lande|flug|einchecken|sind gegen|sind um|sind erst",
    "aankomen|aankomst|komen|arriveren|landt|landen|vlucht|inchecken",
    "نصل|سنصل|الوصول|وصولنا|رحلتنا|تهبط|نهبط|سنهبط|الدخول",
  ),
);

/** "We land at 22:15" names the hour of the plane, not the one at the door. */
export const LANDING = compile(
  list(
    "land|lands|landing|touch down|flight|plane|train",
    "atterrit|atterrir|atterrissons|atterrirons|atterrissage|vol|avion|train",
    "aterriza|aterrizar|aterrizamos|aterrizaremos|vuelo|avion|tren",
    "aterra|aterrar|aterramos|aterrissamos|pousamos|voo|aviao|comboio|trem",
    "atterra|atterrare|atterriamo|atterreremo|volo|aereo|treno",
    "landet|landen|lande|flug|flieger|flugzeug|zug",
    "landt|landen|vlucht|vliegtuig|trein",
    "رحلتنا|تهبط|نهبط|سنهبط|الطائره|طائرتنا|القطار|قطارنا",
  ),
);

/** "Can we leave at two": the other end of the stay. */
export const LEAVING = compile(
  list(
    "leave at|leave around|leave by|leaving at|leaving around|check out at|check out around|checking out at|depart at|stay until|stay till",
    "partir a|partir vers|partons a|quitter * a|check out a|rester jusqu a|depart a",
    "salir a|salimos a|irnos a|check out a|quedarnos hasta|salida a",
    "sair as|saimos as|sair a|check out as|ficar ate|saida as",
    "partire alle|uscire alle|partiamo alle|check out alle|restare fino|rimanere fino",
    "um * auschecken|abreisen um|auschecken um|bis * bleiben|abreise um",
    "vertrekken om|uitchecken om|tot * blijven|vertrek om",
    "نغادر الساعه|المغادره الساعه|الخروج الساعه|البقاء حتي",
  ),
);

/** Words that turn a sentence into a question or a request, with or without the mark. */
export const ASKING = compile(
  list(
    "can|could|may|is there|are there|is it|do you|does the|does it|what|where|when|how|which|would|please|need|want|wondering|looking for|let me know|send me|send us|like to|possible|anywhere",
    "est ce|peut on|pouvons nous|puis je|pouvez|pourriez|pourrions|pourrait|comment|quand|quel|quelle|quels|quelles|combien|y a t il|avez vous|serait il|aimerais|aimerions|besoin|svp|s il vous plait|possible|voudrais|voudrions|ou est|ou se|ou peut",
    "puedo|podemos|podria|podriamos|podrias|hay|donde|como|cuando|cual|cuanto|cuanta|tienen|tiene|tienes|necesito|necesitamos|quisiera|quisieramos|me gustaria|nos gustaria|por favor|posible",
    "posso|podemos|poderia|poderiamos|pode|podem|onde|como|quando|qual|quanto|preciso|precisamos|gostaria|gostariamos|por favor|possivel|ha algum|ha alguma|existe",
    "posso|possiamo|potrei|potremmo|potete|puo|c e|ci sono|dove|come|quando|quale|qual|quanto|avete|ho bisogno|abbiamo bisogno|vorrei|vorremmo|per favore|possibile",
    "kann|konnen|konnten|konnte|gibt es|wo|wie|wann|was|welche|welcher|haben sie|hast du|brauche|brauchen|hatte gern|hatten gern|mochte|mochten|bitte|moglich|ware es",
    "kan|kunnen|zouden|zou|is er|zijn er|waar|hoe|wanneer|wat|welke|heeft u|heb je|hebben jullie|nodig|graag|alstublieft|mogelijk",
    "هل|اين|كيف|متي|ما هو|ما هي|كم|ممكن|يمكن|احتاج|نحتاج|اريد|نريد|لو سمحت|من فضلك|ارجو",
  ),
);

/** Nothing but manners: thanks, hello, see you. Removed before counting what is left. */
export const COURTESY = compile(
  list(
    "thank you so much|thank you very much|thank you|thanks a lot|thanks so much|many thanks|thanks|thx|ty|cheers|much appreciated|appreciate it|perfect|great|awesome|amazing|wonderful|lovely|fantastic|brilliant|excellent|super|cool|nice|ok|okay|okey|alright|all right|sounds good|sure|yes|got it|understood|noted|no problem|no worries|you re welcome|see you soon|see you then|see you tomorrow|see you|talk soon|have a nice day|have a great day|have a good day|good night|good evening|good morning|hello|hi|hey|bye|goodbye|kind regards|best regards|regards|best wishes|everything is perfect|everything is great|all good|very kind|for the info|for your help|for the information|for everything|for your message|very much|so much",
    "merci beaucoup|merci bien|merci d avance|merci|parfait|super|genial|tres bien|d accord|entendu|compris|c est note|note|oui|bien recu|a bientot|a demain|a tout a l heure|bonne journee|bonne soiree|bonne nuit|bonjour|bonsoir|salut|cordialement|bien cordialement|tout est parfait|pour votre aide|pour l info|pour votre reponse|avec plaisir|magnifique|excellent",
    "muchas gracias|muchisimas gracias|mil gracias|gracias|perfecto|genial|estupendo|muy bien|vale|de acuerdo|entendido|ok|si|hasta pronto|hasta manana|hasta luego|que tenga un buen dia|buen dia|buenas noches|buenos dias|buenas tardes|hola|saludos|un saludo|todo perfecto|por su ayuda|por la informacion|maravilloso|excelente",
    "muito obrigado|muito obrigada|obrigado|obrigada|obg|perfeito|otimo|optimo|excelente|muito bem|esta bem|combinado|certo|entendido|sim|ate breve|ate amanha|ate logo|ate ja|bom dia|boa tarde|boa noite|ola|cumprimentos|tudo perfeito|tudo bem|pela ajuda|pela informacao|maravilha|maravilhoso",
    "grazie mille|grazie tante|molte grazie|tante grazie|grazie|perfetto|ottimo|benissimo|va bene|d accordo|capito|certo|si|a presto|a domani|buona giornata|buona serata|buona notte|buongiorno|buonasera|salve|ciao|cordiali saluti|saluti|tutto perfetto|tutto bene|tutto ok|per l aiuto|per le informazioni|magnifico|fantastico|gentilissimo|gentilissima",
    "vielen dank|herzlichen dank|danke schon|danke sehr|danke|dankeschon|perfekt|super|toll|prima|wunderbar|alles klar|in ordnung|gut|sehr gut|verstanden|ja|bis bald|bis morgen|bis dann|schonen tag|schonen abend|gute nacht|guten morgen|guten tag|guten abend|hallo|viele grusse|liebe grusse|mit freundlichen grussen|grusse|alles gut|alles bestens|fur die info|fur ihre hilfe",
    "heel erg bedankt|hartelijk dank|dank je wel|dank u wel|dank je|dank u|bedankt|dankjewel|perfect|prima|geweldig|top|goed|heel goed|akkoord|begrepen|ja|tot snel|tot morgen|tot dan|fijne dag|fijne avond|goedenacht|goedemorgen|goedendag|goedenavond|hallo|hoi|dag|met vriendelijke groet|groeten|alles goed|alles prima",
    "شكرا جزيلا|شكرا لك|شكرا لكم|شكرا|الف شكر|ممتاز|رائع|جميل|تمام|حسنا|طيب|نعم|مفهوم|الي اللقاء|اراك قريبا|نراكم|مرحبا|اهلا|السلام عليكم|صباح الخير|مساء الخير|تحياتي|كل شيء ممتاز|بارك الله فيك",
    "dziekuje bardzo|dziekuje|dzieki|super|swietnie|dzien dobry|do zobaczenia|pozdrawiam|dekuji|dekujeme|diky|dobry den|tesekkurler|tesekkur ederim|merhaba|tack sa mycket|tack|hej|tak|mange tak",
  ),
);

/** Sentences that close a conversation without asking for anything. */
export const CLOSING = compile(
  list(
    "we have arrived|we ve arrived|we arrived|we are here|we re in|we are in|we have checked out|we ve checked out|we checked out|we have left|we ve left|left the keys|keys are in|we had a * stay|had a * time|looking forward|can t wait|we will be back|we ll be back|i ll let you know|i will let you know|i ll think about it|get back to you|we loved|the place is|the flat is|the house is|the apartment is",
    "nous sommes arrives|bien arrives|on est arrives|nous sommes partis|laisse les cles|cles sont dans|nous avons passe un|hate de|au plaisir|je vous tiens au courant|je reviens vers vous|je vais reflechir|nous reviendrons",
    "hemos llegado|ya llegamos|ya estamos|ya nos fuimos|dejamos las llaves|las llaves estan|hemos pasado|lo pasamos|con ganas de|te aviso|le aviso|lo pienso|volveremos",
    "ja chegamos|chegamos bem|ja estamos|ja saimos|deixamos as chaves|as chaves estao|adoramos|foi uma estadia|ansiosos por|depois digo|vou pensar|voltaremos",
    "siamo arrivati|siamo arrivate|siamo partiti|lasciato le chiavi|le chiavi sono|abbiamo passato|non vediamo l ora|vi faccio sapere|le faccio sapere|ci penso|torneremo",
    "wir sind da|wir sind angekommen|gut angekommen|wir sind abgereist|schlussel * hinterlegt|schlussel liegt|schlussel liegen|wir hatten einen|wir freuen uns|melde mich|ich uberlege|wir kommen wieder",
    "we zijn er|we zijn aangekomen|goed aangekomen|we zijn vertrokken|sleutels liggen|sleutel ligt|we hebben genoten|we hebben er zin in|kijken ernaar uit|laat het weten|denk erover na|we komen terug",
    "وصلنا|لقد وصلنا|غادرنا|تركنا المفاتيح|المفاتيح في|قضينا|متشوقون|ساخبرك|سافكر|سنعود",
  ),
);

/** The guest is unhappy, whatever they ask for. */
export const UPSET = compile(
  list(
    "disappoint*|terrible|awful|horrible|unacceptable|disgust*|worst|never again|angry|furious|ridiculous|scam|not happy|unhappy|very bad|really bad|complain*|complaint|not as described|bad review|not what we|dirty|filthy|let down",
    "decu*|decevant*|inadmissible|inacceptable|horrible|honteux|scandaleux|arnaque|mecontent*|tres mauvais*|pas du tout satisfait*|reclamation|plainte",
    "decepcion*|horrible|inaceptable|vergonzos*|estafa|enfadad*|pesimo|muy mal|queja|reclamacion|asqueros*",
    "desapont*|desilud*|horrivel|inaceitavel|vergonh*|burla|chatead*|pessim*|muito mau|reclamac*|nojent*",
    "delus*|deludente|orribile|inaccettabile|vergognos*|truffa|arrabbiat*|pessim*|molto male|lament*|reclamo|disgustos*",
    "enttauscht|enttauschend|schrecklich|furchtbar|unverschamt|inakzeptabel|betrug|verargert|sehr schlecht|beschwer*|ekelhaft|frechheit",
    "teleurgesteld|teleurstellend|vreselijk|verschrikkelijk|onacceptabel|oplichting|boos|heel slecht|klacht|walgelijk",
    "محبط*|سيء*|سيئه|غير مقبول|مروع|احتيال|غاضب*|اسوا|شكوي",
  ),
);

/** The guest is pleased. */
export const PLEASED = compile(
  list(
    "love*|lovely|perfect|wonderful|amazing|fantastic|beautiful|great|excellent|gorgeous|delightful|so happy|thank*",
    "parfait*|magnifique*|merveilleu*|superbe*|genial*|ador*|excellent*|merci|ravi*",
    "perfect*|maravillos*|precios*|encant*|genial*|estupend*|excelente*|gracias",
    "perfeit*|maravilh*|lind*|ador*|otim*|excelente*|obrigad*",
    "perfett*|meraviglios*|bellissim*|fantastic*|ottim*|splendid*|grazie|ador*",
    "perfekt*|wunderbar*|wunderschon*|toll*|super|klasse|danke|herrlich*",
    "perfect*|geweldig*|prachtig*|heerlijk*|fantastisch*|bedankt|mooi*",
    "رائع*|ممتاز*|جميل*|شكرا|احببنا|مذهل*",
  ),
);

/** "Right now", in words. */
export const PRESSING = compile(
  list(
    "urgent*|asap|as soon as possible|immediately|right now|emergency|right away|help",
    "urgent*|au plus vite|immediatement|tout de suite|urgence|au secours|des que possible",
    "urgent*|lo antes posible|inmediatamente|ahora mismo|emergencia|ayuda|cuanto antes",
    "urgent*|o mais rapido possivel|imediatamente|agora mesmo|emergencia|ajuda|quanto antes",
    "urgent*|il prima possibile|immediatamente|subito|emergenza|aiuto",
    "dringend*|so schnell wie moglich|sofort|notfall|hilfe|schnellstmoglich",
    "dringend*|zo snel mogelijk|onmiddellijk|meteen|noodgeval|help",
    "عاجل*|باسرع وقت|فورا|الان|طارئ*|مساعده",
  ),
);
