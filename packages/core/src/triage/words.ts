import { compile, list, TongueWords } from "./notation.js";
import type { AskKind } from "./types.js";

/**
 * The words around a question, in the eight languages a reply is written in. They decide nothing
 * about what a guest wants (`phrases.ts` does); they tell whether anything was said that nobody
 * understood, before an answer leaves without a person (`understood.ts`).
 *
 * Adding a word here is safe in one direction only. A word in `ORDINARY` is one that cannot change
 * what a question means, so "not", "another", "before", "after" and "more" are not in it and must
 * never be: they stand in `TURNING`.
 */

/** Words that may stand in any sentence without changing what it asks. */
export const ORDINARY = new TongueWords({
  en: `a an the this that these those it its is are was were be been being am im i we you he she they our my your us me them his her ours yours mine
    of to for in on at by with from and or but so if as there here have has had having got get getting do does did doing can could would will shall should may might
    s re ve ll d m whats wheres hows
    please pls plz thanks thank thx hello hi hey dear good day days just also too very really quick quickly
    question questions wonder wondering ask asking know let tell give send share forward say like want wanted need needed help confirm remind provide
    what where when which who how any some all about into up then guys sir madam
    plan planning planned airbnb listing unit
    stay staying stayed booking booked reservation reserved trip holiday holidays vacation visit visiting travel travelling traveling
    arrive arriving arrival arrived come coming going go
    family wife husband partner boyfriend girlfriend friend friends kid kids child children baby couple people person guest guests adult adults son daughter mother father parents mum mom dad
    find found see check sure ok okay great perfect nice lovely use using exactly exact already possible possibly maybe actually right
    time times info information detail details something anything everything well fine again yet able looking one thing things`,
  fr: `le la les l un une des de du d au aux ce cet cette ces c ca est sont etait sera serait serez seront suis es sommes etes ai as a avons avez ont avait aura aurait aurons
    je j tu il elle on nous vous ils elles mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs me m te t se s lui y en
    dans sur par pour avec chez et ou mais donc si comme que qu qui quoi dont quel quelle quels quelles quand comment bien
    peut peux puis peuvent pouvons pouvez pourrait pourrions pourriez pourrais faire fait faut faudrait doit dois devons devez veux voulons voulais voulions voudrais voudrions souhaite souhaitons souhaiterais souhaiterions aimerais aimerions besoin
    bonjour bonsoir salut coucou cher chere madame monsieur merci beaucoup svp stp plait
    aussi juste petite petit question questions savoir demander demande dire dites donner donnez envoyer envoyez envoi indiquer indiquez communiquer partager transmettre confirmer confirmez recevoir rappeler aider aide
    sejour reservation reserve reserver voyage vacances visite
    arriver arrive arrivee arrivons arriverons venir venons vient aller allons avoir
    famille femme mari compagne compagnon conjoint conjointe ami amis amie amies enfant enfants bebe couple personne personnes adulte adultes fils fille parents
    trouver trouve trouvons voir utiliser utilise exactement exacte exact deja possible eventuellement oui ok accord parfait super genial excellent
    heure heures info infos information informations detail details chose choses tout toute tous place jour jours fois
    afin moment part cela apporter lors pendant`,
  es: `el la los las un una unos unas lo al del de a en con por para y e o u pero si como que cual cuales cuando donde quien
    es son era sera seria ser somos seremos soy estar esta estan estoy estamos estaremos estaba este estos estas eso esto hay he ha hemos han
    tengo tiene tienen tenemos teneis tener tendremos yo tu usted ustedes nosotros vosotros ellos mi mis tus su sus nuestro nuestra nuestros nuestras vuestro vuestra me te se nos os le les
    puedo puedes puede pueden podemos podeis podria podrias podrian podriamos poder quiero queremos quisiera quisieramos queria queriamos gustaria necesito necesitamos hacer hace
    hola buenos buenas buen dia dias desde estimado estimada gracias muchas muchisimas mucho favor
    muy tambien pregunta preguntas consulta duda saber preguntar decir decirme decirnos dime dar darme darnos dame enviar enviarme enviarnos envia mandar mandarme pasar pasarme compartir confirmar confirmarme indicar indicarme ayudar ayuda recordar
    reserva reservado reservamos estancia viaje vacaciones visita visitar
    llegar llegamos llego llegada llegaremos llegare venir venimos vamos ir
    familia mujer marido esposa esposo pareja amigo amigos amiga amigas nino ninos nina ninas hijo hijos hija bebe persona personas adulto adultos padres
    encontrar encuentro ver veo usar utilizar exactamente exacta exacto ya posible quizas vale ok perfecto genial estupendo excelente
    hora horas informacion info detalle detalles algo todo toda todos todas bien vez cosa alguna algun queda quedan`,
  pt: `o a os as um uma uns umas ao aos do da dos das de em no na nos nas com por pelo pela para pra e ou mas se como que quem qual quais quando onde
    sao era seria ser somos seremos sou estar esta estao estou estamos estaremos este isso isto ha tem tenho temos ter teremos eu tu voce voces ele ela eles meu minha meus minhas seu sua seus suas vosso vossa nosso nossa nossos nossas me te lhe lhes
    posso pode podem podemos podia podiam poderia poderiam poderiamos poder quero queremos queria queriamos gostaria gostava gostariamos gostavamos preciso precisamos fazer faz
    ola oi bom boa dia dias caro cara obrigado obrigada muito muita favor
    tambem pergunta perguntas duvida saber perguntar dizer dizerme diga dar enviar enviarme envie mandar mande partilhar confirmar indicar ajudar ajuda informar
    reserva reservado reservamos estadia estada viagem ferias visita visitar
    chegar chegamos chego chegada chegaremos vir vimos vamos ir
    familia mulher marido esposa esposo namorado namorada amigo amigos amiga amigas crianca criancas filho filhos filha bebe pessoa pessoas adulto adultos casal pais
    encontrar encontro ver vejo usar utilizar exatamente exactamente exata exato exacta exacto ja possivel talvez sim ok perfeito otimo excelente certo
    hora horas informacao informacoes info detalhe detalhes algo tudo todo todos bem vez coisa alguma algum fica ficam`,
  it: `il lo la i gli le l un uno una di a da in con su per tra fra d del dello della dei degli delle al allo alla ai agli alle dal dalla dai dalle nel nella nei nelle sul sulla e ed o ma se che chi cui come dove quando quale quali qual perche
    io tu lei lui noi voi loro mi ti ci vi si ne me te c mio mia miei mie tuo tua suo sua nostro nostra nostri nostre vostro vostra vostri questo questa questi queste quello quella
    sono sei siamo siete era erano sara saremo sarebbe essere stato stata ho hai ha abbiamo avete hanno avere avrei avremmo posso puoi puo possiamo potete possono potrei potrebbe potremmo potreste vorrei vorremmo voglio vogliamo devo dobbiamo dovremmo bisogna bisogno
    fare fa faccio facciamo dire dirmi dirci dica mandare mandarmi mandarci inviare inviarmi inviarci dare darmi darci comunicare comunicarmi sapere so trovare trovo troviamo vedere ricevere usare utilizzare confermare aiutare aiutarci chiedere
    ciao buongiorno salve gentile caro cara signora signore grazie mille prego cortesia favore piacere
    anche molto bene buono buona domanda domande informazione informazioni info dettagli dettaglio qualcosa tutto tutti tutte cosa
    prenotazione prenotato soggiorno viaggio vacanza vacanze visita arrivare arriviamo venire veniamo
    famiglia moglie marito compagno compagna amico amica amici amiche figlio figlia figli bambino bambina bambini neonato coppia persona persone adulti adulto genitori ospiti ospite
    esatto esatta esattamente preciso precisa possibile forse ok perfetto ottimo ora ore nell dall sull quell trova trovano`,
  de: `der die das den dem des ein eine einen einem einer eines dieser diese dieses diesen diesem ich du er sie es wir ihr mich mir dich dir uns euch ihnen ihn ihm mein meine meinen meinem meiner dein deine unser unsere unseren unserem unserer euer eure ihre ihren ihrem ihrer
    ist sind war waren bin bist seid sein wird werden wurde wurden habe haben hat hatte hatten kann konnen konnte konnten darf durfen durfte durften soll sollen sollte sollten muss mussen mussten musste mochte mochten will wollen wollten
    und oder aber auch denn doch ja mal in im ins an am auf aus bei beim fur mit um von vom zu zum zur uber
    was wer wen wo wohin wann wie warum welche welcher welches welchen welchem ob dass wenn falls weil da hier dort
    geht gehen gibt geben gib sagen sag senden schicken schick mitteilen nennen verraten erklaren wissen weiss fragen frage wollte brauche brauchen benotige benotigen finden finde sehen bekommen bekomme erhalten kommen komme kommt machen mache macht nutzen benutzen verwenden
    bitte danke hallo hi guten gute tag tage liebe lieber sehr geehrte geehrter damen herren frau herr nochmal nochmals
    buchung reservierung gebucht aufenthalt reise urlaub besuch
    familie mann partner partnerin freund freundin freunde kinder kind baby paar personen person gaste gast erwachsene erwachsenen sohn tochter mutter vater eltern leute
    info infos information informationen details angaben etwas alles gern gerne gut schon schon toll perfekt okay ok vielleicht eventuell moglich genau genaue genauen kurz kurze kleine eigentlich also dann so uhr lautet heisst man`,
  nl: `de het een dit dat deze die ik je jij u we wij jullie zij ze hij mij me ons onze uw jouw mijn hun hem haar is zijn ben bent was waren wordt worden heb hebt heeft hebben had hadden kan kun kunt kunnen kon konden mag mogen moet moeten moest zal zullen zou zouden wil willen wilt wilde wilden
    en of maar ook dan als omdat want in op aan bij met voor van naar uit om te over door er hier daar waar wanneer hoe wat welke wie waarom graag
    hallo hoi goedendag beste geachte bedankt dank alvast groet groeten vriendelijke alstublieft alsjeblieft aub svp vraag vragen vraagje weten geven geef sturen stuur stuurt doorgeven delen zeggen vertellen bevestigen helpen vinden vind zien krijgen krijg ontvangen komen komt gaan gaat maken doen gebruiken nodig
    boeking reservering geboekt gereserveerd reis vakantie bezoek dag dagen
    familie gezin vrouw man partner vriend vriendin vrienden kinderen kind baby stel personen persoon mensen gasten gast volwassenen zoon dochter moeder vader ouders
    info informatie gegevens details iets alles goed heel erg mooi leuk fijn prima perfect super ok misschien eventueel mogelijk precies precieze exact exacte even eens zo uur`,
  ar: `هل في فيه من الى على عن مع هو هي هم هذا هذه ذلك تلك نحن انا انت انتم لدينا لدي عندي عندنا عندك عندكم لديك لديكم
    ممكن يمكن يمكننا يمكنني يمكنك يمكنكم نستطيع استطيع تستطيع نقدر اقدر نريد اريد نود اود نحتاج احتاج ان اذا او ثم ما ماهو ماهي ماذا كيف متى اين وين الذي التي
    سؤال استفسار معرفة اعرف نعرف اخبرني اخبرنا ارسل ارسال ترسل ترسلوا ارسلوا اعطني اعطيني تعطيني لو سمحت سمحتم فضلك فضلكم رجاء تاكيد
    مرحبا اهلا سلام السلام عليكم وعليكم خير الخير نور شكرا جزيلا
    اقامة اقامتنا حجز حجزنا حجزي رحلة رحلتنا اجازة عطلة زيارة
    وصول وصولنا نصل سنصل اصل ساصل قادم قادمون ناتي لكم لك
    عائلة عائلتي عائلتنا زوجتي زوجي صديق اصدقاء طفل اطفال رضيع اشخاص شخص
    استخدام نستخدم بالضبط تماما نعم حسنا تمام ممتاز رائع جيد جدا وقت ساعة معلومات تفاصيل كل شيء اي عند`,
});

