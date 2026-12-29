import { asks, compile, list, type Phrases } from "./notation.js";

/**
 * What guests ask for, in the words they use: English, French, Spanish, Portuguese, Italian,
 * German, Dutch and Arabic, one line per language in this order. How a list is written stands in
 * `notation.ts`.
 *
 * A list is wrong sometimes, which is why it only ever sorts and drafts: a person sends.
 */

/**
 * Something is wrong and somebody has to act; the category becomes the issue's. The first match
 * wins, so the narrower one stands first ("no hot water" before "no water").
 */
export type ProblemKind =
  | "danger"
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

export const PROBLEMS: ReadonlyArray<[ProblemKind, Phrases]> = (
  [
    [
      "danger",
      list(
        "(this|it|there|we) (is|s|have) (an|a)? (medical|real|life threatening)? emergency|(on|there is a|there s a|theres a|caught) fire|full of smoke|smoke (everywhere|coming)|(smoke|fire) alarm (is|keeps|goes|went|rings|ringing|beeping)|gas leak*|leak* gas|smell* * gas|smell of gas|smell* * burning|carbon monoxide|electric shock|(call|called|calling) (the)? (police|fire brigade|ambulance)|ambulance|burglar*|robbed|stolen|(broke|broken) into|(had|been) (in)? (a|an) (bad)? accident|injured|bleeding|unconscious|(need|needs) (a|to see a|to go to) (the)? (doctor|hospital)",
        "(c est|il y a) (une)? (urgence|urgent)|(prend|pris|en) feu|incendie !(sonne)|alarme * (sonne|se declenche)|fuite de gaz|odeur de (gaz|brule)|sent * (gaz|brule)|(pompiers|police|ambulance|samu)|cambriol*|(ete|ont|m a|nous a) vole*|(est|suis|sommes) blesse*|saigne*|(eu|fait) un accident|monoxyde|besoin d (un medecin|une ambulance)",
        "(es|hay|tenemos|tengo) una emergencia|hay fuego|incendio|en llamas|fuga de gas|(olor|huele) a (gas|quemado)|(bomberos|policia|ambulancia)|(han|sido) robad*|un robo|(esta|estoy) herid*|sangrando|(tenido|hubo) un accidente|monoxido|(necesito|necesitamos|necesita) (un|una|ir al) (medico|ambulancia|hospital)",
        "(e|ha|temos|tenho) uma emergencia|ha fogo|incendio|em chamas|fuga de gas|(cheiro|cheira) a (gas|queimado)|(bombeiros|policia|ambulancia)|(fomos|fui) (roubad*|assaltad*)|um roubo|(esta|estou) ferid*|a sangrar|(tive|tivemos|houve) um acidente|monoxido|(preciso|precisamos|precisa) (de um|de uma|de ir ao) (medico|ambulancia|hospital)",
        "(e|c e|abbiamo|ho) un emergenza|(c e|e scoppiato) un incendio|sta bruciando|in fiamme|fuga di gas|(odore|puzza) di (gas|bruciato)|(pompieri|polizia|ambulanza|carabinieri)|(hanno|stato|stati) (rubato|derubat*)|un furto|(e|sono) ferit*|sanguin*|(avuto|fatto) un incidente|monossido|bisogno di (un medico|un ambulanza|andare in ospedale)",
        "(das|es) ist ein notfall|(haben|gibt) (wir|es)? (hier)? einen notfall|es brennt|brennt es|feuer !(loscher)|gasgeruch|gasleck|riecht (nach|es nach|verbrannt) (gas|verbranntem|rauch)?|(feuerwehr|polizei|krankenwagen|notarzt)|eingebrochen|einbruch|gestohlen|verletzt|blutet|einen unfall|kohlenmonoxid|(brauche|brauchen|braucht) (einen|dringend einen) arzt",
        "(het|dit) is een noodgeval|(hebben|is er) een noodgeval|er is brand|staat in brand|gaslucht|gaslek|ruikt naar (gas|brand)|(brandweer|politie|ambulance)|ingebroken|inbraak|gestolen|gewond|bloedt|een ongeluk|koolmonoxide|(heb|hebben|heeft) een (dokter|arts) nodig",
        "حاله (طارئه|طوارئ)|الامر طارئ|حريق|(يوجد|هناك) (نار|دخان)|تسرب الغاز|تسرب غاز|رائحه (الغاز|غاز)|(الشرطه|الاسعاف|المطافئ)|سرقه|سرقوا|جريح|مصاب|ينزف|حادث|(احتاج|نحتاج) (الي)? (طبيب|اسعاف|المستشفي)",
      ),
    ],
    [
      "locked_out",
      list(
        "locked out|can t get in|cannot get in|can not get in|cant get in|unable to get in|code * not work*|code * doesn t work|door * not open*|door * won t open|key * not work*|key * doesn t work|lockbox * not open*|(can t|cannot|can not|cant|couldn t|could not|unable to|not able to) (open|unlock) (the|your|our|this)? (front|main)? (door|doors|lock|gate|lockbox|lock box|key box|box|apartment|flat|house|building)|(can t|cannot|can not|cant|couldn t|could not|unable to) find (the|your|our|any)? (front|main)? (key|keys|lockbox|lock box|key box|entrance|door|building|apartment|flat|house) !(rules|manual|guide|code|codes|number)|(door|key|lock|lockbox|lock box) (is|s|got|seems) (stuck|jammed)|(wrong|incorrect|invalid) code|code * (wrong|incorrect|invalid)|(we are|we re|i am|i m|standing|waiting|stuck) (standing|waiting|stuck)? (outside|in front of) (the)? (door|building|house|flat|apartment)|(standing|waiting|stuck) outside|(nobody|no one|noone) (is)? (here|there|opens|opening)",
        "enferme* dehors|code ne marche pas|code ne fonctionne pas|porte ne s ouvre pas|impossible d entrer|n arrivons pas a entrer|n arrive pas a entrer|(arrivons|arrive|arrivent|parvenons|parviens|pouvons|peux) pas (a)? (ouvrir|deverrouiller)|impossible d ouvrir|(trouvons|trouve) pas (la|les|le|l|votre)? (cle|cles|boite a cles|entree|immeuble|appartement|logement|maison)|pas trouver (la|les|le|l|votre)? (cle|cles|boite a cles|entree|immeuble|appartement|logement|maison)|(cle|porte|serrure) (est)? (coincee|bloquee)|(mauvais|faux) code|code (est)? (faux|incorrect|errone|refuse)|(sommes|suis|attends|attendons) (bloques)? devant (la porte|l immeuble|l appartement|le logement|la maison)|(bloques|bloque|bloquees|coinces) dehors|personne (ne|n) (ouvre|est la)|il n y a personne",
        "no podemos entrar|no puedo entrar|codigo no funciona|puerta no abre|puerta no se abre|llave no funciona|no (podemos|puedo|conseguimos|consigo|logramos|logro|se puede) abrir (la|el)? (puerta|portal|caja|cerradura|cajetin|piso|apartamento)|no (encontramos|encuentro|podemos encontrar|puedo encontrar) (la|las|el|los)? (llave|llaves|caja|entrada|edificio|apartamento|piso|casa|portal)|(llave|puerta) (esta|se ha)? atascad*|codigo (es|esta)? (incorrecto|equivocado|erroneo)|(estamos|estoy) (esperando)? (delante de|en|frente a) (la puerta|el portal)|nadie (abre|nos abre)|no hay nadie",
        "nao conseguimos entrar|nao consigo entrar|codigo nao funciona|porta nao abre|chave nao funciona|nao (conseguimos|consigo|podemos|posso|da para) abrir (a|o)? (porta|portao|cofre|caixa|fechadura)|nao (encontramos|encontro|conseguimos encontrar|consigo encontrar) (a|as|o|os)? (chave|chaves|entrada|predio|apartamento|casa|cofre|caixa)|(chave|porta) (esta)? (presa|encravada)|codigo (esta|e)? (errado|incorreto)|(estamos|estou) (a espera)? (em frente a|na|a) (porta|entrada)|nao (esta|ha) ninguem",
        "non riusciamo a entrare|non riesco a entrare|codice non funziona|porta non si apre|chiusi fuori|chiave non funziona|non (riusciamo|riesco|si riesce) ad aprire (la|il|lo)? (porta|portone|cassetta|serratura)|non (troviamo|trovo|riusciamo a trovare|riesco a trovare) (la|le|il|l)? (chiave|chiavi|cassetta|ingresso|palazzo|appartamento|casa|portone)|chiave (e)? (bloccata|incastrata)|codice (e)? (sbagliato|errato)|(siamo|sono) (fermi)? (davanti|fuori) (alla|dalla) (porta|casa)|non c e nessuno",
        "ausgesperrt|kommen nicht rein|komme nicht rein|kommen nicht hinein|code funktioniert nicht|code geht nicht|tur geht nicht auf|schlussel passt nicht|(konnen|kann|bekommen|bekomme|kriegen|kriege) (die|das|den)? (tur|haustur|schloss|wohnungstur|schlusselbox|schlusselkasten|tor) nicht (auf|offnen|aufschliessen|aufmachen|offen)|(tur|haustur|schloss|schlusselbox) (klemmt|lasst sich nicht|offnet nicht|offnet sich nicht)|(finden|finde) (den|die|das)? (schlussel|schlusselbox|schlusselkasten|eingang|haus|wohnung|gebaude|tur) nicht|(konnen|kann) (den|die|das)? (schlussel|schlusselbox|eingang|wohnung|haus) nicht finden|schlussel (steckt|klemmt)|falscher code|code (ist)? falsch|(stehen|stehe|sind|warten|warte) (hier)? (vor der tur|vor dem haus|vor der wohnung|draussen)|(niemand|keiner) (macht auf|offnet|ist da)",
        "komen er niet in|kom er niet in|kunnen niet binnen|code werkt niet|deur gaat niet open|sleutel werkt niet|buitengesloten|(krijgen|krijg|kunnen|kan) (de|het)? (deur|voordeur|slot|kastje|kluisje|poort) niet (open|openen)|(deur|slot) (klemt|zit vast)|(kunnen|kan) (de|het)? (sleutel|sleutels|ingang|huis|appartement|sleutelkastje|sleutelkluis) niet vinden|(vinden|vind) (de|het)? (sleutel|sleutels|ingang|appartement|huis|sleutelkastje) niet|sleutel zit vast|verkeerde code|code (is)? (onjuist|fout|verkeerd)|(staan|sta) (hier)? (voor de deur|buiten)|niemand (doet open|aanwezig)",
        "لا نستطيع الدخول|لا استطيع الدخول|الرمز لا يعمل|الباب لا يفتح|المفتاح لا يعمل|لا (نستطيع|استطيع|يمكننا|يمكنني|نقدر|اقدر) فتح (الباب|باب|القفل|الصندوق|الشقه)|لا (نجد|اجد) (المفتاح|المفاتيح|الصندوق|المدخل|العماره|المبني|الشقه)|(الرمز|الكود) (خطا|غير صحيح)|(نحن|انا|ننتظر|انتظر) (امام|عند) (الباب|العماره|المبني|البيت|الشقه)|المفتاح (عالق|لا يدور)|لا احد (يفتح|هنا)",
      ),
    ],
    [
      "power",
      list(
        "no power|no electricity|power cut|power is out|power went out|electricity * off|electricity went|lights * not work*|(don t|do not|haven t) (have|got)? (any)? (power|electricity)|without (power|electricity)|(power|electricity) (is|went|keeps) (off|down|tripping|going)",
        "pas d electricite|plus d electricite|panne de courant|coupure de courant|plus de courant|sans (electricite|courant)|disjoncte*",
        "no hay luz|sin luz|no hay electricidad|se fue la luz|se ha ido la luz|sin electricidad|apagon|salta la luz",
        "sem luz|nao ha luz|sem eletricidade|faltou a luz|nao tem luz|sem energia|apagao|disjuntor",
        "non c e corrente|senza corrente|manca la corrente|non c e luce|senza luce|salta la corrente|saltata la corrente",
        "kein strom|stromausfall|strom ist weg|ohne strom|sicherung*",
        "geen stroom|stroomstoring|stroom is uitgevallen|zonder stroom|stoppen * doorgeslagen",
        "لا توجد كهرباء|لا يوجد كهرباء|انقطعت الكهرباء|انقطاع الكهرباء|بدون كهرباء",
      ),
    ],
    [
      "hot_water",
      list(
        "no hot water|hot water * not work*|hot water * stop*|hot water * isn t|hot water is not|hot water doesn t|water is cold|shower is cold|cold shower*|only cold water|boiler * not work*|boiler * error|(don t|do not|haven t) (have|got)? (any)? (hot|warm) water|without hot water|no warm water",
        "pas d eau chaude|plus d eau chaude|eau est froide|douche froide|eau chaude ne|chauffe eau * panne|ballon d eau * panne|n avons pas d eau chaude|sans eau chaude",
        "no hay agua caliente|sin agua caliente|agua caliente no|agua sale fria|agua esta fria|ducha fria|no (tenemos|tengo|sale) agua caliente",
        "nao ha agua quente|sem agua quente|nao tem agua quente|agua quente nao|agua esta fria|agua fria no|nao (temos|tenho|sai) agua quente",
        "non c e acqua calda|senza acqua calda|manca l acqua calda|acqua calda non|acqua e fredda|doccia fredda|non (abbiamo|ho|esce) (l)? acqua calda",
        "kein warmes wasser|kein warmwasser|kein heisses wasser|nur kaltes wasser|warmwasser * nicht|wasser * nicht warm|wasser ist kalt|ohne (warmes wasser|warmwasser)",
        "geen warm water|alleen koud water|water is koud|warm water * niet|zonder warm water",
        "لا يوجد ماء ساخن|لا يوجد ماء حار|الماء بارد|الماء الساخن لا|سخان * لا يعمل|بدون ماء (ساخن|حار)|ليس (لدينا|عندنا) ماء (ساخن|حار)",
      ),
    ],
    [
      "water",
      list(
        "leak*|flood*|water everywhere|water * (from|through) the (ceiling|roof|wall|light)|(pouring|coming|dripping|running) (through|from|out of) the (ceiling|roof|wall)|no water|toilet * block*|toilet * clog*|drain * block*|sink * block*|toilet * not flush*|clogged|water is coming|(don t|do not|haven t) (have|got)? (any)? (running)? water|without water|dripping|drips",
        "fuite|inond*|(eau|goutte) * (du|au|par le) (plafond|toit|mur)|pas d eau|plus d eau|toilettes * bouche*|evier * bouche*|canalisation*|robinet * (goutte|coule)|n avons pas d eau",
        "fuga|gotera*|agua * (del|por el) (techo|tejado)|inundad*|no hay agua|sin agua|vater * atascad*|atascad*|atasco|no (tenemos|tengo|sale) agua|gotea",
        "fuga de agua|vazamento|agua * (do|pelo) teto|inundad*|nao ha agua|sem agua|entupid*|sanita * nao|nao (temos|tenho|sai) agua|pinga",
        "perdita d acqua|acqua * (dal|dal nostro) soffitto|perde acqua|allagat*|non c e acqua|senza acqua|intasat*|otturat*|non (abbiamo|esce) (l)? acqua|gocciola",
        "wasserschaden|wasser * (von|aus|durch) (der|die) decke|undicht|uberschwemm*|kein wasser|verstopft|leck|tropft|ohne wasser|wasser lauft nicht ab",
        "lekkage|lekt|water * (uit|door) het plafond|overstrom*|geen water|verstopt|zonder water|druppelt",
        "تسريب|تسرب|ماء * (من|عبر) السقف|لا يوجد ماء|لا توجد مياه|مسدود|فيضان|بدون ماء|يسرب",
      ),
    ],
    [
      "heating",
      list(
        "heating * not work*|heating * doesn t|heating * stop*|no heating|heater * not work*|radiator* * not work*|radiator* * cold|it s freezing|it is freezing|very cold in|too cold in|air con* * not work*|ac * not work*|aircon * not work*|(don t|do not|haven t) (have|got)? (any)? heating|without heating",
        "chauffage ne|chauffage * panne|pas de chauffage|plus de chauffage|radiateur* ne|tres froid dans|clim* ne|climatisation * panne|n avons pas de chauffage|sans chauffage|on gele",
        "calefaccion no|sin calefaccion|no hay calefaccion|hace mucho frio|aire acondicionado no|no (tenemos|tengo) calefaccion",
        "aquecimento nao|sem aquecimento|muito frio no|muito frio na|ar condicionado nao|nao (temos|tenho) aquecimento",
        "riscaldamento non|senza riscaldamento|termosifon* * fredd*|fa molto freddo|aria condizionata non|condizionatore non|non (abbiamo|ho) (il)? riscaldamento",
        "heizung * nicht|keine heizung|heizung ist kalt|heizung ist aus|sehr kalt in|klimaanlage * nicht|(haben|habe) keine heizung|ohne heizung",
        "verwarming * niet|geen verwarming|erg koud in|heel koud in|airco * niet|zonder verwarming",
        "التدفئه لا تعمل|لا توجد تدفئه|المكيف لا يعمل|التكييف لا يعمل|بدون تدفئه|(الجو|الغرفه|الشقه) بارده",
      ),
    ],
    [
      "internet",
      list(
        "wifi * not work*|wi fi * not work*|internet * not work*|wifi * doesn t|wi fi * doesn t|internet * doesn t|(no|without) (wifi|wi fi|internet) !(password|code|details|name|network|login)|(don t|do not|haven t) (have|got)? (any)? (wifi|wi fi|internet) !(password|code|details|name|network|login)|(wifi|wi fi|internet|connection) (is|went|keeps) (down|off|slow|dropping|out|weak)|wifi * very slow|internet * very slow|(can t|cannot|can not|cant|couldn t|could not|unable to) connect|password * not work*|password * doesn t work|password (is|was)? (wrong|incorrect)",
        "wifi ne|wi fi ne|internet ne|pas de wifi|pas d internet|plus d internet|plus de wifi|sans (wifi|internet)|mot de passe ne|(arrivons|arrive) pas a (nous|me|se)? connecter",
        "wifi no funciona|wi fi no funciona|internet no funciona|no (hay|tenemos|tengo) (wifi|wi fi|internet)|sin (wifi|internet)|contrasena (no funciona|es incorrecta)|no (podemos|puedo) conectar*",
        "wifi nao|wi fi nao|internet nao|sem (internet|wifi)|nao (ha|temos|tenho|tem) (wifi|wi fi|internet)|senha nao funciona|password nao funciona|nao (conseguimos|consigo) (ligar|conectar) * (wifi|internet)",
        "wifi non|wi fi non|internet non|senza (internet|wifi)|non c e (wifi|internet)|password non funziona|non (riusciamo|riesco) a (collegar*|connetter*)",
        "(wlan|wifi|wi fi|internet) * (geht|funktioniert|lauft|tut|verbindet) * nicht|(geht|funktioniert|lauft) * (wlan|wifi|internet) nicht|kein (internet|wlan|wifi) !(passwort|code)|ohne (internet|wlan)|passwort * (geht|funktioniert|stimmt|passt|klappt) nicht|passwort (ist)? falsch|(konnen|kann) (uns|mich)? * nicht (verbinden|einloggen)",
        "wifi werkt niet|wifi doet het niet|internet werkt niet|geen (internet|wifi) !(code|wachtwoord)|zonder (internet|wifi)|wachtwoord (werkt niet|klopt niet)|(kunnen|kan) * niet verbinden",
        "الانترنت لا يعمل|الواي فاي لا يعمل|لا يوجد انترنت|بدون انترنت|كلمه (المرور|السر) (لا تعمل|خطا|غير صحيحه)",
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
        "dirty|filthy|not clean|isn t clean|wasn t clean|not been cleaned|hasn t been cleaned|hair in the|stain*|(smells|smelling) (bad|horrible|awful|terrible|damp|of|like)|stink*|smelly|mould*|mold|moldy",
        "sale|sales|pas propre*|pas ete nettoye*|malpropre*|taches|sent mauvais|pue|mauvaise odeur|moisi*",
        "sucio|sucia|sucios|sucias|no esta limpi*|manchas|huele mal|mal olor|moho",
        "sujo|suja|sujos|sujas|nao esta limp*|manchas|cheira mal|mau cheiro|bolor|mofo",
        "sporco|sporca|sporchi|sporche|non e pulit*|non pulit*|macchie|puzza|cattivo odore|muffa",
        "schmutzig*|dreckig*|nicht sauber|flecken|nicht gereinigt|stinkt|gestank|schimmel*",
        "vies|vieze|vuil|vuile|niet schoon|vlekken|niet schoongemaakt|stinkt|stank|schimmel*",
        "متسخ*|وسخ*|غير نظيف*|قذر*|رائحه (كريهه|سيئه)|عفن",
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
        "not working|doesn t work|does not work|don t work|isn t working|aren t working|stopped working|broken|broke|out of order|won t turn on|won t start|won t open|won t close|(can t|cannot|can not|cant|couldn t|could not|unable to|not able to) (turn on|turn off|switch on|switch off|start|use|open|close|flush|operate)|(fell|came) (off|down)|cracked|smashed|faulty|defect*|malfunction*|(have|having|there is|there s) (a|an|some)? (small|little|big)? (problem|problems|issue|issues|trouble) with (the|our|your)",
        "ne fonctionne* pas|ne marche* pas|ne fonctionne* plus|ne marche* plus|est casse*|en panne|s est casse*|(arrivons|arrive|pouvons|peux) pas (a)? (allumer|eteindre|demarrer|utiliser|fermer)|impossible d (allumer|utiliser|eteindre)|casse*|defectueu*|(avons|ai|y a) un (petit)? (probleme|souci) avec",
        "no funciona*|roto|rota|rotos|averiad*|estropead*|no enciende|no (podemos|puedo|conseguimos|consigo) (encender|apagar|usar|cerrar|poner)|(tenemos|tengo|hay) un (pequeno)? problema con",
        "nao funciona*|avariad*|quebrad*|estragad*|nao liga|nao acende|nao (conseguimos|consigo|podemos|posso) (ligar|desligar|usar|fechar|acender)|(temos|tenho|ha) um (pequeno)? problema com",
        "non funziona*|rotto|rotta|guasto|guasta|non si accende|non (riusciamo|riesco) (a|ad) (accendere|spegnere|usare|chiudere)|(abbiamo|ho|c e) un (piccolo)? problema con",
        "funktioniert nicht|funktionieren nicht|kaputt|defekt|geht nicht an|(konnen|kann|bekommen|bekomme) * nicht (einschalten|anschalten|ausschalten|benutzen|schliessen|anmachen|bedienen)|lasst sich nicht|(haben|habe|gibt) (ein)? (kleines)? problem mit",
        "werkt niet|werken niet|kapot|defect|doet het niet|(kunnen|kan|krijgen|krijg) * niet (aan|uit|dicht|aanzetten|gebruiken|sluiten)|(hebben|heb|is) een (klein)? probleem met",
        "لا يعمل|لا تعمل|معطل*|مكسور*|تعطل*|لا (نستطيع|استطيع|يمكننا|يمكنني) (تشغيل|استخدام|اغلاق)|(لدينا|عندنا|توجد|هناك) مشكله (في|مع)",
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
  | "lost_item"
  /** Something is to be brought, booked or done: more towels, a taxi, a call back. */
  | "service"
  /** "Is our booking confirmed?" */
  | "booking"
  /** "Is there a number for emergencies?": asked ahead, while nothing is wrong. */
  | "emergency_number";

export const REQUESTS: ReadonlyArray<[RequestKind, Phrases]> = (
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
        "one more night|1 more night|extra night*|another night|additional night*|add a night|add one night|two more nights|2 more nights|more nights|stay longer|extend our stay|extend my stay|extend the stay|extend the booking|extend our booking|(like|want|love|hope|wish|able|possible) to (extend|prolong)|extend (until|till|by|for)|(stay|extend|keep it) (until|till) (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(another|one more|1 more|extra|additional) (day|days)|two more days",
        "une nuit de plus|nuit supplementaire|nuits supplementaires|nuit en plus|deux nuits de plus|prolonger|rester plus longtemps|rester une nuit|rester jusqu (a|au) (lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)|(un jour|une journee) (de|en) plus",
        "una noche mas|otra noche|noche extra|noche adicional|dos noches mas|noches adicionales|prolongar|alargar|quedarnos mas|extender|quedarnos hasta el (lunes|martes|miercoles|jueves|viernes|sabado|domingo)|un dia mas|ampliar (la|nuestra)? (estancia|reserva)",
        "mais uma noite|noite extra|noite adicional|mais duas noites|prolongar|ficar mais tempo|estender|ficar ate (segunda|terca|quarta|quinta|sexta|sabado|domingo)|mais um dia|alargar (a|nossa)? (estadia|reserva)",
        "una notte in piu|un altra notte|notte extra|altre due notti|prolungare|restare di piu|fermarci di piu|restare fino a (lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)|un giorno in piu",
        "eine nacht langer|noch eine nacht|zusatzliche nacht|weitere nacht|zwei nachte langer|verlangern|langer bleiben|bis (montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag) bleiben|einen tag langer|noch einen tag",
        "extra nacht|nog een nacht|een nacht langer|langer blijven|verlengen|tot (maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag) blijven|een dag langer|nog een dag",
        "ليله اضافيه|ليله اخري|ليالي اضافيه|تمديد|نمدد|يوم اضافي|البقاء حتي (الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت|الاحد)",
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
        "(now|actually|after all|in the end) * (people|persons|guests|of us)|(people|persons|guests|of us) (now|after all|instead)|one more person|1 more person|extra person|additional person|another person|extra guest*|additional guest*|one more guest|add a guest|add a person|bring a friend|another guest|more people",
        "(serons|sommes) (finalement|au final)|(finalement|au final) * (serons|sommes) * (personnes|a)|une personne de plus|personne supplementaire|personne en plus|ajouter une personne|un invite de plus|une autre personne",
        "una persona mas|otra persona|persona extra|persona adicional|un huesped mas|anadir una persona|(al final|finalmente|ahora) (seremos|somos|vamos a ser)",
        "(afinal|no final|agora) (seremos|somos|vamos ser)|mais uma pessoa|outra pessoa|pessoa extra|pessoa adicional|mais um hospede|adicionar uma pessoa",
        "(alla fine|ora|adesso) (saremo|siamo) (in|un)|una persona in piu|un altra persona|persona aggiuntiva|persona extra|un ospite in piu|aggiungere una persona",
        "(jetzt|nun|jetzt doch|doch) zu (dritt|viert|funft|sechst|siebt)|eine person mehr|weitere person|zusatzliche person|noch eine person|eine weitere person|einen gast mehr",
        "(toch|nu|uiteindelijk) (met)? * personen|een extra persoon|extra persoon|nog een persoon|extra gast|een persoon meer|persoon toevoegen",
        "سنكون * (اشخاص|شخص)|اصبحنا * اشخاص|شخص اضافي|شخص اخر|ضيف اضافي|شخص زياده|اضافه شخص",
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
        "vergeten|laten liggen|achtergelaten|(ben|bent|zijn|is|hebben|heb|raakte|raakten) * kwijt|kwijtgeraakt|kwijt geraakt|verloren",
        "نسيت|نسينا|فقدت|تركت",
      ),
    ],
    [
      "service",
      list(
        "(more|extra|additional|another|fresh|new|clean|spare) (set of)? (bath|beach)? (towel*|sheet*|linen*|pillow*|blanket*|duvet*|bedding|toilet paper|key|keys|bed|beds|mattress)|(change|changing|replace|refill) * (towel*|sheet*|linen*|bedding)|cleaning (service|during|lady)|cleaner|housekeeping|(clean|cleaned|tidy) * (during|while) * stay|(pick|collect) (us|me) up|(airport)? (transfer|transfers|shuttle)|(book|arrange|organise|organize|order|reserve|call) * (taxi|cab|driver|table|tour|chef|massage|babysitter)|meet (you|up)|(call|phone|ring|text) (me|us|you)|(your|a) (phone|telephone|mobile|cell|whatsapp) number|whatsapp|(can|could|would|will) you (please|also|maybe)? (turn|switch|bring|leave|open|close|clean|remove|come|fix|repair|put|prepare|set up|set the|make sure|drop off|pick up|deliver)|(will|can|could|would|is|does) (someone|somebody|anyone|anybody) (come|be)? * (clean|fix|repair|bring|carry|pick us up|help us with)",
        "(serviette*|draps|linge|couverture*|oreiller*) (supplementaire*|propre*|en plus|de plus)|plus de (serviettes|draps|linge|couvertures|oreillers)|(changer|changement|remplacer) * (draps|serviette*|linge)|femme de menage|(service|faire|passer) (de|le) menage|(venir|viendrez|pouvez) (nous|me) chercher|(nous|me) chercher|transfert*|navette*|(reserver|organiser|commander|appeler) * (taxi*|table|chauffeur|massage)|(nous|vous|se) rencontrer|(m|nous|me|vous) (appeler|rappeler)|(appelez|rappelez) (moi|nous)|(votre|un) numero (de telephone)?|whatsapp|lit (supplementaire|d appoint)|(pouvez|pourriez|peux|pourrais) (vous|tu) (svp|aussi|egalement|s il vous plait)? (nous|me)? (allumer|eteindre|mettre|apporter|laisser|ouvrir|fermer|nettoyer|enlever|venir|reparer|preparer|installer|livrer)",
        "(toalla*|sabana*|manta*|almohada*) (extra|limpia*|adicional*|mas)|mas (toalla*|sabana*|manta*|almohada*)|cambi* * (sabana*|toalla*)|(servicio|servicios) de limpieza|limpieza durante|recogernos|recogerme|buscarnos|traslado*|transfer*|(reservar|organizar|pedir|llamar) * (taxi*|mesa|masaje)|conocernos|llamarme|llamarnos|llameme|llamame|(su|tu) (numero|telefono|movil)|whatsapp|cama (extra|supletoria)|(puede|puedes|podria|podrias|pueden|podrian|podeis) (por favor)? (encender|apagar|poner|ponernos|traer|traernos|abrir|abrirnos|cerrar|limpiar|quitar|venir|arreglar|reparar|preparar|subir|bajar|dejarnos|dejarme)",
        "(toalha*|lencois|cobertor*|almofada*) (extra|limp*|adiciona*|a mais)|mais (toalha*|lencois|cobertor*|almofada*)|(trocar|troca) * (lencois|toalha*)|servico de limpeza|limpeza durante|(nos buscar|buscar nos)|transfer*|(reservar|organizar|marcar|pedir|chamar) * (taxi*|mesa|massagem)|(ligar me|ligar nos|me ligue|ligue me|ligue nos)|(seu|vosso) (numero|telefone|telemovel)|whatsapp|cama (extra|adicional)|(pode|podem|poderia|poderiam|podia|podiam) (por favor)? (ligar o|ligar a|desligar|por|colocar|trazer|abrir|fechar|limpar|tirar|vir|arranjar|consertar|reparar|preparar|deixar nos|deixar me)",
        "(asciugamani|lenzuola|coperte|cuscini|coperta|cuscino) (extra|puliti|pulite|in piu|aggiuntiv*)|(piu|altri|altre) (asciugamani|lenzuola|coperte|cuscini)|cambi* * (lenzuola|asciugamani|biancheria)|servizio di pulizia|pulizie durante|(venirci|venirmi) a prendere|transfer|navetta|(prenotar*|organizzar*|chiamar*) * (taxi|tavolo|massaggio)|incontrarci|incontrarvi|vederci|chiamarmi|chiamarci|chiamami|(suo|tuo|vostro) (numero|telefono|cellulare)|whatsapp|letto (extra|aggiuntivo)|(puo|puoi|potete|potrebbe|potreste|potresti) (per favore|per cortesia)? (accendere|spegnere|mettere|metterci|portare|portarci|portarmi|aprire|aprirci|chiudere|pulire|togliere|venire|riparare|sistemare|preparare|prepararci|lasciarci|lasciarmi)",
        "(zusatzlich*|weitere|extra|frische|saubere|neue|mehr) (handtuch*|bettwasche|decke|decken|kissen|bettlaken|toilettenpapier)|(handtucher|bettwasche) (wechseln|tauschen|gewechselt)|reinigungsservice|zwischenreinigung|putzfrau|(uns|mich) * abholen|abgeholt|transfer|shuttle|(reservieren|bestellen|organisieren|buchen) * (taxi|tisch|massage)|(taxi|tisch) * (reservieren|bestellen|organisieren|buchen)|(uns|sie) treffen|(mich|uns) (anrufen|zuruckrufen)|rufen sie (mich|uns)|(ihre|eure|deine) (nummer|telefonnummer|handynummer)|whatsapp|zustellbett|(konnen|konnten|kannst|konntest|konntet|wurden) (sie|du|ihr) * * (anschalten|einschalten|ausschalten|anmachen|ausmachen|anstellen|aufdrehen|bringen|vorbeibringen|offnen|schliessen|putzen|reinigen|entfernen|vorbeikommen|reparieren|vorbereiten|bereitstellen|bereitlegen|hinlegen|aufstellen|liefern)",
        "(extra|schone|meer|nieuwe) (handdoek*|lakens|beddengoed|deken*|kussen*|toiletpapier)|(handdoeken|lakens|beddengoed) (verschonen|wisselen|vervangen)|schoonmaak tijdens|(ons|mij|me) * (ophalen|oppikken)|transfer|shuttle|(reserveren|bestellen|regelen|boeken) * (taxi|tafel|massage)|(taxi|tafel) * (reserveren|bestellen|regelen|boeken)|(elkaar|u|jullie) ontmoeten|(bel|bellen) (mij|me|ons)|(mij|me|ons) bellen|(uw|je|jullie) (nummer|telefoonnummer)|whatsapp|extra bed|(kunt|kan|kun|zou|kunnen|zouden) (u|je|jullie) * * (aanzetten|uitzetten|brengen|openen|sluiten|schoonmaken|weghalen|langskomen|repareren|klaarzetten|klaarleggen|neerleggen|bezorgen)",
        "(مناشف|شراشف|بطانيات|وسائد) (اضافيه|نظيفه|جديده|اخري)|المزيد من (المناشف|الشراشف|البطانيات|الوسائد)|تغيير (الشراشف|المناشف)|خدمه التنظيف|(توصيل|نقل|استقبال*) * المطار|(تحجز|حجز|ترتيب|طلب) * (تاكسي|طاوله|مطعم)|(اتصل|الاتصال|نتصل|تتصل|اتصلوا) (بي|بنا)|رقمكم|رقمك|رقم (الهاتف|هاتف)|واتساب|واتس|سرير اضافي|(يمكنك|يمكنكم|ممكن|تستطيع|تستطيعون) (تشغيل|اطفاء|احضار|فتح|اغلاق|تنظيف|اصلاح|تجهيز|وضع|ترك|توفير)",
      ),
    ],
    [
      "booking",
      list(
        "(booking|reservation|stay) (is|are|has been|been|all|still|now)? * (confirmed|confirmation|valid|in order|all set)|(booking|reservation) (is|all|still)? (ok|okay)|confirm (my|our|the|this) (booking|reservation|stay)|(got|received|have|see) (my|our|the) (booking|reservation)",
        "(reservation|sejour) * (confirme*|confirmation|validee|bien enregistree|en ordre)|confirmer (ma|notre|la) reservation|recu (ma|notre) reservation",
        "(reserva|estancia) * (confirmad*|confirmacion|en orden|correcta)|(confirmar|confirmarme|confirmarnos) (mi|nuestra|la) reserva|(recibido|recibieron) (mi|nuestra) reserva",
        "(reserva|estadia) * (confirmad*|confirmacao|em ordem)|confirmar (a)? (minha|nossa)? reserva|(receberam|recebeu) (a)? (minha|nossa) reserva",
        "(prenotazione|soggiorno) * (confermat*|conferma|a posto)|(confermare|confermarmi|confermarci) (la)? (mia|nostra)? prenotazione|ricevuto (la)? (mia|nostra) prenotazione",
        "(buchung|reservierung) * (bestatigt|bestatigung|in ordnung|eingegangen|bestatigen)|bestatig* (sie)? (mir|uns)? (die|unsere|meine) (buchung|reservierung)",
        "(boeking|reservering) * (bevestigd|bevestiging|in orde|gelukt|bevestigen)|bevestig* (de|mijn|onze) (boeking|reservering)",
        "(الحجز|حجزي|حجزنا) * (مؤكد|تاكيد|مؤكده|تاكد)|(تاكيد|تؤكد|تؤكدوا|تاكدوا) (الحجز|حجزي|حجزنا)|هل تم (الحجز|حجزنا|حجزي)",
      ),
    ],
    [
      "emergency_number",
      list(
        "emergency (number|numbers|contact|contacts|phone)|(number|phone|contact) * (emergency|emergencies|something goes wrong|something happens)|who * (call|contact|ring) * (emergency|emergencies|something goes wrong|something happens|there is a problem|problems)",
        "(numero|telephone|contact) * (urgence|urgences|en cas de probleme)|qui * (appeler|contacter|joindre) * (urgence|probleme)",
        "(numero|telefono|contacto) (de|para|por si hay)? (alguna|una|las)? (emergencia*|urgencia*)|(numero|telefono|contacto) * (emergencia*|urgencia*)|a quien * (llamar|llamamos|contactar|contactamos) * (emergencia*|urgencia*|problema*)",
        "(numero|telefone|contacto|contato) * (emergencia*|urgencia*)|(a quem|quem) * (ligar|ligamos|contactar|contactamos) * (emergencia*|urgencia*|problema*)",
        "(numero|contatto) * (emergenz*|urgenz*)|chi * (chiamare|chiamiamo|contattare) * (emergenz*|urgenz*|problem*)",
        "notfallnummer|notfallkontakt|(nummer|telefonnummer|kontakt) * notfall|wen * (anrufen|kontaktieren|wir an|ich an) * (notfall|problem*)|im notfall",
        "noodnummer|(nummer|telefoonnummer|contact) * (nood|noodgeval*)|wie * (bellen|bereiken) * (noodgeval*|problem*)|bij nood",
        "رقم (الطوارئ|طوارئ|للطوارئ)|(بمن|من) نتصل * (الطوارئ|طارئ|مشكله)",
      ),
    ],
  ] as const
).map(([k, l]) => [k, compile(l)]);

/** The place itself is free or not, which is not said by "is there parking available?". */
export const PLACE_FREE = compile(
  list(
    "(apartment|apartments|apt|flat|house|place|property|villa|studio|loft|room|dates) (is|are|be|still|also)? * (available|free|vacant) !(of charge)|(it|you|this) (still)? (available|free|vacant) (in|on|for|from|this|next|between|during|until|over)|availability|vacanc*",
    "(appartement|logement|maison|villa|studio|chambre|dates) (est|sont|serait|toujours|encore)? * (disponible*|libre*)|disponibilite*",
    "(apartamento|piso|casa|alojamiento|villa|estudio|habitacion|fechas) (esta|estan|estaria|sigue)? * (disponible*|libre*)|disponibilidad",
    "(apartamento|casa|alojamento|villa|estudio|quarto|datas) (esta|estao|estaria|ainda)? * (disponive*|livre*)|disponibilidade",
    "(appartamento|casa|alloggio|villa|studio|camera|date) (e|sono|sarebbe|ancora)? * (disponibil*|liber*)|disponibilita",
    "(wohnung|apartment|unterkunft|haus|ferienwohnung|villa|studio|zimmer) (ist|ware|noch)? * (verfugbar*|frei)|verfugbarkeit",
    "(appartement|woning|huis|accommodatie|villa|studio|kamer) (is|nog)? * (beschikbaar*|vrij)|beschikbaarheid",
    "(الشقه|البيت|المنزل|السكن|الفيلا|الغرفه) * (متاح*|متوفر*|شاغر*)",
  ),
);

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
    "earliest * (check in|checkin|arrive|arrival|come|get in|enter|access)|how early (can|could|may) (we|i)|check in time*|checkin time*|check in hour*|the arrival time|check in and check out|check in and out|checkin and checkout",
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

/** "Where do we leave the keys?": how to go, and not how to get in. */
export const KEYS_BACK = compile(
  list(
    "(we|i|to|just|and) (leave|return|drop|put|hand|give) (off|back|in|over)? (the|your|our|both)? (door)? (key|keys)|do with (the|your|our)? (key|keys)",
    "(faire|fait|faisons) (on|nous)? (des|avec les|de la) (cle|cles)|(laisser|laisse|laisse t on|laissons|laisserons|rendre|rendons|rend on|deposer|depose|depose t on|deposons|remettre|remettons|restituer) (la|les|vos|votre)? (cle|cles)",
    "(hacemos|hago|hacer) con (la|las) (llave|llaves)|(dejar|dejamos|dejo|devolver|devolvemos|devuelvo|entregar|entregamos) (la|las|sus)? (llave|llaves)",
    "(fazemos|faco|fazer) (com)? (a|as) (chave|chaves)|(deixar|deixamos|deixo|devolver|devolvemos|devolvo|entregar|entregamos) (a|as|sua|suas)? (chave|chaves)",
    "(facciamo|faccio|fare) (con|delle|della) (le|la)? (chiave|chiavi)|(lasciare|lasciamo|lascio|restituire|restituiamo|riconsegnare|consegnare|lasciar) (la|le)? (chiave|chiavi)",
    "(machen|tun|mache|passiert) (wir|ich)? mit (dem|den) (schlussel|schlusseln)|schlussel * (hinterlegen|abgeben|zuruckgeben|lassen|hinlegen|einwerfen|zurucklassen)|(lassen|legen|geben) wir (den|die)? schlussel",
    "(doen|moeten) (we|wij|ik)? * met de (sleutel|sleutels)|(sleutel|sleutels) * (achterlaten|inleveren|teruggeven|terugleggen|laten|leggen)|(laten|leveren|leggen) (we|wij) (de)? (sleutel|sleutels)",
    "(نترك|اترك|نضع|اضع|نسلم|نعيد|نرجع|ترك|تسليم|اعاده) (المفتاح|المفاتيح)",
  ),
);

/** "Where will you leave the keys?" is asked on the way in. */
export const KEYS_FROM_US = compile(
  list(
    "you * (leave|put|hand|give|drop) * (key|keys)",
    "(vous|tu) * (laisser|deposer|remettre|laissez|deposez|remettez) * (cle|cles)",
    "(vais|van|va|vas|puede|puedes|pueden|podria) * (dejar|entregar) * (llave|llaves)",
    "(vai|vao|voce|voces|pode|podem) * (deixar|entregar) * (chave|chaves)",
    "(potete|puo|puoi|lei|voi) * (lasciare|consegnare) * (chiave|chiavi)",
    "(sie|du|ihr) * schlussel * (hinterlegen|lassen|hinlegen|abgeben)",
    "(u|je|jullie) * (sleutel|sleutels) * (achterlaten|laten|leggen)",
    "(تترك|تتركون|ستترك|ستتركون|تضعون|تسلمون) (المفتاح|المفاتيح)",
  ),
);

/** "By when do we have to leave?" */
export const HOURS_OUT = compile(
  list(
    asks(
      "what time|which time|when do|when should|when must|when is|when does|by when|until when|how late",
      "check out|checkout|the departure|we leave|i leave|we have to leave|we need to leave|we vacate|to vacate|we be out|to be out|we stay|leave the room|vacate the room",
    ),
    "check out time*|checkout time*|check out hour*|the departure time|check in and check out|check in and out|checkin and checkout",
    asks(
      "a quelle heure|quelle heure|jusqu a quand|quand doit on|quand devons nous|quand faut il|quand est",
      "check out|checkout|le depart|on partir|nous partir|je partir|il partir|doit partir|devons partir|quitter l appartement|quitter le logement|quitter la maison|quitter les lieux|quitter la chambre|liberer l appartement|liberer le logement|liberer la maison|liberer les lieux|liberer la chambre|rendre la chambre|rendre les cles|on rester|nous rester",
    ),
    asks("quand doit on|quand devons nous|quand faut il", "partir|quitter|liberer"),
    "l heure de depart|l heure du depart|heure de depart|heures de depart|horaire* de depart|horaire* du depart|heure du check out|heure de check out|horaire* du check out|horaire* de check out|check in et check out|check in et du check out|d arrivee et de depart",
    asks(
      "a que hora|que hora|hasta cuando|cuando es",
      "check out|checkout|la salida|tenemos que salir|hay que salir|debemos salir|tengo que salir|tenemos que dejar|hay que dejar|debemos dejar|dejar la habitacion|desocupar la habitacion|podemos quedarnos|puedo quedarme|podemos estar",
    ),
    asks("cuando tenemos que|cuando hay que|cuando debemos", "salir|dejar|check out"),
    "hora de check out|hora del check out|horario* de check out|horario* del check out|hora de salida|horario* de salida|check in y check out|check in y el check out|entrada y salida|entrada y de salida",
    asks(
      "a que horas|a que hora|que horas|ate quando|quando e",
      "check out|checkout|a saida|temos de sair|temos que sair|devemos sair|tenho de sair|tenho que sair|temos de deixar|temos que deixar|deixar o quarto|desocupar o quarto|sair do quarto|podemos ficar|posso ficar",
    ),
    asks("quando temos de|quando temos que|quando devemos", "sair|deixar|check out"),
    "hora do check out|horario* do check out|hora de saida|horario* de saida|check in e check out|check in e o check out|entrada e saida|entrada e de saida",
    asks(
      "a che ora|che ora|fino a quando|quando e",
      "check out|checkout|la partenza|dobbiamo uscire|dobbiamo partire|dobbiamo lasciare|devo uscire|devo lasciare|bisogna lasciare|possiamo restare|possiamo rimanere|possiamo stare|lasciare l appartamento|lasciare la casa|lasciare l alloggio|lasciare la camera|lasciare la stanza|liberare la camera|liberare la stanza",
    ),
    asks("quando dobbiamo|quando devo|quando bisogna", "uscire|partire|lasciare|check out"),
    "orari* del check out|orari* di check out|orari* check out|orari* di partenza|orari* di uscita|check in e il check out|check in e del check out|arrivo e di partenza",
    asks(
      "wie viel uhr|wieviel uhr|bis wann|welcher uhrzeit|wann mussen|wann muss|wann sollen|wann ist",
      "auschecken|check out|checkout|abreisen|die abreise|raus|die wohnung verlassen|das haus verlassen|die unterkunft verlassen|das apartment verlassen|das zimmer verlassen|das zimmer raumen|aus dem zimmer|aus der wohnung|aus der unterkunft|aus dem apartment|wir bleiben|ich bleiben",
    ),
    "check out zeit*|checkout zeit*|check out uhrzeit*|abreisezeit*|check in und check out|check in und out|an und abreisezeit*",
    asks(
      "hoe laat|tot wanneer|wanneer moeten|wanneer moet|wanneer is",
      "uitchecken|check out|checkout|het vertrek|we vertrekken|wij vertrekken|moeten vertrekken|eruit|weg zijn|het huis uit|het appartement uit|de kamer uit|de kamer verlaten|het appartement verlaten|het huis verlaten|we blijven|wij blijven",
    ),
    "uitchecktijd*|check out tijd*|check in en check out|inchecken en uitchecken|in en uitchecken|in en uitchecktijd*",
    "موعد المغادره|وقت المغادره|ساعه المغادره|موعد الخروج|وقت الخروج|موعد تسجيل الخروج|وقت تسجيل الخروج|مواعيد الدخول والخروج|اوقات الدخول والخروج|مواعيد المغادره",
    asks(
      "متي|اي ساعه|الساعه كم|كم الساعه",
      "المغادره|الخروج|نغادر|اغادر|نخرج|نسلم الشقه|تسليم الشقه|نسلم الغرفه|تسليم الغرفه|اخلاء الغرفه",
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
    "l adresse|votre adresse|adresse exacte|adresse complete|adresse precise|quelle adresse|adresse svp|adresse s il vous plait|la localisation|(envoyer|partager) (la|votre)? position|ou se trouve l appartement|ou se trouve le logement|ou se trouve la maison|ou se trouve le studio|ou se trouve la villa|ou se situe l appartement|ou se situe le logement|ou se situe la maison|ou est situe l appartement|ou est situe le logement|ou est situee la maison|ou est l appartement|ou est le logement|ou est la maison",
    "la direccion|su direccion|tu direccion|vuestra direccion|direccion exacta|direccion completa|que direccion|direccion por favor|la ubicacion|ubicacion exacta|donde esta el apartamento|donde esta el piso|donde esta la casa|donde esta el alojamiento|donde se encuentra el apartamento|donde se encuentra el piso|donde se encuentra la casa|donde se encuentra el alojamiento|donde queda el apartamento|donde queda la casa",
    "a morada|sua morada|vossa morada|morada exata|morada completa|morada por favor|o endereco|seu endereco|endereco exato|endereco completo|endereco por favor|a localizacao|localizacao exata|onde fica o apartamento|onde fica a casa|onde fica o alojamento|onde e o apartamento|onde e a casa",
    "l indirizzo|vostro indirizzo|suo indirizzo|tuo indirizzo|indirizzo esatto|indirizzo completo|indirizzo preciso|indirizzo per favore|posizione esatta|(mandare|inviare|mandarci|inviarci|mandarmi|inviarmi|condividere) (la|vostra)? posizione|dove si trova l appartamento|dove si trova la casa|dove si trova l alloggio|dove e l appartamento|dove e la casa",
    "die adresse|der adresse|ihre adresse|eure adresse|deine adresse|genaue adresse|welche adresse|adresse bitte|die anschrift|genaue anschrift|genauer standort|den standort|standort (schicken|senden|teilen)|wo liegt die wohnung|wo ist die wohnung|wo befindet sich die wohnung|wo liegt die unterkunft|wo ist die unterkunft|wo befindet sich die unterkunft|wo liegt das haus|wo ist das haus|wo befindet sich das haus|wo liegt das apartment|wo ist das apartment|wo befindet sich das apartment",
    "het adres|uw adres|jullie adres|je adres|exacte adres|volledige adres|precieze adres|welk adres|adres graag|adres alstublieft|exacte locatie|locatie (sturen|delen)|waar ligt het appartement|waar is het appartement|waar bevindt zich het appartement|waar ligt het huis|waar is het huis|waar bevindt zich het huis",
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
    "(leave|leaving|depart|departing) (early|tomorrow|today|on * )? (at|around|by|about)|leave * at !(the)|check out at|check out around|checking out at|depart at|stay until|stay till",
    "partir a|partir vers|partons a|quitter * a|check out a|rester jusqu a|depart a|partirons a|partons vers|partirons vers",
    "salir a|salimos a|irnos a|check out a|quedarnos hasta|salida a|nos vamos a las|nos iremos a las|saldremos a|salimos sobre",
    "sair as|saimos as|sair a|check out as|ficar ate|saida as|vamos embora as|partimos as",
    "partire alle|uscire alle|partiamo alle|check out alle|restare fino|rimanere fino|partiremo alle|usciamo alle|andiamo via alle",
    "um * auschecken|abreisen um|auschecken um|bis * bleiben|abreise um|(reisen|reise|fahren|fahre|gehen) * um * (ab|los|weg)|(reisen|fahren|gehen) (schon)? um",
    "vertrekken om|uitchecken om|tot * blijven|vertrek om|(vertrekken|vertrek|gaan) (al)? om",
    "نغادر الساعه|المغادره الساعه|الخروج الساعه|البقاء حتي|سنغادر الساعه|سنغادر في|نغادر في",
  ),
);

/** Words that turn a sentence into a question or a request, with or without the mark. */
export const ASKING = compile(
  list(
    "can|could|may|is there|are there|is it|do you|does the|does it|what|where|when|how|which|would|please|need|want|wondering|looking for|let me know|send me|send us|like to|possible|anywhere|if there|whether|wonder|any chance|to know|to ask|to check|give (me|us)|tell (me|us)|remind (me|us)|share|forward|confirm",
    "est ce|peut on|pouvons nous|puis je|pouvez|pourriez|pourrions|pourrait|comment|quand|quel|quelle|quels|quelles|combien|y a t il|avez vous|serait il|aimerais|aimerions|besoin|svp|s il vous plait|possible|voudrais|voudrions|ou est|ou sont|ou se|ou peut|ou peux|ou pouvons|savoir (si|ou|comment|quand|quel|quelle)|s il y a|demander|donner|donnez|envoyer|envoyez|indiquer|indiquez|dites|dire (si|ou|comment)|confirmer|confirmez|rappeler",
    "puedo|podemos|podria|podriamos|podrias|hay|donde|como|cuando|cual|cuanto|cuanta|tienen|tiene|tienes|necesito|necesitamos|quisiera|quisieramos|me gustaria|nos gustaria|por favor|posible|saber|si hay|queria|queriamos|darnos|darme|decirme|decirnos|enviarme|enviarnos|mandarme|mandarnos|confirmar|confirmarme|confirmarnos",
    "posso|podemos|poderia|poderiamos|pode|podem|onde|como|quando|qual|quanto|preciso|precisamos|gostaria|gostariamos|por favor|possivel|ha algum|ha alguma|existe|tem|saber|se ha|queria|queriamos|dar nos|dar me|dizer me|dizer nos|enviar me|enviar nos|mandar me|mandar nos|confirmar",
    "posso|possiamo|potrei|potremmo|potete|puo|c e|ci sono|dove|come|quando|quale|qual|quanto|avete|ho bisogno|abbiamo bisogno|vorrei|vorremmo|per favore|possibile|sapere|se c e|se ci sono|volevo|volevamo|darmi|darci|dirmi|dirci|mandarmi|mandarci|inviarmi|inviarci|confermare|confermarmi|confermarci",
    "kann|konnen|konnten|konnte|gibt es|wo|wie|wann|was (ist|sind|kostet|kosten|muss|mussen|kann|konnen|darf|durfen|gibt|fur|machen|mache|sollen|soll|sollten|brauchen|brauche|empfehlen|empfiehlst|passiert|tun|haben|heisst|bedeutet|genau)|welche|welcher|haben sie|hast du|brauche|brauchen|hatte gern|hatten gern|mochte|mochten|bitte|moglich|ware es|ob es|ob wir|wissen|schicken|senden|geben sie|sagen sie|mitteilen|bestatigen|wollte|wollten",
    "kan|kunnen|zouden|zou|is er|zijn er|waar|hoe|wanneer|wat|welke|heeft u|heb je|hebben jullie|nodig|graag|alstublieft|mogelijk|of er|weten|sturen|geven|doorgeven|bevestigen",
    "هل|اين|كيف|متي|ما هو|ما هي|كم|ممكن|يمكن|احتاج|نحتاج|اريد|نريد|لو سمحت|من فضلك|ارجو|نود|اود|معرفه|اعطني|اعطيني|ارسل|ارسلوا|اخبرني|اخبرنا|تاكيد",
  ),
);

/** "We have not received the code yet": asked for, said backwards. */
export const LACKING = compile(
  list(
    "(do|did|have|has|had|can|could) not (yet)? (seem to)? (find|see|have|get|got|receive|received|locate) (yet|any|anything|anywhere)?|(don|didn|haven|hasn|hadn|couldn|can) t (yet)? (seem to)? (find|see|have|get|got|receive|received|locate) (yet|any|anything|anywhere)?|(cannot|cant|dont|didnt|havent) (find|see|have|get|got|receive|received|locate)|still (waiting|missing|need)|(is|are) missing",
    "(n|ne)? (ai|avons|a|trouve|trouvons|vois|voyons|recois|recevons) (toujours|encore)? pas (encore)? (recu|trouve|eu|vu)?|(n|ne)? (arrive|arrivons) pas a (trouver|voir)|(toujours|encore) (rien|pas) (recu|eu)",
    "(aun|todavia)? no (nos|me)? (hemos|he|han|ha) (recibido|encontrado|visto|llegado)|(aun|todavia)? no (encuentro|encontramos|tengo|tenemos|veo|vemos|recibi|recibimos|me llego|nos llego)",
    "(ainda)? nao (recebi|recebemos|encontro|encontramos|encontrei|tenho|temos|vejo|vemos|achei|achamos)",
    "non (ho|abbiamo) (ancora|mai)? (ricevuto|trovato|visto)|non (trovo|troviamo|vedo|vediamo|riesco a trovare|riusciamo a trovare)|non (mi|ci) e (ancora)? arrivat*",
    "(habe|haben) * (noch)? (nicht|keine|keinen|kein) * (erhalten|bekommen|gefunden)|(finde|finden|sehe|sehen) * (nicht|keine|keinen|kein)|(fehlt|fehlen) (mir|uns)? (noch)?",
    "(heb|hebben) * (nog)? (niet|geen) * (ontvangen|gekregen|gevonden)|(kan|kunnen) * (niet|geen) vinden|(vind|vinden) * (niet|geen)",
    "(لم|لا|ما) (استلم|نستلم|اجد|نجد|يصلني|يصلنا|اري|نري) (بعد)?|ليس (لدي|لدينا|عندي|عندنا)",
  ),
);

/** Nothing but manners: thanks, hello, see you. Removed before counting what is left. */
export const COURTESY = compile(
  list(
    "thank you so much|thank you very much|thank you|thanks a lot|thanks so much|many thanks|thanks|thx|ty|cheers|much appreciated|appreciate it|perfect|great|awesome|amazing|wonderful|lovely|fantastic|brilliant|excellent|super|cool|nice|ok|okay|okey|alright|all right|sounds good|sure|yes|got it|understood|noted|no problem|no worries|you re welcome|see you soon|see you then|see you tomorrow|see you|talk soon|have a nice day|have a great day|have a good day|good night|good evening|good morning|hello|hi|hey|bye|goodbye|kind regards|best regards|regards|best wishes|everything is perfect|everything is great|all good|very kind|for the info|for your help|for the information|for everything|for your message|very much|so much|see you (later|around|friday|saturday|sunday|monday|tuesday|wednesday|thursday)|speak soon|(thank|thanks) (you)? (again|in advance)|have a (good|great|nice|lovely|wonderful) (one|day|evening|night|weekend|week|time)",
    "merci beaucoup|merci bien|merci d avance|merci|parfait|super|genial|tres bien|d accord|entendu|compris|c est note|note|oui|bien recu|a bientot|a demain|a tout a l heure|bonne journee|bonne soiree|bonne nuit|bonjour|bonsoir|salut|cordialement|bien cordialement|tout est parfait|pour votre aide|pour l info|pour votre reponse|avec plaisir|magnifique|excellent|a plus tard|a plus|a tout de suite|a (lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)|bon (week end|weekend|apres midi)|merci (encore|a vous|pour tout|pour votre)",
    "muchas gracias|muchisimas gracias|mil gracias|gracias|perfecto|genial|estupendo|muy bien|vale|de acuerdo|entendido|ok|si|hasta pronto|hasta manana|hasta luego|que tenga un buen dia|buen dia|buenas noches|buenos dias|buenas tardes|hola|saludos|un saludo|todo perfecto|por su ayuda|por la informacion|maravilloso|excelente|hasta (la vista|entonces|el (lunes|martes|miercoles|jueves|viernes|sabado|domingo))|nos vemos (pronto|luego|manana)?|buen fin de semana|gracias (de nuevo|por todo|otra vez)",
    "muito obrigado|muito obrigada|obrigado|obrigada|obg|perfeito|otimo|optimo|excelente|muito bem|esta bem|combinado|certo|entendido|sim|ate breve|ate amanha|ate logo|ate ja|bom dia|boa tarde|boa noite|ola|cumprimentos|tudo perfeito|tudo bem|pela ajuda|pela informacao|maravilha|maravilhoso|ate (mais tarde|la|entao|(segunda|terca|quarta|quinta|sexta|sabado|domingo))|bom fim de semana|obrigad* (mais uma vez|por tudo|novamente)",
    "grazie mille|grazie tante|molte grazie|tante grazie|grazie|perfetto|ottimo|benissimo|va bene|d accordo|capito|certo|si|a presto|a domani|buona giornata|buona serata|buona notte|buongiorno|buonasera|salve|ciao|cordiali saluti|saluti|tutto perfetto|tutto bene|tutto ok|per l aiuto|per le informazioni|magnifico|fantastico|gentilissimo|gentilissima|a (piu tardi|dopo|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)|ci vediamo (presto|dopo|domani)?|buon fine settimana|buon weekend|grazie (ancora|di tutto|di nuovo)",
    "vielen dank|herzlichen dank|danke schon|danke sehr|danke|dankeschon|perfekt|super|toll|prima|wunderbar|alles klar|in ordnung|gut|sehr gut|verstanden|ja|bis bald|bis morgen|bis dann|schonen tag|schonen abend|gute nacht|guten morgen|guten tag|guten abend|hallo|viele grusse|liebe grusse|mit freundlichen grussen|grusse|alles gut|alles bestens|fur die info|fur ihre hilfe|bis (spater|nachher|gleich|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|schones wochenende|(danke|vielen dank) (nochmals|nochmal|fur alles)",
    "heel erg bedankt|hartelijk dank|dank je wel|dank u wel|dank je|dank u|bedankt|dankjewel|perfect|prima|geweldig|top|goed|heel goed|akkoord|begrepen|ja|tot snel|tot morgen|tot dan|fijne dag|fijne avond|goedenacht|goedemorgen|goedendag|goedenavond|hallo|hoi|dag|met vriendelijke groet|groeten|alles goed|alles prima|tot (later|straks|zo|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)|(fijn|prettig) weekend|(bedankt|dank) (nogmaals|voor alles)",
    "شكرا جزيلا|شكرا لك|شكرا لكم|شكرا|الف شكر|ممتاز|رائع|جميل|تمام|حسنا|طيب|نعم|مفهوم|الي اللقاء|اراك قريبا|نراكم|مرحبا|اهلا|السلام عليكم|صباح الخير|مساء الخير|تحياتي|كل شيء ممتاز|بارك الله فيك|اراكم (لاحقا|غدا)|الي (الغد|اللقاء)|عطله سعيده|شكرا (مره اخري|علي كل شيء)",
    "dziekuje bardzo|dziekuje|dzieki|super|swietnie|dzien dobry|do zobaczenia|pozdrawiam|dekuji|dekujeme|diky|dobry den|tesekkurler|tesekkur ederim|merhaba|tack sa mycket|tack|hej|tak|mange tak",
  ),
);

/** Sentences that close a conversation without asking for anything. */
export const CLOSING = compile(
  list(
    "(we|i) (have|ve)? (just|safely|now)? arrived (safely|well)?|(we|i) (have|ve)? (just|now)? (checked out|left)|looking forward|can t wait|(we|i) (will|ll) be back|(i|we) (will|ll) let you know|(i|we) (will|ll) think about it|get back to you|we loved|cannot wait|can not wait|(we|i) (are|re|am|m) (just|now|all)? (leaving|off|on our way|on my way)|(we|i) (just|have just|ve just) left|(have|had) a (great|good|lovely|wonderful|safe) (trip|stay|time)|(that|it|this|everything) (has|now)? (worked|works) (now|again|fine|perfectly|great)?|works (now|again|fine|perfectly)|(all|it|it s|that s|problem) (is)? (sorted|solved|fixed|resolved)",
    "nous sommes arrives|bien arrives|on est arrives|nous sommes partis|hate de|au plaisir|je vous tiens au courant|je reviens vers vous|je vais reflechir|nous reviendrons|(nous|on) (partons|part|quittons|s en va) (maintenant)?|(nous|on) (sommes|est) en route|(vivement|impatients|impatient)|(avons|a) (passe|eu) un (tres)? (bon|excellent|agreable|super|merveilleux) sejour|(ca|cela|c) (a)? (marche|fonctionne) (maintenant|bien|a nouveau)?|c est (bon|regle|resolu|repare)|probleme (regle|resolu)|(on|nous) (vient|venons) (juste)? de (partir|quitter|rendre)|(on|nous) (est|sommes) (bien)? (partis|partie|parties|en route)",
    "hemos llegado|ya llegamos|ya nos fuimos|ya nos hemos ido|con ganas de|te aviso|le aviso|lo pienso|volveremos|(ya)? (salimos|nos vamos) (ya|ahora)?|(ya)? estamos (en camino|saliendo)|(hemos tenido|tuvimos) una (estancia|estadia) (muy)? (buena|estupenda|maravillosa|fantastica)|(ya|ahora)? funciona (ahora|bien|perfecto|perfectamente)?|(ya)? (esta)? (solucionado|resuelto|arreglado)|acabamos de (salir|irnos|marcharnos|dejar)|(ya)? hemos (salido|dejado) (ya|ahora)?",
    "ja chegamos|chegamos bem|ja saimos|adoramos|ansiosos por|depois digo|vou pensar|voltaremos|(ja)? saimos (agora|ja|hoje)?|(ja)? estamos (a caminho|de saida|a sair)|(tivemos|foi) uma (estadia|estada) (muito)? (boa|otima|maravilhosa|fantastica)|(ja|agora)? funciona (agora|bem|perfeitamente)?|funcionou|(ja)? (esta)? resolvido|acabamos de (sair|deixar)|(ja)? saimos",
    "siamo arrivati|siamo arrivate|siamo partiti|non vediamo l ora|vi faccio sapere|le faccio sapere|ci penso|torneremo|(stiamo)? (partiamo|partendo|uscendo) (ora|adesso)?|siamo (usciti|uscite|in viaggio|per strada)|(abbiamo passato|e stato) un (bel|ottimo|bellissimo|meraviglioso) soggiorno|(ora|adesso)? funziona (ora|adesso|bene|perfettamente)?|ha funzionato|(tutto)? risolto|siamo appena (partiti|partite|usciti|uscite)|abbiamo appena lasciato",
    "wir sind da|wir sind angekommen|gut angekommen|wir sind abgereist|wir freuen uns|melde mich|ich uberlege|wir kommen wieder|wir (fahren|reisen|gehen|sind) (jetzt|gerade|nun)? (los|ab|weg|raus|abgereist|unterwegs|auf dem weg)|(hatten|war) (einen|ein)? (sehr)? (schonen|schoner|tollen|wunderbaren) aufenthalt|(jetzt)? (geht|funktioniert) (es|alles)? (jetzt|wieder)|(es|das|alles)? hat (geklappt|funktioniert)|(ist)? erledigt",
    "we zijn aangekomen|goed aangekomen|we zijn vertrokken|we hebben genoten|we hebben er zin in|kijken ernaar uit|laat het weten|denk erover na|we komen terug|we (gaan|vertrekken|zijn) (nu|net)? (weg|vertrokken|onderweg)|we (vertrekken|gaan) nu|(hadden|was) een (heel)? (fijn|mooi|geweldig|heerlijk) verblijf|(het|alles) werkt (nu|weer|prima)?|(is|het is)? (gelukt|opgelost)",
    "وصلنا|لقد وصلنا|غادرنا|متشوقون|ساخبرك|سافكر|سنعود|سنغادر الان|نغادر الان|خرجنا الان|نحن في الطريق|(كانت|قضينا) اقامه (رائعه|جميله|ممتازه)|(الان)? يعمل (الان|جيدا)|تم (الحل|حل المشكله)|انحلت المشكله|غادرنا (للتو|الان)|خرجنا للتو",
  ),
);

/** "The keys are in the box": where they lie is told, not asked. */
export const KEYS_LEFT = compile(
  list(
    "(left|put|dropped) (the|both)? (key|keys)|(key|keys) (is|are) (back)? (in|on|at|under|inside|with)",
    "(laisse|depose|remis) (la|les) (cle|cles)|(cle|cles) (est|sont) (dans|sur|sous|chez)",
    "(dejamos|dejado|deje) (la|las) (llave|llaves)|(llave|llaves) (esta|estan) (en|sobre|debajo)",
    "(deixamos|deixei|deixado) (a|as) (chave|chaves)|(chave|chaves) (esta|estao) (no|na|em|debaixo)",
    "(lasciato|messo) (la|le) (chiave|chiavi)|(chiave|chiavi) (e|sono) (nella|nel|sul|sulla|sotto|in)",
    "(schlussel|schlusselbund) * (hinterlegt|gelegt|gelassen|eingeworfen)|schlussel (liegt|liegen|ist|sind) (im|in|auf|unter|am)",
    "(sleutel|sleutels) (ligt|liggen|zit|zitten|hangt|hangen) (in|op|onder|aan|bij)|(sleutel|sleutels) * (achtergelaten|teruggelegd)",
    "تركنا (المفتاح|المفاتيح)|(المفتاح|المفاتيح) (في|علي|تحت)",
  ),
);

/** Questions about how somebody is, not about what they want: "yes" to them asks for nothing. */
export const IDLE_QUESTION = compile(
  list(
    "anything else|any (other|more|further)? questions|how are you|how was|did you (arrive|sleep)|(is|was) everything|everything (ok|okay|alright|fine|good)|enjoy*",
    "autre chose|d autres questions|(une|des) questions|comment allez vous|comment s est|bien (arrive*|installe*|dormi)|tout (va|est|se passe) bien",
    "algo mas|(alguna|mas) (otra)? pregunta*|como (esta|estan|estas|ha ido)|(han|has|ha) llegado bien|todo (bien|esta bien|en orden)",
    "mais alguma (coisa|questao)|alguma (outra)? (questao|pergunta|duvida)|como (esta|estao|correu)|chegaram bien|chegaram bem|chegou bem|(esta)? tudo bem",
    "(serve|servisse|bisogno di|desidera*) altro|altre domande|come (sta|state|va|e andata)|(siete|sei|e) arrivat* bene|tutto (bene|ok|a posto)",
    "sonst noch|noch (etwas|fragen)|weitere fragen|wie geht|gut angekommen|alles (gut|klar|ok|in ordnung)|gefallt",
    "nog iets|nog (andere)? vragen|verder nog|hoe gaat|goed aangekomen|alles (goed|in orde|naar wens)|bevalt",
    "شيء اخر|اسئله اخري|كيف (حالك|حالكم|كانت)|هل وصلتم|كل شيء (بخير|جيد|علي ما يرام)",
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