/** What guests call the place itself. */
export const THE_PLACE = new TongueWords({
  en: "apartment apartments apt flat loft house home place property villa studio accommodation building residence",
  fr: "appartement appart logement loft maison lieu propriete villa studio hebergement immeuble residence location",
  es: "apartamento piso loft casa alojamiento lugar propiedad villa estudio edificio residencia",
  pt: "apartamento loft casa alojamento lugar propriedade villa moradia estudio predio edificio residencia",
  it: "appartamento loft casa alloggio struttura posto proprieta villa studio palazzo edificio",
  de: "wohnung apartment loft unterkunft haus ferienwohnung ferienhaus studio villa gebaude objekt",
  nl: "appartement loft woning huis huisje accommodatie verblijf studio villa gebouw plek",
  ar: "شقة شقتكم شقتك بيت منزل مكان سكن عقار فيلا مبنى",
});

/** The place itself in a hotel, one part of it in a flat: "is there a TV in the room?" */
export const ROOMS = new TongueWords({
  en: "room rooms",
  fr: "chambre chambres",
  es: "habitacion habitaciones",
  pt: "quarto quartos",
  it: "camera camere stanza stanze",
  de: "zimmer zimmern",
  nl: "kamer kamers",
  ar: "غرفة غرف",
});

/** Which day: nothing to a check-in time, everything to the hours of a shop or a bus. */
export const DAYS = new TongueWords({
  en: "today tomorrow now currently week weekend monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december",
  fr: "aujourd hui demain maintenant actuellement semaine week end weekend lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre",
  es: "hoy manana ahora actualmente semana fin lunes martes miercoles jueves viernes sabado domingo enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre",
  pt: "hoje amanha agora atualmente semana fim segunda terca quarta quinta sexta sabado domingo feira janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro",
  it: "oggi domani adesso settimana weekend fine lunedi martedi mercoledi giovedi venerdi sabato domenica gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre",
  de: "heute morgen jetzt gerade aktuell woche wochenende montag dienstag mittwoch donnerstag freitag samstag sonnabend sonntag januar februar marz april mai juni juli august september oktober november dezember",
  nl: "vandaag morgen nu week weekend maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart april mei juni juli augustus september oktober november december",
  ar: "يوم اليوم غدا بكرة الان اسبوع نهاية الاثنين الثلاثاء الاربعاء الخميس الجمعة السبت الاحد يناير فبراير مارس ابريل مايو يونيو يوليو اغسطس سبتمبر اكتوبر نوفمبر ديسمبر جانفي فيفري افريل ماي جوان جويلية اوت",
});

/** Words that turn a sentence round: not even a reply that holds the same word answers them. */
export const TURNING = new TongueWords({
  en: "no not non never none nothing nobody nowhere without t dont cant wont another other others different instead except unless only more less fewer extra additional second before after earlier later early late longer shorter still same",
  fr: "ne n pas non jamais rien aucun aucune sans autre autres sauf seulement plus moins supplementaire supplementaires deuxieme second avant apres tot tard encore toujours meme memes",
  es: "no nunca nada nadie ninguno ninguna ningun sin otro otra otros otras excepto menos mas segundo antes despues temprano tarde todavia aun mismo misma mismos mismas",
  pt: "nao nunca nada ninguem nenhum nenhuma sem outro outra outros outras exceto menos mais segundo antes depois cedo tarde ainda mesmo mesma mesmos mesmas",
  it: "non no mai niente nulla nessuno nessuna senza altro altra altri altre tranne solo meno piu secondo prima dopo presto tardi ancora gia stesso stessa stessi stesse",
  de: "nicht nichts nie kein keine keinen keinem keiner ohne andere anderen anderer anderes ausser nur weniger mehr weitere weiteren weiterer zusatzlich zusatzliche zweite zweiten vor nach fruher spater noch gleiche gleichen gleicher selbe selben derselbe dieselbe dasselbe",
  nl: "niet niets nooit geen niemand zonder ander andere anders behalve alleen minder meer extra tweede na eerder vroeger later laat nog al zelfde hetzelfde dezelfde",
  ar: "لا لم لن ليس ليست بدون غير اخر اخرى اكثر اقل قبل بعد ثاني ثانية مبكرا متاخرا لاحقا نفس",
});

/** Praise: with one of these, a sentence about the pool is a thank-you and no question. */
export const PRAISE = new TongueWords({
  en: "great nice lovely perfect beautiful amazing wonderful excellent fantastic love loved loving enjoyed enjoying comfortable super awesome brilliant gorgeous cosy cozy clean spotless superb best happy",
  fr: "super parfait parfaite genial geniale magnifique superbe excellent excellente adore aime belle beau top agreable merveilleux merveilleuse confortable propre ravi ravis",
  es: "genial perfecto perfecta precioso preciosa bonito bonita estupendo estupenda encanta encanto encantado encantados maravilloso maravillosa excelente comodo comoda acogedor",
  pt: "otimo otima perfeito perfeita lindo linda bonito bonita maravilhoso maravilhosa excelente adoramos adorei gostamos gostei confortavel acolhedor",
  it: "ottimo ottima perfetto perfetta bellissimo bellissima bello bella splendido splendida meraviglioso meravigliosa fantastico fantastica eccellente comodo accogliente adorato piaciuto piaciuta",
  de: "toll tolle toller tolles schone schoner schones wunderbar wunderbare wunderschon wunderschone perfekt perfekte herrlich herrliche gemutlich gemutliche super klasse prima genossen gefallen sauber",
  nl: "mooi mooie geweldig geweldige prachtig prachtige heerlijk heerlijke fantastisch fantastische perfect gezellig gezellige super leuk genoten schoon fijn fijne",
  ar: "رائع رائعة جميل جميلة ممتاز ممتازة اعجبنا احببنا استمتعنا مريح نظيف",
});

/** Beside the praise: what a guest says who asks for nothing. */
export const TALK = new TongueWords({
  en: `love enjoy liked welcome appreciate appreciated helpful excited glad pleased delighted wait see soon bye goodbye take care safe looking forward
    hope understood noted received fun relaxing first experience host hosting hospitality city location celebrate celebrating anniversary honeymoon birthday much many lot lots million everyone both truly meet meeting morning afternoon evening night tonight absolutely hear reply fast response answer regards best kind warm cheers awesome cool`,
  fr: `a bientot demain revoir hate recu note cordialement belle bonne bon journee formidable apprecie nickel ravie contents content heureux heureuse
    compris bienvenue hote accueil experience premiere region impatient impatients impatience vite plaisir rencontrer joie reponse rapide beau soir soiree matin tres plus`,
  es: `hasta pronto luego entonces vemos saludo saludos abrazo ganas fantastico fantastica encantada encantador contento contentos feliz felices ilusion ilusionados
    entendido recibido anotado bienvenida anfitrion experiencia primera ciudad deseando conocer conoceros respuesta rapida limpio noche tardes noches muy`,
  pt: `ate breve logo la abraco abracos cumprimentos melhores atenciosamente ansiosos fantastico fantastica contente contentes feliz felizes ansioso ansiosa
    entendido recebido anotado combinado anfitriao experiencia primeira cidade conhecer resposta rapida limpo limpa tardes noite noites`,
  it: `a presto domani arrivederci saluti cordiali distinti abbraccio vediamo ora contento contenti felice felici entusiasti emozionati
    capito ricevuto benvenuto accoglienza esperienza prima citta conoscere conoscervi risposta rapida pulito buona giornata serata notte sera giorno`,
  de: `bis bald dann freuen freue uns tschuss grusse gruss viele liebe herzliche freundlichen gespannt glucklich froh
    verstanden notiert erhalten willkommen gastgeber erfahrung erste ersten stadt lage kennenlernen antwort schnelle schnell abend nacht morgen schonen schone`,
  nl: `tot snel dan ziens zin kijken kijk verheugen verheug groetjes hartelijke blij gelukkig benieuwd
    begrepen genoteerd ontvangen welkom gastheer gastvrouw ervaring eerste stad ligging kennismaken antwoord snelle avond nacht ochtend middag`,
  ar: "اللقاء السلامة اراكم نراكم تحياتي توفيق انتظار نتطلع متشوقون متحمسون سعداء سعيد سعيدة فهمت وصلتني مشكور مشكورين الله بارك مساء صباح",
});

/** Wishes and conditions: a sentence with one of these is no small talk, whatever else it says. */
export const WISH = new TongueWords({
  en: "would could if need needed want wanted wish but should",
  fr: "serait si besoin faudrait faut mais voudrions voudrais veux voulons aimerions aimerais souhaite souhaitons",
  es: "seria si necesito necesitamos pero gustaria querria quiero queremos quisiera quisieramos",
  pt: "seria se preciso precisamos mas gostaria gostariamos gostava gostavamos quero queremos",
  it: "sarebbe se bisogno ma vorrei vorremmo voglio vogliamo dovrebbe",
  de: "ware wurde wurden wenn falls brauche brauchen mochte mochten will wollen aber sollte",
  nl: "zou zouden als nodig wil willen maar",
  ar: "لو اذا نحتاج احتاج نريد اريد لكن",
});

/** Around an hour: "at about 8 in the evening", "probably late". */
export const CLOCK = new TongueWords({
  en: "am pm m o clock around about approximately approx roughly between probably late noon midday midnight afternoon evening night tonight hopefully latest expect expecting expected estimated after there straight directly flight plane train bus airport morning early",
  fr: "h environ vers midi minuit soir soiree apres matin prevu prevoyons pensons tard probablement directement vol avion train aeroport",
  es: "h hs mediodia medianoche tarde noche sobre aproximadamente alrededor previsto pensamos alli probablemente directamente despues vuelo avion tren aeropuerto manana madrugada",
  pt: "h meio meia noite tarde pelas cerca aproximadamente volta previsto pensamos la provavelmente diretamente depois voo aviao comboio aeroporto manha madrugada",
  it: "h mezzogiorno mezzanotte sera pomeriggio notte circa verso intorno probabilmente tardi dopo previsto pensiamo direttamente volo aereo treno aeroporto li mattina mattino",
  de: "gegen etwa ungefahr ca circa rund mittag mitternacht abends abend nachmittag nachmittags nacht wahrscheinlich voraussichtlich spat nach direkt flug flieger flugzeug zug flughafen morgens fruh",
  nl: "rond ongeveer circa middag middernacht avond nacht waarschijnlijk vermoedelijk laat na direct vlucht vliegtuig trein luchthaven vliegveld ochtends s avonds middags nachts",
  ar: "مساء ليلا ظهرا منتصف حوالي تقريبا الساعة بعد رحلتنا الطائرة القطار المطار",
});

/** How a letter begins, taken out before its words are weighed. */
export const GREETING = compile(
  list(
    "hi|hello|hey|dear|good (morning|afternoon|evening|day)",
    "bonjour|bonsoir|salut|coucou|cher|chere",
    "hola|buenos dias|buenas tardes|buenas noches|buenas|estimado|estimada",
    "ola|oi|bom dia|boa tarde|boa noite|caro|cara",
    "ciao|buongiorno|buonasera|salve|gentile|caro|cara",
    "hallo|guten (morgen|tag|abend)|liebe|lieber|sehr geehrte|sehr geehrter",
    "hallo|hoi|goedemorgen|goedemiddag|goedenavond|goedendag|beste|geachte",
    "مرحبا|اهلا|السلام عليكم|صباح الخير|مساء الخير",
  ),
);

/** How it ends: the name on the next line is whoever wrote it. */
export const SIGNING = compile(
  list(
    "(best|kind|warm|kindest)? regards|(all the|very)? best (wishes)?|cheers|love|yours (sincerely|truly)?|sincerely|take care|see you (soon|then|tomorrow)?|bye|goodbye|(many)? thanks|thank you",
    "(bien)? cordialement|(bonne|belle) (journee|soiree)|bien a (vous|toi)|a (bientot|demain|plus)|amities|bises|bisous|salutations|au revoir|merci",
    "(un)? (saludo|abrazo)|saludos (cordiales)?|abrazos|hasta (pronto|luego|manana)|atentamente|cordialmente|nos vemos|(muchas)? gracias",
    "(um)? abraco|abracos|(com os melhores)? cumprimentos|ate (breve|logo|amanha|ja)|atenciosamente|(muito)? obrigad*",
    "(cordiali|distinti)? saluti|un (abbraccio|saluto)|a (presto|domani)|arrivederci|grazie (mille)?",
    "(mit)? (freundlichen|besten|lieben|herzlichen)? grussen|(viele|liebe|beste|herzliche)? grusse|bis (bald|dann|morgen)|(vielen|besten|lieben)? dank|danke",
    "(met)? (vriendelijke|hartelijke)? (groet|groeten)|groetjes|tot (snel|dan|morgen|ziens)|(alvast)? bedankt|dank (je|u) (wel)?",
    "(مع)? تحياتي|مع السلامة|الى اللقاء|شكرا (جزيلا)?",
  ),
);

/** Said in passing, so that "no problem" is no problem and "one more thing" no other thing. */
export const PLEASANTRIES = compile(
  list(
    "no (problem|problems|worries|rush|hurry|issue|issues)|not a problem|(do not|don t|dont) worry|i (do not|don t|dont|didn t) (know|remember|understand)|(i am|i m|im|we re|we are) not (quite)? sure|by the way|in advance|as soon as possible|asap|as well|of course|(hope|hoping) (you|all|this|everything) * (well|fine|good|great)|sorry (to bother|to disturb|for) * (you|question|questions|bothering|disturbing|message|messages)|(just)? (one|another) (more|other|last|quick)? (thing|question)|(a few|a couple of|some|two|three|several) (quick)? questions|at the moment|(just)? to (check|confirm|be sure|make sure)|just checking|if (possible|that s ok|that s okay|you don t mind|i may|you can)|(is|would) (it|that) (be)? a problem (if)?|(next|this|the following|the coming) (week|weekend|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|when you (can|have time|get a chance)|(please)? let (me|us) know|(more|further) (information|info|details)|looking forward to (hearing|your)|(can|could) you (please)? help (me|us)? (please)?|please (advise|help)|so (we|i) can plan (our|my) (trip|journey|day|arrival)?|sent from my (iphone|ipad|phone|mobile|samsung|galaxy)|(can|could|would|will) (someone|somebody|anyone) (please)? (tell|send|give|help|confirm|explain|share|remind)|(can|could|may) (i|we) ask (you)? (something|a question|one question|another question)|feel free",
    "(pas|aucun|sans) (de)? (probleme*|souci*)|pas de quoi|(ne)? sais pas|(ne)? savons pas|pas (sur|sure|surs)|d avance|au fait|par avance|bien sur|des que possible|(desole|desolee|desoles) (de|du|pour) * (deranger|derangement|question|questions)|(une)? (derniere|autre) question|quelques questions|(deux|trois) questions|si possible|est ce un probleme (si)?|(la semaine|le week end|le mois) prochain*|(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) prochain|(bonne|belle) (journee|soiree|continuation)|en esperant * (bien|forme)|j espere que * (bien|forme)|bien a vous|plus (d informations|d infos|de details)|(tenez|dites) (moi|nous) (au courant)?|envoye de mon (iphone|ipad|telephone|mobile)|(quelqu un|quelqu une) (peut|pourrait) (il|elle)? (me|nous|m|n)? (dire|envoyer|donner|expliquer|confirmer|aider)|(puis je|peux je|je peux|peut on) (vous|te)? (poser|demander) (une question|quelque chose)",
    "(sin|ningun) problema*|no hay problema|no (se|sabemos|sabia) (como|donde|cuando|cual|que|si)|no estoy (seguro|segura)|no recuerdo|por cierto|de antemano|por adelantado|lo antes posible|por supuesto|(perdon|perdona|perdone|disculpa|disculpe|siento) (por)? * (molestar|molestia|molestias|pregunta|preguntas)|(una)? (otra|ultima) pregunta|(solo)? una pregunta|(algunas|unas|dos|tres) preguntas|si es posible|(la|el) (semana|fin de semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo) (que viene|proximo|proxima)|(proxima|proximo) (semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo)|espero que * bien|que (tengas|tenga) (un)? buen dia|mas (informacion|detalles)|enviado desde mi (iphone|ipad|movil)|(alguien|alguno) (puede|podria) (decirme|decirnos|enviarme|enviarnos|darme|darnos|explicarme|confirmarme|ayudarme|ayudarnos)|(puedo|podria) (hacerle|hacerte|preguntarle|preguntarte) (una pregunta|algo)",
    "(sem|nenhum) problema*|nao ha problema|nao (sei|sabemos|me lembro)|nao tenho a certeza|a proposito|ja agora|desde ja|de antemao|assim que possivel|claro que sim|com certeza|(desculpe|desculpa|perdao) (por|pelo|pela)? * (incomodar|incomodo|pergunta|perguntas)|outra pergunta|(so)? (uma)? (ultima)? pergunta|(algumas|umas|duas|tres) perguntas|se possivel|se for possivel|(proxima|proximo) (semana|segunda|terca|quarta|quinta|sexta|sabado|domingo)|(na)? (semana|segunda|terca|quarta|quinta|sexta) que vem|espero que * bem|tudo bem|tenha um bom dia|mais (informacoes|detalhes)|enviado do meu (iphone|ipad|telemovel)|alguem (pode|podia|poderia) (dizer|enviar|dar|explicar|confirmar|ajudar) (me|nos)?|(posso|podia) (fazer|perguntar) (lhe|te)? (uma pergunta|uma coisa|algo)",
    "nessun problema|non c e problema|non (so|sappiamo|ricordo) (come|dove|quando|quale|se|che)|non sono (sicuro|sicura)|a proposito|in anticipo|il prima possibile|(scusi|scusa|scusate) (per)? (il disturbo|la domanda|le domande)?|(un)? (altra|ultima) domanda|(solo)? una domanda|(alcune|due|tre) domande|se possibile|e un problema se|(la settimana|il mese|il fine settimana) prossim*|(lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica) prossim*|(prossima|prossimo) (settimana|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)|spero * bene|(fatemi|fammi|mi faccia) sapere|resto in attesa|(maggiori|piu) (informazioni|dettagli)|inviato da iphone|qualcuno (puo|potrebbe|puo) (dirmi|dirci|mandarmi|mandarci|darmi|darci|spiegarmi|confermarmi|aiutarmi|aiutarci)|(posso|potrei) (farle|farvi|farti|chiederle|chiedervi|chiederti) (una domanda|una cosa)",
    "kein problem|kein thema|keine (eile|ursache)|(ich weiss|wir wissen) nicht|(bin mir|sind uns) nicht (ganz)? sicher|ubrigens|im voraus|so (bald|schnell) wie moglich|naturlich|(entschuldigen sie|entschuldigung|sorry) (bitte)? (fur)? (die)? (storung|frage)?|(noch)? eine (letzte|weitere|andere|kurze)? frage|(ein paar|einige|zwei|drei) fragen|(wenn|falls) (es)? moglich|(ist|ware) es ein problem (wenn)?|(nachste|nachster|nachsten|kommende|kommenden) (woche|monat|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|wochenende)|(ich|wir) (hoffe|hoffen) * gut|(sagen|geben) sie (mir|uns) (bitte)? bescheid|(mehr|weitere|nahere) (informationen|infos|details)|von meinem (iphone|ipad|handy) gesendet|(kann|konnte) (mir|uns) (bitte)? jemand|(kann|konnte|darf) ich (sie|dich|euch|ihnen|dir)? (noch)? (etwas|was|eine frage) (fragen|stellen)",
    "geen (probleem|punt|haast)|(ik weet|we weten|wij weten) niet|niet (helemaal)? zeker|trouwens|bij voorbaat dank|zo (snel|spoedig) mogelijk|natuurlijk|sorry (voor|dat) * (storing|vraag|storen)|nog een (vraag|vraagje)|een (laatste|korte)? (vraag|vraagje)|(een paar|enkele|twee|drie) vragen|indien mogelijk|als het (mogelijk is|kan)|is het een probleem (als)?|(volgende|komende) (week|maand|maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|weekend)|ik hoop * goed|laat (het)? (me|mij|ons) (even)? weten|(meer|verdere) (informatie|info|details)|verzonden vanaf mijn (iphone|ipad)|(kan|kunt|zou) iemand (mij|me|ons) (even)? (vertellen|sturen|geven|helpen|zeggen|uitleggen|bevestigen)|(mag|kan) ik (u|je|jullie)? (iets|wat|een vraag) (vragen|stellen)",
    "لا مشكلة|بدون مشكلة|لا باس|لا (اعرف|نعرف|ادري|ندري)|لست متاكد*|في اقرب وقت|ان امكن|اذا امكن|سؤال (اخر|واحد)|اتمنى ان تكون* بخير|بالمناسبة|مزيد من (المعلومات|التفاصيل)|(هل)? يمكن لاحد (اخباري|اخبارنا|ارسال|مساعدتي|مساعدتنا)|(هل)? (يمكنني|استطيع|ممكن) (ان)? (اسال|اسالك|اسالكم|سؤال)",
  ),
);

/** "Is that ok?" after a sentence turns that sentence into the question. */
export const TAG = compile(
  list(
    "(is|would|will) (that|this|it) (be)? (ok|okay|possible|alright|fine|allowed|a problem|work|right|correct) (for|with)? (you)?|(that|this) (ok|okay|possible|alright|fine)|would that work (for you)?",
    "(est ce|c est|ce serait|cela est|serait ce) (que c est)? (possible|ok|bon|bien|un probleme)|(ca|cela) (vous|te)? (va|convient|irait)|possible",
    "(es|seria|esta) (posible|bien|ok|correcto)|(hay|es un) (algun)? problema|posible|vale",
    "(e|seria|esta) (possivel|bem|ok|certo)|(ha|e um) (algum)? problema|pode ser|possivel",
    "(e|sarebbe) (possibile|un problema)|va bene (cosi|per voi)?|possibile",
    "(ist|ware|geht) das (moglich|ok|okay|in ordnung|ein problem)|(ist|ware) das (fur sie)? (moglich|ok|okay|in ordnung)|geht das|moglich",
    "(is|zou) dat (mogelijk|ok|goed|een probleem) (zijn)?|kan dat|mag dat|mogelijk",
    "(هل)? (هذا|ذلك)? (ممكن|مناسب)",
  ),
);

/** "The Miller family": whoever stands beside it signs with it. */
export const FAMILY = new Set("family famille familia famiglia familie عائله".split(" "));

/** Two families and a comma: what may stand between the names under a letter. */
export const BETWEEN_NAMES = new Set(
  "and the family et famille la y familia e a famiglia und familie en و عائله".split(" "),
);

/** What is said of any thing somebody asks about: is it there, is it allowed, may we use it. */
export const BESIDE = new TongueWords({
  en: `included include includes provided provide available supplied supply equipped equipment appliance appliances facilities amenities allowed allow permitted offer offers accept accepted accepts welcome bring bringing brought take taking taken carry keep
    use used work works working turn switch operate start open opening put throw buy buying store shop somewhere anywhere nearby near nearest close closest around inside own yourself yourselves myself ourselves kind sort small little stop station line best way reach goes walk walking kitchen bathroom`,
  fr: `inclus incluse inclues compris comprise fourni fournie fournis fournies fournissez disponible disponibles dispose disposez equipe equipee autorise autorisee autorises autorisees permis permise accepte acceptes acceptez admis admise bienvenus apporter amener emmener prendre laisser garder
    utiliser fonctionne fonctionnent marche marchent allumer mettre ouvrir jeter deposer sortir acheter proximite pres proche proches autour quelque interieur petit petite arret station ligne meilleur moyen existe cuisine salle bain bains`,
  es: `incluido incluida incluidos incluidas incluye incluyen disponible disponibles dispone disponeis disponen equipado equipada permitido permitida permitidos permitidas permite permiten admite admiten acepta aceptan aceptais traer llevar dejar guardar
    funciona funcionan encender enciende poner abrir tirar sacar comprar cerca cercano cercana cercanos alrededor alguno dentro pequeno pequena parada estacion linea mejor manera forma existe cocina bano`,
  pt: `incluido incluida incluidos incluidas inclui incluem disponivel disponiveis dispoe dispoem equipado equipada permitido permitida permitidos permitidas permite permitem aceita aceitam aceite trazer levar deixar guardar
    funciona funcionam ligar abrir deitar por tirar comprar perto proximo proxima redor dentro pequeno pequena paragem estacao linha melhor maneira forma existe existem tem cozinha banho banheiro`,
  it: `incluso inclusa inclusi incluse compreso compresa compresi comprese fornito forniti fornite disponibile disponibili attrezzato attrezzata dotato dotata permesso permessa permessi ammesso ammessi ammesse accettate accetta accettati consentito portare lasciare tenere
    funziona funzionano accendere mettere aprire buttare gettare comprare vicino vicina vicini dintorni qualche dentro piccolo piccola fermata stazione linea migliore modo esiste cucina bagno`,
  de: `inklusive inbegriffen enthalten vorhanden verfugbar bereitgestellt gestellt ausgestattet ausstattung erlaubt gestattet zugelassen akzeptiert akzeptieren willkommen mitbringen mitnehmen bringen nehmen lassen
    funktioniert funktionieren benutzt einschalten anmachen offnen werfen kaufen nahe umgebung naheliegend nachste nachsten nachstgelegene irgendwo drinnen klein kleiner kleinen haltestelle station linie weg beste besten kuche bad badezimmer`,
  nl: `inbegrepen inclusief aanwezig beschikbaar voorzien uitgerust uitrusting toegestaan toegelaten welkom meebrengen meenemen brengen nemen laten accepteert accepteren
    werkt werken aanzetten openen gooien kopen buurt dichtbij dichtstbijzijnde ergens binnen klein kleine halte station lijn manier beste keuken badkamer`,
  ar: "مشمول مشمولة متوفر متوفرة متوفرين متاح متاحة مجهز مجهزة مسموح مسموحة تسمحون نحضر احضار ناخذ نستخدم تعمل يعمل نشغل تشغيل نفتح نضع نرمي نشتري شراء قريب قريبة قرب حول داخل صغير صغيرة محطة خط افضل طريقة هناك يوجد توجد مطبخ حمام",
});

const HOUSE_RULES = new TongueWords({
  en: "house rules rule",
  fr: "reglement regles interieur maison",
  es: "normas reglas casa",
  pt: "regras casa",
  it: "regole regolamento casa",
  de: "regeln hausregeln hausordnung",
  nl: "regels huisregels",
  ar: "قواعد قوانين منزل",
});

const HOURS_IN = new TongueWords({
  en: "check checkin checking in out checkout time times hour hours earliest start starts begin begins get into enter access key keys move ready collect pick and",
  fr: "check in checkin out checkout heure heures horaire horaires quand partir arriver entrer entree recuperer prendre cle cles venir commence depart",
  es: "check in checkin out checkout hora horas horario horarios entrada entrar entramos registro recoger llave llaves partir empieza salida",
  pt: "check in checkin out checkout hora horas horario horarios entrada entrar entramos levantar chave chaves partir comeca saida",
  it: "check in checkin out checkout ora ore orario orari ingresso entrare arrivo ritirare chiave chiavi partenza partire",
  de: "check in checkin out checkout einchecken anreise anreisen ankunft uhr uhrzeit zeit zeiten viel wieviel ab rein auschecken abreise schlussel abholen",
  nl: "check in checkin out checkout inchecken aankomst laat tijd tijden vanaf binnen terecht uitchecken vertrek sleutel sleutels ophalen",
  ar: "موعد مواعيد وقت اوقات ساعة دخول تسجيل ندخل ادخل نستلم استلام مفتاح خروج",
});
const HOURS_OUT = new TongueWords({
  en: "check checkout checking out in checkin time times hour hours latest by until leave leaving vacate departure depart be",
  fr: "check out checkout in checkin heure heures horaire horaires quand depart partir quitter liberer rendre jusqu tard plus partons partirons partira part",
  es: "check out checkout in checkin hora horas horario horarios salida salir irnos dejar hasta tener tenemos saldremos salimos vamos",
  pt: "check out checkout in checkin hora horas horario horarios saida sair deixar ate ter temos saimos sairemos",
  it: "check out checkout in checkin ora ore orario orari partenza partire uscire lasciare fino entro partiamo partiremo usciamo andiamo via",
  de: "check out checkout in checkin auschecken abreise abreisen uhr uhrzeit zeit zeiten viel wieviel bis raus verlassen spatestens einchecken anreise reisen reise fahren fahre ab los gehen",
  nl: "check out checkout in checkin uitchecken vertrek vertrekken laat tijd tijden tot uiterlijk eruit weg inchecken aankomst gaan ga",
  ar: "موعد مواعيد وقت اوقات ساعة خروج مغادرة نغادر نخرج تسليم نسلم حتى دخول سنغادر",
});

/** What may stand in a question about one kind of ask, beside the words above. */
export const ABOUT: Partial<Record<AskKind, TongueWords>> = {
  wifi: new TongueWords({
    en: "wifi wi fi wlan internet network password code name login connect connecting connection access router key called",
    fr: "wifi wi fi internet reseau mot passe code nom connecter connexion acces box cle",
    es: "wifi wi fi internet red contrasena clave codigo nombre conectar conectarme conectarnos conexion acceso",
    pt: "wifi wi fi internet rede senha palavra passe password codigo nome ligar conectar ligacao conexao acesso",
    it: "wifi wi fi internet rete password codice nome collegare collegarci collegarmi collegarsi connessione accesso chiave",
    de: "wifi wi fi wlan internet netzwerk passwort kennwort code name schlussel verbinden einloggen zugang zugangsdaten zugangscode",
    nl: "wifi wi fi internet netwerk wachtwoord code naam verbinden inloggen toegang toegangscode verbinding",
    ar: "واي فاي وايفاي ويفي انترنت نت شبكة كلمة سر مرور باسورد رمز كود اسم اتصال خاص خاصة",
  }),
  arrival: new TongueWords({
    en: "door doors entrance entry enter access key keys code codes lock lockbox box self check checkin checking in inside get getting into instructions instruction procedure process pick collect receive received work works front main open unlock",
    fr: "porte entree entrer entrons entre rentrer acces acceder accede cle cles code codes boite digicode autonome check in checkin recuperer prendre remise instructions instruction consignes procedure modalites passe deroule un place ouvrir immeuble principale fonctionne",
    es: "puerta entrada entrar entramos entro entra acceso acceder llave llaves codigo codigos caja portal check in checkin recoger recogemos instrucciones indicaciones procedimiento recibir alli abrir edificio principal funciona",
    pt: "porta entrada entrar entramos entro entra acesso aceder acessar chave chaves codigo codigos caixa check in checkin levantar levantamos recolher pegar instrucoes indicacoes procedimento receber recebe la abrir predio edificio principal funciona",
    it: "porta portone ingresso entrata entrare entriamo entro entra accesso accedere chiave chiavi codice codici cassetta check in checkin ritirare ritiro istruzioni procedura li aprire palazzo principale funziona",
    de: "tur haustur wohnungstur eingang rein reinkommen hinein hineinkommen zugang zugangscode turcode schlussel schlusselubergabe schlusselbox code codes check in checkin einchecken abholen anleitung ablauf ort offnen gebaude funktioniert ankunft anreise",
    nl: "deur voordeur ingang binnen binnenkomen toegang toegangscode deurcode sleutel sleutels sleuteloverdracht code codes check in checkin inchecken ophalen instructies procedure ontvangen openen gebouw werkt aankomst erin",
    ar: "باب دخول ندخل ادخل مفتاح مفاتيح رمز كود تسجيل تعليمات نستلم استلم استلام نفتح فتح مبنى عمارة يعمل تعمل",
  }),
  departure: new TongueWords({
    en: "check checkout checking out leave leaving departure depart key keys put return drop give back before instructions instruction procedure process special work works",
    fr: "depart partir partant avant quitter check out checkout sortie cle cles laisser laisse laissons rendre deposer remettre instructions consignes procedure modalites passe deroule special jeter jette jetons mettre met partons",
    es: "salida salir irnos antes dejar dejamos check out checkout llave llaves devolver devolvemos entregar instrucciones indicaciones procedimiento especial funciona hacemos hacer tirar tiramos tiro bajar sacar sacamos basura",
    pt: "saida sair antes deixar deixamos check out checkout chave chaves devolver devolvemos entregar instrucoes indicacoes procedimento especial funciona fazemos fazer deitar deitamos por pomos",
    it: "partenza partire uscire prima lasciare lasciamo check out checkout chiave chiavi restituire consegnare riconsegnare istruzioni procedura speciale funziona facciamo fare buttare buttiamo butto portare partiamo",
    de: "abreise abreisen auschecken check out checkout verlassen vor bevor schlussel lassen hinterlegen zuruckgeben abgeben anleitung ablauf beachten besonderes funktioniert machen wohin gehen schlusseln bringen werfen",
    nl: "vertrek vertrekken uitchecken check out checkout verlaten voor voordat sleutel sleutels achterlaten teruggeven inleveren instructies procedure speciaals werkt doen achter weggaan gaan laten kwijt weggooien",
    ar: "مغادرة خروج نغادر نخرج تسجيل قبل مفتاح مفاتيح نترك نسلم تسليم تعليمات اجراءات نفعل نرمي نضع عند",
  }),
  parking: new TongueWords({
    en: "parking park parked car vehicle drive driving rental rented rent hire space spaces spot spots leave street",
    fr: "parking parkings garer stationner stationnement voiture place places louee location laisser rue",
    es: "aparcar aparcamiento parking estacionar estacionamiento parquear coche carro plaza plazas alquiler alquilado calle sitio",
    pt: "estacionar estacionamento parking carro lugar lugares alugado rua",
    it: "parcheggio parcheggiare parcheggiamo macchina auto posto posti noleggio strada",
    de: "parken parkplatz parkplatze parkmoglichkeit parkmoglichkeiten auto stellplatz mietwagen abstellen platz strasse",
    nl: "parkeren parkeerplaats parkeerplek parkeergelegenheid auto huurauto plek plaats plaatsen straat",
    ar: "موقف مواقف سيارة سيارتنا سيارتي باركينج نركن اركن ركن نوقف اوقف ايقاف مكان شارع",
  }),
  heating: new TongueWords({
    en: "heating heater heaters heat radiator radiators thermostat boiler hot warm water set",
    fr: "chauffage chauffer radiateur radiateurs thermostat chaudiere chauffe eau chaude regler",
    es: "calefaccion radiador radiadores termostato caldera agua caliente calentador",
    pt: "aquecimento aquecedor aquecedores radiador radiadores termostato caldeira esquentador agua quente",
    it: "riscaldamento termosifone termosifoni radiatore radiatori termostato caldaia acqua calda",
    de: "heizung heizen heizkorper thermostat boiler warmwasser warmes heisses wasser einstellen",
    nl: "verwarming radiator radiatoren thermostaat boiler ketel warm water instellen",
    ar: "تدفئة مدفاة سخان ماء ساخن حار",
  }),
  house_rules: HOUSE_RULES,
  local_tips: new TongueWords({
    en: "recommend recommendation recommendations suggest suggestion suggestions tips advice places do see area city town neighbourhood neighborhood local favourite favorite eat go",
    fr: "recommander recommandez recommandation recommandations conseil conseils conseiller conseillez adresse adresses bonne bonnes bon bons coin quartier environs ville manger visiter voir faire",
    es: "recomendar recomiendas recomienda recomiendan recomendacion recomendaciones consejo consejos sitio sitios lugares zona barrio ciudad bueno buenos comer ver hacer",
    pt: "recomendar recomenda recomendam recomendacao recomendacoes sugestao sugestoes dicas sitio sitios lugares zona bairro cidade bom bons comer ver fazer",
    it: "consigliare consigli consigliate consiglia consiglio suggerire suggerimenti posti zona quartiere citta buono buoni mangiare vedere fare visitare",
    de: "empfehlen empfehlung empfehlungen tipp tipps vorschlage gegend viertel stadt orte gute gutes essen sehen unternehmen",
    nl: "aanraden aanbevelen aanbeveling aanbevelingen tip tips omgeving wijk stad plekken goede leuke eten zien doen",
    ar: "تنصح تنصحون تنصحوننا تقترح تقترحون نصائح اماكن منطقة حي مدينة ناكل نزور",
  }),
  address: new TongueWords({
    en: "address exact full complete location located situated google apple maps map gps pin link street number postcode",
    fr: "adresse exacte complete precise localisation situe situee trouve google maps gps lien rue numero postale",
    es: "direccion exacta completa ubicacion localizacion encuentra queda google maps gps enlace calle numero postal",
    pt: "morada endereco exata completa completo localizacao fica situa google maps gps link rua numero postal",
    it: "indirizzo esatto completo preciso posizione trova situato google maps gps link via numero",
    de: "adresse anschrift genaue vollstandige standort liegt befindet google maps gps link strasse hausnummer postleitzahl",
    nl: "adres exacte volledige locatie ligt bevindt google maps gps link straat huisnummer postcode",
    ar: "عنوان موقع بالضبط كامل يقع تقع لوكيشن خرائط جوجل رابط شارع رقم",
  }),
  luggage: new TongueWords({
    en: "store leave drop keep off luggage bags hours day check in out checkout checkin arrival departure",
    fr: "laisser deposer garder bagages valises heures jour depart arrivee check in out checkout checkin",
    es: "dejar guardar equipaje maletas horas dia salida llegada check in out checkout checkin",
    pt: "deixar guardar bagagem malas horas dia saida chegada check in out checkout checkin",
    it: "lasciare depositare bagagli valigie ore giorno partenza arrivo check in out checkout checkin",
    de: "lassen abstellen unterstellen lagern gepack koffer stunden tag auschecken einchecken abreise anreise ankunft check in out checkout checkin dalassen bleiben",
    nl: "laten staan achterlaten opslaan bagage koffers uur dag uitchecken inchecken vertrek aankomst check in out checkout checkin mogen",
    ar: "نترك ترك امتعة حقائب ساعات يوم مغادرة وصول خروج دخول تسجيل",
  }),
  hours_in: HOURS_IN,
  early_checkin: HOURS_IN,
  arrival_time: HOURS_IN,
  hours_out: HOURS_OUT,
  late_checkout: HOURS_OUT,
  booking: new TongueWords({
    en: "confirmed confirmation valid order set through gone everything",
    fr: "confirme confirmee confirmation validee enregistree ordre recu",
    es: "confirmada confirmado confirmacion orden correcta recibido",
    pt: "confirmada confirmado confirmacao ordem recebido recebeu",
    it: "confermata confermato conferma posto ricevuto",
    de: "bestatigt bestatigung bestatigen ordnung eingegangen",
    nl: "bevestigd bevestiging bevestigen orde gelukt binnen",
    ar: "مؤكد مؤكدة تاكيد تاكد تؤكد تم",
  }),
  emergency_number: new TongueWords({
    en: "emergency emergencies number numbers phone telephone contact call ring case problem problems someone reach happens goes wrong",
    fr: "urgence urgences numero telephone contact appeler contacter joindre cas probleme",
    es: "emergencia emergencias urgencia urgencias numero telefono contacto llamar contactar caso problema",
    pt: "emergencia emergencias urgencia urgencias numero telefone contacto contato ligar contactar caso problema",
    it: "emergenza emergenze urgenza numero telefono contatto chiamare contattare caso problema problemi",
    de: "notfall notfalle notfallen notfallnummer nummer telefonnummer telefon kontakt anrufen erreichen kontaktieren problem problemen",
    nl: "nood noodgeval noodgevallen noodnummer nummer telefoonnummer contact bellen bereiken geval problemen",
    ar: "طوارئ رقم هاتف نتصل اتصال حالة مشكلة",
  }),
};

/** "How much is a night?" after "is there parking?" is not about the parking. */
export const THE_STAY = new TongueWords({
  en: "night nights stay booking reservation week month total rent rental",
  fr: "nuit nuits nuitee sejour reservation semaine mois total location",
  es: "noche noches estancia reserva semana mes total alquiler",
  pt: "noite noites estadia reserva semana mes total aluguer",
  it: "notte notti soggiorno prenotazione settimana mese totale affitto",
  de: "nacht nachte aufenthalt buchung woche monat gesamt gesamtpreis miete",
  nl: "nacht nachten verblijf boeking week maand totaal huur",
  ar: "ليلة ليالي اقامة حجز اسبوع شهر اجمالي ايجار",
});

/** "Yes", "no", "ok": an answer to whatever was asked last. */
export const AGREEING = new TongueWords({
  en: "yes yeah yep yup no nope ok okay sure exactly correct right fine absolutely definitely agreed deal perfect great good works please wonderful lovely",
  fr: "oui ouais non ok accord exact exactement parfait entendu volontiers super bien",
  es: "si no vale ok claro exacto correcto perfecto acuerdo genial bien estupendo",
  pt: "sim nao ok claro exato certo correto perfeito combinado otimo bem",
  it: "si no ok certo esatto corretto perfetto accordo volentieri ottimo bene",
  de: "ja nein ok okay genau richtig klar gerne einverstanden doch perfekt super gut passt prima",
  nl: "ja nee ok oke precies juist klopt graag akkoord perfect goed prima past",
  ar: "نعم لا اوكي حسنا تمام موافق صحيح طبعا اكيد ممتاز جيد رائع مناسب",
});

/** Numbers in words. */
export const NUMBERS = new TongueWords({
  en: "one two three four five six seven eight nine ten several",
  fr: "un une deux trois quatre cinq six sept huit neuf dix plusieurs",
  es: "un una dos tres cuatro cinco seis siete ocho nueve diez varios varias",
  pt: "um uma dois duas tres quatro cinco seis sete oito nove dez varios varias",
  it: "un una due tre quattro cinque sei sette otto nove dieci diversi",
  de: "ein eine zwei drei vier funf sechs sieben acht neun zehn mehrere",
  nl: "een twee drie vier vijf zes zeven acht negen tien meerdere",
  ar: "اثنان اثنين ثلاثة ثلاث اربعة اربع خمسة خمس ستة ست سبعة سبع ثمانية تسعة عشرة",
});

/** What a number may count without saying anything about the question: who comes, and for how long. */
export const COUNTED = new TongueWords({
  en: "people persons person adults adult kids children child babies baby guests nights night days weeks couples friends",
  fr: "personnes personne adultes adulte enfants enfant bebes bebe voyageurs nuits nuit jours semaines couples amis",
  es: "personas persona adultos adulto ninos nino bebes bebe huespedes noches noche dias semanas parejas amigos",
  pt: "pessoas pessoa adultos adulto criancas crianca bebes bebe hospedes noites noite dias semanas casais amigos",
  it: "persone persona adulti adulto bambini bambino neonati ospiti notti notte giorni settimane coppie amici",
  de: "personen person leute erwachsene erwachsenen kinder kindern kind babys baby gaste nachte nacht tage wochen paare freunde",
  nl: "personen persoon mensen volwassenen kinderen kind babys baby gasten nachten nacht dagen weken stellen vrienden",
  ar: "شخصين اشخاص بالغين اطفال طفل ضيوف ليلتين ليالي ليلة يومين ايام اسابيع اصدقاء",
});

/** Faces and hands that say thank you; with any other picture alone, somebody has to look. */
export const HAPPY = new Set(
  "👍👌🙏😊🙂😀😃😄😁😆☺🤗😍🥰😘😇🤩❤♥💛💙💚🧡💜💖💕🎉🎊✅👏😎😉🌞☀✨🥳🌟⭐💐🌹🌸🍀🙌🤝✌💪🤙🫶",
);
/** Whoever sends one of these is angry, whatever the words beside it say. */
export const ANGRY = new Set("😡😠🤬👎🤮");
/** One of these beside a "thank you" takes it back. */
export const UNHAPPY = new Set(
  "😡😠🤬😤😞😢😭😩😫😖😣🙄👎💔😕😟😒🤢🤮😰😨😱😓😥🥵🥶🤒🤕🚨⚠❌❗🆘😬😐😑🤨🤦",
);
