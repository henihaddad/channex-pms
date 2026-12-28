import { Lexeme } from "./text.js";
import type { AutopilotSubject, AutopilotTopic, IssueCategory, PersonTopic } from "./types.js";

/**
 * What guests write, in the five languages a guide can be written in. Patterns are separated
 * by commas; `*` ends a word any way, ` ~ ` leaves up to five words in between. This file
 * decides nothing: `read.ts` does, and it errs towards leaving a message to a person.
 *
 * Adding a word here is safe in one direction only. A word in `COMMON` is one that cannot
 * change what a question means, so "not", "another", "before", "after" and "more" are not in
 * it, and must never be.
 */

const person = (en: string, fr: string, es: string, pt: string, ar: string): Lexeme =>
  new Lexeme({ en, fr, es, pt, ar });

/** Pleasantries, taken out before anything else, so "no problem" is not a problem. */
export const PLEASANTRIES = new Lexeme({
  en: `no (problem|problems|worries|rush|hurry|issue|issues), not a problem, (do not|don t|dont) worry,
    (don t|dont|do not|didn t|not) (know|sure|remember|understand), by the way, in advance, as soon as possible, asap, as well, of course,
    (hope|hoping) (you|all|this|everything) ~ (well|fine|good|great), (hope|hoping) (you|all) (are|re) (well|fine|good), sorry (to bother|to disturb|for) ~ (you|question|questions|bothering|disturbing|message|messages),
    one (more|other|last) (thing|question), (a few|a couple of|some|two|three|several) (quick )?questions, at the moment, just to (check(?! (in|out))|confirm|be sure|make sure), to (confirm|be sure|make sure), if (possible|that s ok|that s okay|you don t mind|i may), (is|would) (it|that) (be )?a problem (if)?, (just )?checking(?! (in|out))( (if|whether|that))?, (next|this|the following|the coming) (week|weekend|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday), when you (can|have time|get a chance)`,
  fr: `(pas|aucun|sans) (de )?(probleme*|souci*), pas de quoi, (ne )?sais pas, (ne )?savons pas, pas (sur|sure|surs), d avance, au fait, par avance, bien sur, des que possible,
    (desole|desolee|desoles) (de|du|pour) ~ (deranger|derangement|question|questions), (une )?derniere question, (une )?autre question, quelques questions, (deux|trois) questions, si possible, est ce un probleme (si)?, (la semaine|le week end|le mois) prochain*, (lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) prochain, bonne (journee|soiree|continuation), en esperant ~ (bien|forme), j espere que ~ (bien|forme), bien a vous`,
  es: `(sin|ningun) problema*, no hay problema, no (se|sabemos|sabia|estoy seguro|estoy segura|recuerdo), por cierto, de antemano, por adelantado, lo antes posible, por supuesto,
    (perdon|perdona|perdone|disculpa|disculpe|siento) (por )?~ (molestar|molestia|molestias|pregunta|preguntas), otra pregunta, una (ultima )?pregunta, (algunas|unas|dos|tres) preguntas, si es posible, (la|el) (semana|fin de semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo) (que viene|proximo|proxima), (proxima|proximo) (semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo), espero que ~ bien, que tengas buen dia`,
  pt: `(sem|nenhum) problema*, nao ha problema, nao (sei|sabemos|tenho a certeza|me lembro), a proposito, ja agora, desde ja, de antemao, assim que possivel, claro que sim, com certeza,
    (desculpe|desculpa|perdao) (por |pelo |pela )?~ (incomodar|incomodo|pergunta|perguntas), outra pergunta, (uma )?ultima pergunta, (algumas|umas|duas|tres) perguntas, se possivel, se for possivel, (proxima|proximo) (semana|segunda|terca|quarta|quinta|sexta|sabado|domingo), (na )?(semana|segunda|terca|quarta|quinta|sexta) que vem, espero que ~ bem, tudo bem, tenha um bom dia`,
  ar: `لا مشكلة, بدون مشكلة, لا باس, لا (اعرف|نعرف|ادري|ندري), لست متاكد*, في اقرب وقت, ان امكن, اذا امكن, سؤال اخر, اتمنى ان تكون* بخير, اتمنى ان تكونوا بخير, بالمناسبة`,
});

/**
 * "We haven't received the door code", "I can't find the Wi-Fi password": asking for it,
 * said backwards. Only taken out once nobody's trouble has been recognised in the sentence.
 */
export const LACKING = new Lexeme({
  en: `(do|did|have|has|had|can|could) not (seem to )?(find|see|have|get|got|receive|received|locate)( (yet|any|anything|anywhere))?, (don|didn|haven|hasn|hadn|couldn|can) t (seem to )?(find|see|have|get|got|receive|received|locate|got any|have any), (cannot|cant|dont|didnt|havent) (find|see|have|get|got|receive|received|locate), (where|what) (exactly )?, still`,
  fr: `(n |ne )?(ai|avons|a|trouve|trouvons|vois|voyons|recois|recevons) (toujours |encore )?pas( encore)?( (recu|trouve|eu|vu))?, (n |ne )?(arrive|arrivons) pas a (trouver|voir), toujours, encore`,
  es: `(no|aun no|todavia no) (nos |me )?(hemos|he|han) (recibido|encontrado|visto), no (encuentro|encontramos|tengo|tenemos|veo|vemos|recibi|recibimos|nos llego|me llego), aun, todavia`,
  pt: `(ainda )?nao (recebi|recebemos|encontro|encontramos|encontrei|tenho|temos|vejo|vemos|achei|achamos), ainda`,
  ar: `(لم|لا|ما) (استلم|نستلم|اجد|نجد|يصلني|يصلنا|اري|نرى)( بعد)?, بعد, ليس (لدي|لدينا|عندي|عندنا)`,
});

/** Words that may stand in any sentence without changing what it asks. */
export const COMMON = new Lexeme({
  en: `a an the this that these those it its is are was were be been being am im i we you he she they our my your us me them their his her
    of to for in on at by with from and or but so if as there here have has had having got get getting do does did doing can could would will shall should may might
    s re ve ll d m whats wheres
    please pls plz thanks thank thx hello hi hey dear good day days nights just also too very really quick
    question questions wonder wondering ask asking know let tell give send share forward say like want wanted need needed help confirm remind provide
    what where when which who how any some all about into up then guys sir madam
    plan planning planned apartment apt flat house home place property villa studio room rooms accommodation building airbnb listing unit residence
    stay staying stayed booking booked reservation reserved trip holiday holidays vacation visit visiting travel travelling traveling
    arrive arriving arrival arrived come coming going go
    today tomorrow now currently week weekend monday tuesday wednesday thursday friday saturday sunday
    january february march april may june july august september october november december
    family wife husband partner boyfriend girlfriend friend friends kid kids child children baby couple people person guest guests adult adults son daughter mother father parents mum mom dad
    find found see check sure ok okay great perfect nice lovely use using exactly exact already possible possibly maybe actually right
    time times info information detail details something anything everything well fine again yet able looking one thing things`,
  fr: `le la les l un une des de du d au aux ce cet cette ces c ca est sont etait sera serait serez seront suis es sommes etes ai as a avons avez ont avait aura aurait aurons
    je j tu il elle on nous vous ils elles mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs me m te t se s lui y en
    dans sur par pour avec chez et ou mais donc si comme que qu qui quoi dont quel quelle quels quelles quand comment bien
    peut peux puis peuvent pouvons pouvez pourrait pourrions pourriez pourrais faire fait faut faudrait doit dois devons devez veux voulons voulais voulions voudrais voudrions souhaite souhaitons souhaiterais souhaiterions aimerais aimerions besoin
    bonjour bonsoir salut coucou cher chere madame monsieur merci beaucoup svp stp plait
    aussi juste petite petit question questions savoir demander demande dire dites donner donnez envoyer envoyez envoi indiquer indiquez communiquer partager transmettre confirmer confirmez recevoir rappeler aider aide
    appartement appart logement maison lieu propriete villa studio chambre hebergement immeuble residence location
    sejour reservation reserve reserver voyage vacances visite
    arriver arrive arrivee arrivons arriverons venir venons vient aller allons
    avoir aujourd hui demain maintenant actuellement semaine week end weekend lundi mardi mercredi jeudi vendredi samedi dimanche
    janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre
    famille femme mari compagne compagnon conjoint conjointe ami amis amie amies enfant enfants bebe couple personne personnes adulte adultes fils fille parents
    trouver trouve trouvons voir utiliser utilise exactement exacte exact deja possible eventuellement oui ok accord parfait super genial excellent
    heure heures info infos information informations detail details chose choses tout toute tous sur place nuit nuits jour jours fois
    afin moment part cela apporter lors pendant`,
  es: `el la los las un una unos unas lo al del de a en con por para y e o u pero si como que cual cuales cuando donde quien
    es son era sera seria ser somos seremos soy estar esta estan estoy estamos estaremos estaba este estos estas eso esto hay he ha hemos han
    tengo tiene tienen tenemos teneis tener tendremos yo tu usted ustedes nosotros vosotros ellos mi mis tu tus su sus nuestro nuestra nuestros nuestras vuestro vuestra me te se nos os le les
    puedo puedes puede pueden podemos podeis podria podrias podrian podriamos poder quiero queremos quisiera quisieramos queria queriamos gustaria necesito necesitamos hacer hace
    hola buenos buenas buen dia dias tardes noches desde estimado estimada gracias muchas muchisimas mucho favor
    muy tambien solo pregunta preguntas consulta duda saber preguntar decir decirme decirnos dime dar darme darnos dame enviar enviarme enviarnos envia mandar mandarme pasar pasarme compartir confirmar confirmarme indicar indicarme ayudar ayuda recordar
    apartamento piso casa alojamiento lugar propiedad villa estudio habitacion edificio residencia
    reserva reservado reservamos estancia viaje vacaciones visita visitar
    llegar llegamos llego llegada llegaremos llegare venir venimos vamos ir
    hoy manana ahora actualmente semana fin lunes martes miercoles jueves viernes sabado domingo
    enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre
    familia mujer marido esposa esposo pareja amigo amigos amiga amigas nino ninos nina ninas hijo hijos hija bebe persona personas adulto adultos padres
    encontrar encuentro ver veo usar utilizar exactamente exacta exacto ya posible quizas vale ok perfecto genial estupendo excelente
    hora horas informacion info detalle detalles algo todo toda todos todas bien vez cosa alguna algun`,
  pt: `o a os as um uma uns umas ao aos do da dos das de em no na nos nas com por pelo pela para pra e ou mas se como que quem qual quais quando onde
    sao era seria ser somos seremos sou estar esta estao estou estamos estaremos este esta isso isto ha tem tenho temos ter teremos eu tu voce voces ele ela eles meu minha meus minhas seu sua seus suas vosso vossa nosso nossa nossos nossas me te lhe lhes
    posso pode podem podemos podia podiam poderia poderiam poderiamos poder quero queremos queria queriamos gostaria gostava gostariamos gostavamos preciso precisamos fazer faz
    ola oi bom boa dia dias noites caro cara obrigado obrigada muito muita favor
    tambem so pergunta perguntas duvida saber perguntar dizer dizerme diga dar enviar enviarme envie mandar mande partilhar confirmar indicar ajudar ajuda informar
    apartamento casa alojamento lugar propriedade villa moradia estudio quarto predio edificio residencia
    reserva reservado reservamos estadia estada viagem ferias visita visitar
    chegar chegamos chego chegada chegaremos vir vimos vamos ir
    hoje amanha agora atualmente semana fim segunda terca quarta quinta sexta sabado domingo feira
    janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro
    familia mulher marido esposa esposo namorado namorada amigo amigos amiga amigas crianca criancas filho filhos filha bebe pessoa pessoas adulto adultos casal pais
    encontrar encontro ver vejo usar utilizar exatamente exactamente exata exato exacta exacto ja possivel talvez sim ok perfeito otimo excelente certo
    hora horas informacao informacoes info detalhe detalhes algo tudo todo todos bem vez coisa alguma algum`,
  ar: `هل في فيه من الى على عن مع هو هي هم هذا هذه ذلك تلك نحن انا انت انتم لدينا لدي عندي عندنا عندك عندكم لديك لديكم
    ممكن يمكن يمكننا يمكنني يمكنك يمكنكم نستطيع استطيع تستطيع نقدر اقدر نريد اريد نود اود نحتاج احتاج ان اذا او ثم ما ماهو ماهي ماذا كيف متى اين وين الذي التي
    سؤال استفسار معرفة اعرف نعرف اخبرني اخبرنا ارسل ارسال ترسل ترسلوا ارسلوا اعطني اعطيني تعطيني لو سمحت سمحتم فضلك فضلكم رجاء تاكيد
    مرحبا اهلا سلام السلام عليكم وعليكم خير الخير نور شكرا جزيلا
    شقة شقتكم شقتك بيت منزل مكان سكن عقار فيلا غرفة مبنى اقامة اقامتنا حجز حجزنا حجزي رحلة رحلتنا اجازة عطلة زيارة
    وصول وصولنا نصل سنصل اصل ساصل قادم قادمون ناتي لكم لك
    يوم اليوم غدا بكرة الان اسبوع نهاية الاثنين الثلاثاء الاربعاء الخميس الجمعة السبت الاحد
    يناير فبراير مارس ابريل مايو يونيو يوليو اغسطس سبتمبر اكتوبر نوفمبر ديسمبر جانفي فيفري افريل ماي جوان جويلية اوت
    عائلة عائلتي عائلتنا زوجتي زوجي صديق اصدقاء طفل اطفال رضيع اشخاص شخص
    استخدام نستخدم بالضبط تماما نعم حسنا تمام ممتاز رائع جيد جدا وقت ساعة معلومات تفاصيل كل شيء`,
});

/** Added to a sentence that asks nothing: praise, travel news, goodbyes. */
export const TALK = new Lexeme({
  en: `see you (soon|then|there|tomorrow|later), looking forward, can t wait, talk soon, got it, sounds good, all good, thumbs up, best regards, kind regards, warm regards, all the best,
    awesome excellent wonderful amazing fantastic cool super brilliant beautiful gorgeous cosy cozy comfortable enjoyed enjoy loved love liked enjoying
    best regards kind warm cheers welcome appreciate appreciated helpful excited happy glad pleased delighted wait see soon later bye goodbye take care safe
    hope understood noted received fun relaxing first time experience host hosting hospitality city location celebrate celebrating anniversary honeymoon much many lot lots million again everyone it all both truly forward meet meeting morning afternoon evening night tonight absolutely clean spotless hear reply quickly fast response answer`,
  fr: `a bientot, a tres vite, a tout a l heure, a demain, au revoir, hate, avons hate, bien recu, bien note, c est note, cordialement, belle journee, a plus,
    merveilleux magnifique formidable agreable confortable adore aime apprecie superbe top nickel ravi ravis ravie contents content heureux heureuse
    recu compris note bienvenue hote accueil experience premiere region impatient impatients impatience hate vite plaisir rencontrer joie reponse rapide propre votre belle beau soir soiree matin nuit`,
  es: `hasta (pronto|luego|manana|entonces), nos vemos, un saludo, saludos, un abrazo, (muchas )?ganas,
    maravilloso maravillosa fantastico fantastica encanto encantado encantada encantados encantador bonito bonita precioso preciosa comodo comoda acogedor contento contentos feliz felices ilusion ilusionados
    entendido recibido anotado bienvenida anfitrion experiencia primera ciudad deseando conocer conoceros pronto respuesta rapida limpio todo tarde noche`,
  pt: `ate (breve|logo|amanha|la|ja), um abraco, abracos, cumprimentos, com os melhores cumprimentos, atenciosamente, ansiosos por,
    maravilhoso maravilhosa fantastico fantastica adoramos adorei gostamos gostei bonito bonita lindo linda confortavel acolhedor contente contentes feliz felizes ansioso ansiosos ansiosa
    entendido recebido anotado combinado anfitriao experiencia primeira cidade conhecer resposta rapida limpo limpa tarde noite`,
  ar: `الى اللقاء, مع السلامة, اراكم, نراكم, مع تحياتي, تحياتي, كل التوفيق, في انتظار, نتطلع, متشوقون, متحمسون, سعداء, سعيد, سعيدة, جميل*, رائع*, اعجبنا, احببنا, استمتعنا, فهمت, وصلتني, مشكور, مشكورين, بارك الله فيك*, الله`,
});

/** How a letter ends: a name on the next line is whoever wrote it. */
export const CLOSING = new Lexeme({
  en: "(best |kind |warm |kindest )?regards, best, (all the |very )?best( wishes)?, wishes, cheers, love, yours( sincerely| truly)?, sincerely, take care, see you( soon| then| tomorrow)?, bye, goodbye, (many )?thanks, thank you",
  fr: "(bien )?cordialement, (bonne|belle) (journee|soiree), bien a (vous|toi), a (bientot|demain|plus), amities, bises, bisous, salutations, au revoir, merci",
  es: "(un )?(saludo|abrazo), saludos( cordiales)?, abrazos, hasta (pronto|luego|manana), atentamente, cordialmente, nos vemos, (muchas )?gracias",
  pt: "(um )?abraco, abracos, (com os melhores )?cumprimentos, ate (breve|logo|amanha|ja), atenciosamente, (muito )?obrigad*",
  ar: "(مع )?تحياتي, مع السلامة, الى اللقاء, شكرا( جزيلا)?",
});

export const THANKS = new Lexeme({
  en: "thank, thanks, thx, ty, cheers, much appreciated",
  fr: "merci",
  es: "gracias",
  pt: "obrigado, obrigada, obg",
  ar: "شكرا, مشكور*, تسلم*, يعطيك العافية, بارك الله",
});

/** "We've checked out, the keys are on the table": the cleaner can start. */
export const LEFT = new Lexeme(
  {
    en: `(we|i) (have |ve |did )?(just |already |now )?(left|checked out|vacated|gone)(?! (my|our|a|an|his|her|some|something|behind|the)), (we are|we re|i m|i am) (out|gone|on our way home|on the way home|on our way to the airport), (key|keys) (is|are|back)? ?(in|on|at|under|inside) (the )?(box|lockbox|key box|table|counter|mat|safe)`,
    fr: `(venons|viens) de (partir|quitter), (sommes|suis) (partis|parties|parti|partie), (avons|ai) (quitte|libere|rendu), (cle|cles) (est|sont)? ?(dans|sur|sous) (la |le )?(boite*|table|comptoir|coffre)`,
    es: `(ya )?(hemos|he) (salido|dejado el (apartamento|piso)), acabamos de (salir|dejar), ya nos (hemos ido|fuimos), (llave|llaves) (esta|estan)? ?(en|sobre) (la |el )?(caja|mesa|encimera)`,
    pt: `(ja )?(saimos|sai) ?(do|da)?, acabamos de sair, (deixamos|deixei) (o apartamento|a casa|as chaves|a chave), (chave|chaves) (esta|estao)? ?(no|na|em cima da) (cofre|caixa|mesa|bancada)`,
    ar: `(غادرنا|خرجنا|تركنا الشقة|سلمنا المفتاح), (المفتاح|المفاتيح) (في|على) (الصندوق|الطاولة)`,
  },
  {
    en: "left checked out key keys back box lockbox table counter kitchen door mat safe inside locked closed shut window windows lights off dishes washed everything rubbish trash bins took taken turned the living apartment as you asked found way home airport",
    fr: "parti partis quitte laisse laissees cle cles boite table cuisine porte fermee ferme fenetres lumieres eteintes poubelles vaisselle descendu descendues claque claquee",
    es: "dejado dejamos llave llaves caja mesa cocina puerta cerrada cerrado ventanas luces apagadas basura platos tirado",
    pt: "deixamos deixei chave chaves cofre caixa mesa cozinha porta fechada fechamos janelas luzes apagadas lixo loica louca",
    ar: "المفتاح المفاتيح الصندوق الطاولة الباب مغلق اغلقنا النوافذ القمامة",
  },
);

/** Greetings, so the one word after them is a name. */
export const GREETING = new Lexeme({
  en: "hi, hello, hey, dear, good (morning|afternoon|evening|day)",
  fr: "bonjour, bonsoir, salut, coucou, cher, chere",
  es: "hola, buenos dias, buenas tardes, buenas noches, buenas, estimado, estimada",
  pt: "ola, oi, bom dia, boa tarde, boa noite, caro, cara",
  ar: "مرحبا, اهلا, السلام عليكم, صباح الخير, مساء الخير",
});

/** What a question can be about, when it is not about a thing (`SUBJECTS`). */
export const TOPICS: ReadonlyArray<readonly [AutopilotTopic, Lexeme]> = [
  [
    "emergency_contact",
    new Lexeme({
      en: "emergency (number*|phone|contact*), (number|contact|call) ~ (emergency|emergencies)",
      fr: "(numero*|contact*|telephone) d urgence, en cas d urgence",
      es: "(numero*|telefono*|contacto*) de (emergencia*|urgencia*), en caso de (emergencia*|urgencia*)",
      pt: "(numero*|telefone*|contacto*|contato*) de (emergencia*|urgencia*), em caso de (emergencia*|urgencia*)",
      ar: "(رقم|هاتف|ارقام) الطوارئ",
    }),
  ],
  [
    "check_in_time",
    new Lexeme(
      {
        en: `(what|which) time ~ (check in|checkin|arrive|come|get in|enter|access|move in|get the key*|collect the key*|pick up the key*), (what|which) (check in|checkin) time, (check in|checkin|arrival) (time|times|hour|hours),
          time (of|for|is) ~ (check in|checkin|arrival), when ~ (check in|checkin|arrive|come|get in|enter|move in|get the key*|collect the key*|pick up the key*),
          (earliest|how early) ~ (check in|checkin|arrive|come|get in), (check in|checkin) (start*|begin*|from), (what time|when) ~ (apartment|flat|house|room|place|property|villa|studio) ~ ready`,
        fr: `(quelle|quelles|quel) heure* ~ (arriver|arrivee|arrive|arrivons|entrer|entree|check in|checkin|venir|recuperer les cle*|prendre les cle*|acceder|enregistrement), heure* ~ (arrivee|d entree|check in|checkin|enregistrement), horaire* ~ (arrivee|check in|checkin|entree),
          (check in|checkin|arrivee) ~ (quelle heure|partir de quand), quand ~ (arriver|check in|checkin|entrer|venir|acceder|recuperer les cle*), (a partir de quand|quand|quelle heure) ~ (pret|prete)`,
        es: `que hora* ~ (entrada|check in|checkin|llegar|llegada|entrar|registro), (hora*|horario*) (de|del|para) (la |el )?(entrada|check in|checkin|llegada|registro|entrar|llegar), cuando ~ (entrar|check in|checkin|llegar), (check in|checkin|entrada) ~ que hora, (a partir de|desde) (que hora|cuando) ~ (entrar|check in|checkin|llegar|listo|lista)`,
        pt: `que hora* ~ (entrada|check in|checkin|chegar|chegada|entrar), (hora*|horario*) (de|do|da|para) (a |o )?(entrada|check in|checkin|chegada|entrar|chegar), qual ~ (hora|horario) ~ (entrada|check in|checkin|chegada), quando ~ (entrar|check in|checkin|chegar), (check in|checkin|entrada) ~ que horas, a partir de (que horas|quando) ~ (entrar|check in|checkin|chegar|pronto|pronta)`,
        ar: `(متى|اي وقت|ما وقت|ما هو وقت|ما موعد|ما هو موعد|اي ساعة|كم الساعة|وقت|موعد|ساعة) ~ (تسجيل الدخول|الدخول|الوصول|نصل|ندخل|الاستلام|استلام المفتاح|استلام المفاتيح|نستلم المفتاح|نستلم الشقة|تشيك ان), (تسجيل الدخول|الدخول|الوصول) ~ (متى|اي ساعة)`,
      },
      {
        en: "start starts begin begins open hour hours soonest tonight evening afternoon",
        fr: "partir commence debut horaire soir",
        es: "partir desde empieza comienza horario",
        pt: "partir desde comeca horario",
        ar: "يبدا تبدا",
      },
    ),
  ],
  [
    "check_out_time",
    new Lexeme(
      {
        en: `(what|which) time ~ (check out|checkout|leave|be out|vacate|departure), (what|which) (check out|checkout) time, (check out|checkout|departure) (time|times|hour|hours), time (of|for|is) ~ (check out|checkout|departure), when ~ (check out|checkout|leave|be out|vacate)`,
        fr: `quelle* heure* ~ (partir|depart|quitter|liberer|check out|checkout|rendre|sortie), heure* ~ (depart|check out|checkout|de sortie), horaire* ~ (depart|check out|checkout|sortie), quand ~ (partir|quitter|liberer|check out|checkout|rendre les cle*), (check out|checkout|depart) ~ quelle heure`,
        es: `que hora* ~ (salida|check out|checkout|salir|dejar|irnos), (hora*|horario*) (de|del|para) (la |el )?(salida|check out|checkout|salir), cuando ~ (salir|dejar|check out|checkout|irnos), (check out|checkout|salida) ~ que hora`,
        pt: `que hora* ~ (saida|check out|checkout|sair|deixar), (hora*|horario*) (de|do|da|para) (a |o )?(saida|check out|checkout|sair), qual ~ (hora|horario) ~ (saida|check out|checkout), quando ~ (sair|deixar|check out|checkout), (check out|checkout|saida) ~ que horas`,
        ar: `(متى|اي وقت|ما وقت|ما هو وقت|ما موعد|ما هو موعد|اي ساعة|كم الساعة|وقت|موعد|ساعة) ~ (تسجيل الخروج|الخروج|المغادرة|نغادر|نخرج|تشيك اوت)`,
      },
      {
        en: "hour hours latest by out morning",
        fr: "horaire tard plus matin",
        es: "horario tener",
        pt: "horario ter",
        ar: "",
      },
    ),
  ],
  [
    "door",
    new Lexeme(
      {
        en: `how ~ (get in|get into|enter|access|get the key*|collect the key*|pick up the key*|get our key*|get keys|open the door|unlock|check in|checkin), (door|entry|access|entrance|gate|key|lock|lockbox|building|keypad|check in|checkin) (code*|pin), (code*|pin) (for|of|to) ~ (door*|gate|lock|building|apartment|flat|house|entrance|lockbox|key box|property|front), where ~ (key|keys|lockbox|key box),
          (check in|checkin|arrival|access|entry|entrance) (instruction*|info|information|detail*|process|procedure|guide), self check in, instruction* ~ (check in|checkin|arrival|get in|enter|access|key*|arrive), (receive|get|send|have) ~ (instruction*|code*)`,
        fr: `comment ~ (entrer|entre|rentrer|acceder|accede|recuperer les cle*|recuperer la cle|avoir les cle*|obtenir les cle*|prendre les cle*|check in|checkin|arriver|ouvrir la porte), comment se (passe|deroule) (l arrivee|l entree|le check in|la remise des cle*), code* ~ (porte|entree|immeuble|acces|portail|boite|appartement|logement|maison|residence), code* d (acces|entree), digicode, ou ~ (cle|cles|boite a cle*),
          (instruction*|consigne*|information*|info|infos|detail*|modalite*|procedure) ~ (arrivee|check in|checkin|acces|entree|cle*), (remise|recuperation) des cle*, (boite|coffre) a cle*`,
        es: `como ~ (entrar|entramos|entro|acceder|accedemos|recoger las llave*|recogemos las llave*|conseguir las llave*|abrir la puerta|check in|checkin|llegar|llegamos), codigo* ~ (puerta|entrada|acceso|portal|edificio|apartamento|piso|casa|caja), donde ~ (llave|llaves|caja de llave*), (instruccion*|informacion|indicacion*|detalle*) ~ (llegada|check in|checkin|entrada|acceso|llave*), (recogida|entrega) de (las )?llave*`,
        pt: `como ~ (entrar|entramos|entro|aceder|acedemos|acessar|pegar as chave*|levantar as chave*|levantamos as chave*|recolher as chave*|abrir a porta|check in|checkin|chegar|chegamos), codigo* ~ (porta|entrada|acesso|predio|edificio|apartamento|casa|cofre|caixa), onde ~ (chave|chaves|cofre), (instrucoes|instrucao|informacoes|informacao|indicacoes|detalhes) ~ (chegada|check in|checkin|entrada|acesso|chave*), (entrega|recolha) (das|de) chave*`,
        ar: `كيف ~ (ندخل|ادخل|الدخول|نستلم المفتاح|استلم المفتاح|نستلم المفاتيح|استلام المفتاح|استلام المفاتيح|نفتح الباب|نصل), (رمز|كود) ~ (الباب|الدخول|المبنى|الشقة|العمارة), اين ~ (المفتاح|المفاتيح|صندوق), (تعليمات|معلومات|تفاصيل) ~ (الوصول|الدخول|المفتاح|المفاتيح)`,
      },
      {
        en: "pick collect works work funct function open front main receive",
        fr: "fonctionne passe deroule",
        es: "funciona recoger recogemos",
        pt: "funciona levantar",
        ar: "تعمل يعمل",
      },
    ),
  ],
  [
    "wifi",
    new Lexeme(
      {
        en: "wifi, wi fi, wlan, internet, password, network name",
        fr: "wifi, wi fi, internet, mot de passe, code wifi",
        es: "wifi, wi fi, internet, contrasena, clave ~ (wifi|internet|red)",
        pt: "wifi, wi fi, internet, senha, palavra passe, password, rede wifi",
        ar: "واي فاي, وايفاي, ويفي, انترنت, النت, كلمة السر, كلمة سر, كلمة المرور, باسورد, الرقم السري",
      },
      {
        en: "password code name network login connect connecting access router key free included called",
        fr: "passe code nom reseau connecter connexion acces box gratuit inclus",
        es: "clave codigo nombre red conectar conectarme conectarnos conexion acceso gratis incluido",
        pt: "codigo nome rede ligar conectar ligacao conexao acesso gratis incluido",
        ar: "اسم الشبكة شبكة رمز كود اتصال الخاص الخاصة",
      },
    ),
  ],
  [
    "address",
    new Lexeme(
      {
        en: `address, (google|apple) maps, (exact|precise) location, location of the (apartment|flat|house|place|property|building|villa|studio), where ~ (located|situated), where (is|s) (the|your) (apartment|flat|house|place|property|building|villa|studio|airbnb|accommodation)`,
        fr: `adresse, (localisation|emplacement|position) (exacte|precise|gps|du|de), ou (se trouve|se situe|est situe|est situee|est) (l |le |la |votre )?(appartement|logement|maison|immeuble|villa|studio|residence), google maps`,
        es: `direccion, (ubicacion|localizacion), donde ~ (esta|queda|se encuentra) ~ (apartamento|piso|casa|alojamiento|edificio|villa|estudio), google maps`,
        pt: `morada, endereco, localizacao, onde (fica|esta|se situa|e) ~ (apartamento|casa|alojamento|predio|edificio|villa|estudio), google maps`,
        ar: `عنوان, الموقع, موقع ~ (الشقة|البيت|المنزل|السكن), اين ~ (تقع|الشقة|البيت|المنزل|السكن)`,
      },
      {
        en: "gps pin link maps full street number postcode",
        fr: "complete rue numero postale gps lien",
        es: "completa calle numero gps enlace postal",
        pt: "completa rua numero gps link postal",
        ar: "كامل الكامل شارع رقم رابط",
      },
    ),
  ],
  [
    "parking",
    new Lexeme(
      {
        en: "parking, park, parked, garage, car park, where ~ (car|vehicle), by car",
        fr: "parking*, garer, stationner, stationnement, garage, place* de (parking|stationnement), en voiture",
        es: "aparcar, aparcamiento, parking, estacionar, estacionamiento, garaje, plaza de (garaje|parking|aparcamiento), en coche, parquear, parqueadero",
        pt: "estacionar, estacionamento, garagem, lugar de (garagem|estacionamento), de carro, parking",
        ar: "موقف*, مواقف, باركينج, باركنج, كراج, جراج, نركن, اركن, بالسيارة",
      },
      {
        en: "car rental rented rent hire space spaces spot spots leave drive driving vehicle nearby near close around street somewhere",
        fr: "voiture louee laisser place places proximite pres proche rue",
        es: "coche alquiler alquilado dejar plaza cerca calle carro sitio",
        pt: "carro alugado deixar lugar perto rua",
        ar: "السيارة سيارتنا سيارتي سيارات سيارة قريب قريبة مكان لركن ركن ايقاف نوقف اوقف",
      },
    ),
  ],
  [
    "heating",
    new Lexeme(
      {
        en: "heating, heater*, heat, radiator*, thermostat, boiler, hot water",
        fr: "chauffage, chauffer, radiateur*, thermostat, chaudiere, chauffe eau, eau chaude",
        es: "calefaccion, radiador*, termostato, caldera, agua caliente, calentador",
        pt: "aquecimento, aquecedor*, radiador*, termostato, caldeira, esquentador, agua quente",
        ar: "تدفئة, التدفئة, مدفاة, سخان, ماء ساخن, الماء الساخن, ماء حار",
      },
      {
        en: "work works turn switch on operate set",
        fr: "fonctionne marche allumer allume mettre regler",
        es: "funciona encender enciende poner",
        pt: "funciona ligar liga por",
        ar: "تعمل يعمل نشغل تشغيل",
      },
    ),
  ],
  [
    "leaving",
    new Lexeme(
      {
        en: `(check out|checkout|departure) (instruction*|info|information|detail*|process|procedure), (what|anything) ~ (before|when|at) ~ (leaving|leave|check out|checkout|departure|checking out), (where|how) ~ (leave|put|return|drop|give back|hand back) ~ (key|keys), how ~ (check out|checkout)`,
        fr: `(instruction*|consigne*|procedure|modalite*) ~ (depart|check out|checkout|sortie), (que|quoi|qu|comment|chose) ~ (avant de partir|au depart|avant le depart|en partant|avant notre depart), (ou|comment) ~ (laisser|laisse|laissons|rendre|deposer|remettre) ~ (cle|cles), comment se (passe|deroule) (le depart|le check out|la sortie)`,
        es: `(instruccion*|indicacion*) ~ (salida|check out|checkout), que ~ (antes de salir|antes de irnos|al salir|al irnos), (donde|como) ~ (dejar|dejamos|devolver|devolvemos|entregar) ~ (llave|llaves), como ~ (check out|checkout|salida)`,
        pt: `(instrucoes|indicacoes) ~ (saida|check out|checkout), que ~ (antes de sair|ao sair|na saida), (onde|como) ~ (deixar|deixamos|devolver|devolvemos|entregar) ~ (chave|chaves), como ~ (check out|checkout|saida)`,
        ar: `(تعليمات|اجراءات) ~ (المغادرة|الخروج), (اين|كيف) ~ (نترك|نسلم|نضع|تسليم) ~ (المفتاح|المفاتيح), ماذا ~ (قبل المغادرة|قبل الخروج|عند المغادرة)`,
      },
      {
        en: "special work works",
        fr: "special fonctionne",
        es: "funciona especial",
        pt: "funciona especial",
        ar: "نفعل",
      },
    ),
  ],
  [
    "house_rules",
    new Lexeme(
      {
        en: "house rules, rules",
        fr: "reglement, regles",
        es: "normas, reglas",
        pt: "regras",
        ar: "قواعد, قوانين",
      },
      { en: "house", fr: "interieur vie", es: "casa", pt: "casa", ar: "المنزل" },
    ),
  ],
  [
    "local_tips",
    new Lexeme(
      {
        en: "(recommend|recommends|recommendation*|suggest|suggestion*|tips), (things|what) to (do|see), (places|somewhere) to (eat|see|go), what ~ (see|do) ~ (area|around|nearby|city|town|neighbourhood|neighborhood)",
        fr: "recommand*, conseil*, conseiller, conseillez, (choses|que|quoi) (a )?(faire|voir), bonnes adresses, bons plans",
        es: "recomienda*, recomendar*, recomendacion*, consejos, que (hacer|ver)",
        pt: "recomenda*, dicas, sugestoes, que (fazer|ver)",
        ar: "تنصح*, تقترح*, نصائح, اماكن",
      },
      {
        en: "area around nearby near close city town neighbourhood neighborhood local places place best favourite favorite eat walking",
        fr: "quartier autour proche pres environs coin ville meilleur meilleurs bon bons bonne bonnes adresse adresses",
        es: "zona cerca alrededor barrio ciudad mejor mejores bueno buenos sitio sitios comer",
        pt: "zona perto redor bairro cidade melhor melhores bom bons sitio sitios comer",
        ar: "قريب قريبة المنطقة حول المدينة افضل احسن",
      },
    ),
  ],
  [
    "stay",
    new Lexeme(
      {
        en: "(booking|reservation) (is |all |still |now )?(confirmed|ok|okay|valid), confirm ~ (booking|reservation|dates), (is|are) ~ (booking|reservation|booked) ~ confirmed",
        fr: "reservation ~ (confirmee|validee|bien prise|enregistree|ok), confirme* ~ (reservation|dates)",
        es: "reserva ~ (confirmada|ok), confirma* ~ (reserva|fechas)",
        pt: "reserva ~ (confirmada|ok), confirma* ~ (reserva|datas)",
        ar: "(الحجز|حجزي|حجزنا) ~ (مؤكد|تاكد), (تاكيد|تؤكد|تاكدوا) ~ (الحجز|حجزي|حجزنا)",
      },
      { en: "all", fr: "bien", es: "todo", pt: "tudo", ar: "" },
    ),
  ],
];

type SubjectTopic = Extract<AutopilotTopic, "amenities" | "house_rules" | "local_tips" | "leaving">;

interface SubjectEntry {
  topic: SubjectTopic;
  /** What the guest calls it. */
  words: Lexeme;
  /** Other words for it in a guide: "the tavern on the corner" is a place to eat. */
  said?: Lexeme;
  /** A narrower way to find it in the listing's amenities. */
  listed?: Lexeme;
  /** Subjects that share a word with this one and lose to it. */
  hides?: readonly AutopilotSubject[];
}

/** The things guests ask about, and which part of the guide they belong to. */
export const SUBJECTS: Readonly<Record<AutopilotSubject, SubjectEntry>> = {
  pets: {
    topic: "house_rules",
    words: new Lexeme(
      {
        en: "pet, pets, dog, dogs, cat, cats, puppy, animal, animals",
        fr: "chien*, chat, chats, animal, animaux",
        es: "mascota*, perro*, perrito*, gato*, animal*",
        pt: "animal, animais, cao, caes, cachorro*, gato*",
        ar: "حيوان, حيوانات, كلب, كلاب, كلبنا, قطة, قطط",
      },
      {
        en: "allowed allow accept accepted welcome bring bringing small little friendly take",
        fr: "accepte acceptes acceptez autorise autorises admis compagnie petit amener emmener",
        es: "admiten aceptan acepta permiten permitidas permite llevar traer pequeno domesticos",
        pt: "aceitam aceita permitem permitidos permite levar trazer pequeno estimacao",
        ar: "مسموح تسمحون اليفة الاليفة احضار صغير صغيرة",
      },
    ),
  },
  smoking: {
    topic: "house_rules",
    words: new Lexeme(
      {
        en: "smoke, smoking, smoker*, cigarette*, vape, vaping",
        fr: "fumer, fumeur*, cigarette*",
        es: "fumar, fumador*, cigarro*, cigarrillo*",
        pt: "fumar, fumador*, fumante*, cigarro*",
        ar: "تدخين, ندخن, ادخن, سجائر",
      },
      {
        en: "allowed allow inside permitted",
        fr: "autorise permis interieur",
        es: "permitido permite dentro",
        pt: "permitido permite dentro",
        ar: "مسموح داخل",
      },
    ),
  },
  parties: {
    topic: "house_rules",
    words: new Lexeme(
      {
        en: "party, parties",
        fr: "fete, fetes, soiree, soirees",
        es: "fiesta*",
        pt: "festa*",
        ar: "حفلة, حفلات",
      },
      {
        en: "allowed allow throw organise organize small birthday host",
        fr: "autorise autorisees permis organiser petite anniversaire",
        es: "permitidas permiten permite organizar pequena cumpleanos",
        pt: "permitidas permitem permite organizar pequena aniversario",
        ar: "مسموح تنظيم صغيرة",
      },
    ),
  },
  noise: {
    topic: "house_rules",
    words: new Lexeme(
      {
        en: "quiet (hours|time), noise (rules|restrictions), (play|listen to) music",
        fr: "heures (calmes|de silence), horaires de silence, (mettre|ecouter) de la musique",
        es: "horas de silencio, horario de silencio, poner musica",
        pt: "horas de silencio, horario de silencio, por musica, ouvir musica",
        ar: "ساعات الهدوء, موسيقى",
      },
      { en: "music", fr: "musique", es: "musica", pt: "musica" },
    ),
    said: person(
      "quiet, noise, music, loud",
      "calme, bruit, musique, silence",
      "silencio, ruido, musica",
      "silencio, barulho, ruido, musica",
      "هدوء, ضوضاء, موسيقى",
    ),
  },
  visitors: {
    topic: "house_rules",
    words: new Lexeme(
      {
        en: "visitor, visitors",
        fr: "visiteur, visiteurs",
        es: "visitantes",
        pt: "visitantes",
        ar: "زوار, زائر",
      },
      {
        en: "allowed allow",
        fr: "autorises acceptes",
        es: "permiten permitidos",
        pt: "permitem permitidos",
        ar: "مسموح استقبال",
      },
    ),
  },
  children: {
    topic: "house_rules",
    words: new Lexeme({
      en: "(child|kid|family|baby) friendly, (suitable|safe|ok|okay) for ~ (kids|children|babies|baby|toddler*), (kids|children|babies) (allowed|welcome)",
      fr: "(adapte*|convient|securise*) ~ (enfant*|bebe*), enfants (acceptes|bienvenus|admis)",
      es: "(apto|apta|adecuado|adecuada|seguro) ~ (nino*|bebe*), (admiten|aceptan) nino*",
      pt: "(adequado|adequada|apropriado|seguro) ~ (crianca*|bebe*), (aceitam|permitem) crianca*",
      ar: "(مناسب*|امن*) ~ (اطفال|للاطفال|الاطفال)",
    }),
  },
  towels: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "towel, towels",
        fr: "serviette, serviettes",
        es: "toalla*",
        pt: "toalha*",
        ar: "مناشف, منشفة, فوط",
      },
      {
        en: "bring provided included supplied bath beach",
        fr: "apporter fournies inclus incluses comprises bain toilette",
        es: "llevar traer incluidas incluyen bano",
        pt: "levar trazer incluidas incluem banho",
        ar: "نحضر احضار متوفرة",
      },
    ),
  },
  sheets: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "sheets, bed sheets, linen, linens, bed linen, bedding",
        fr: "draps, linge de lit",
        es: "sabanas, ropa de cama",
        pt: "lencois, roupa de cama",
        ar: "شراشف, ملاءات, مفارش",
      },
      {
        en: "bring provided included supplied bed",
        fr: "apporter fournis inclus compris lit",
        es: "llevar traer incluidas incluyen",
        pt: "levar trazer incluidos incluem",
        ar: "نحضر احضار متوفرة السرير",
      },
    ),
  },
  pillows: {
    topic: "amenities",
    words: person(
      "pillow, pillows",
      "oreiller, oreillers",
      "almohada, almohadas",
      "almofada, almofadas",
      "وسائد, مخدات, مخدة",
    ),
  },
  blankets: {
    topic: "amenities",
    words: person(
      "blanket, blankets, duvet, duvets",
      "couverture, couvertures, couette, couettes",
      "manta, mantas, edredon",
      "cobertor, cobertores, edredao",
      "بطانية, بطانيات, لحاف",
    ),
  },
  shampoo: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "shampoo",
        fr: "shampooing, shampoing",
        es: "champu",
        pt: "champo, shampoo",
        ar: "شامبو",
      },
      {
        en: "bring provided included supplied",
        fr: "apporter fourni inclus",
        es: "llevar traer incluido",
        pt: "levar trazer incluido",
        ar: "نحضر احضار",
      },
    ),
  },
  soap: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "soap, shower gel, body wash",
        fr: "savon, gel douche",
        es: "jabon, gel, gel de ducha",
        pt: "sabonete, sabao, gel de banho, gel",
        ar: "صابون",
      },
      {
        en: "bring provided included supplied shower",
        fr: "apporter fourni inclus",
        es: "llevar traer incluido ducha",
        pt: "levar trazer incluido banho",
        ar: "نحضر احضار",
      },
    ),
  },
  toilet_paper: {
    topic: "amenities",
    words: person(
      "toilet paper, toilet roll",
      "papier toilette",
      "papel higienico",
      "papel higienico",
      "ورق حمام, ورق الحمام, ورق تواليت",
    ),
  },
  hairdryer: {
    topic: "amenities",
    hides: ["dryer"],
    words: new Lexeme({
      en: "hairdryer, hair dryer, hairdrier, hair drier, blow dryer",
      fr: "seche cheveux, seche cheveu",
      es: "secador, secador de pelo",
      pt: "secador, secador de cabelo",
      ar: "مجفف الشعر, مجفف شعر, سيشوار, استشوار",
    }),
  },
  iron: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "iron, ironing board",
        fr: "fer a repasser, planche a repasser, repasser",
        es: "plancha, tabla de planchar, planchar",
        pt: "ferro de engomar, ferro de passar, tabua de passar, tabua de engomar",
        ar: "مكواة, مكوى",
      },
      {
        en: "ironing board clothes",
        fr: "fer planche",
        es: "tabla ropa",
        pt: "ferro tabua roupa",
        ar: "",
      },
    ),
  },
  dishwasher: {
    topic: "amenities",
    hides: ["washing_machine", "kitchen", "cookware"],
    words: new Lexeme(
      {
        en: "dishwasher",
        fr: "lave vaisselle",
        es: "lavavajillas, lavaplatos",
        pt: "maquina de lavar loica, maquina de lavar louca, maquina de lavar a loica, maquina de lavar a louca, lava loica, lava louca, lava loucas",
        ar: "غسالة الصحون, غسالة صحون, جلاية",
      },
      { en: "work works", fr: "fonctionne marche", es: "funciona", pt: "funciona", ar: "تعمل" },
    ),
  },
  washing_machine: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "washing machine, washer, laundry, wash (clothes|our clothes|my clothes|some clothes)",
        fr: "machine a laver, lave linge, laver ~ linge, lessive",
        es: "lavadora, lavar ~ ropa",
        pt: "maquina de lavar, lavar ~ roupa",
        ar: "غسالة, الغسيل, نغسل",
      },
      {
        en: "work works clothes do detergent",
        fr: "fonctionne marche linge",
        es: "funciona ropa detergente",
        pt: "funciona roupa detergente",
        ar: "تعمل الملابس",
      },
    ),
  },
  dryer: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "tumble dryer, clothes dryer, dryer, drier, drying rack, clothes horse, dry (clothes|our clothes)",
        fr: "seche linge, etendoir, etendre le linge",
        es: "secadora, tendedero",
        pt: "secadora, maquina de secar, estendal",
        ar: "نشافة, مجفف الملابس, منشر",
      },
      { en: "work works", fr: "fonctionne", es: "funciona", pt: "funciona roupa", ar: "" },
    ),
  },
  breakfast: {
    topic: "amenities",
    hides: ["coffee", "restaurants"],
    words: new Lexeme(
      {
        en: "breakfast",
        fr: "petit dejeuner, petit dej, petits dejeuners",
        es: "desayuno",
        pt: "pequeno almoco, cafe da manha",
        ar: "فطور, الافطار, افطار",
      },
      {
        en: "included served",
        fr: "inclus compris servi",
        es: "incluido incluye",
        pt: "incluido inclui",
        ar: "يشمل مشمول",
      },
    ),
  },
  coffee: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "coffee, coffee machine, coffee maker, nespresso, espresso machine",
        fr: "cafe, cafetiere, machine a cafe, nespresso",
        es: "cafe, cafetera, nespresso, maquina de cafe",
        pt: "cafe, cafeteira, maquina de cafe, nespresso",
        ar: "قهوة, ماكينة القهوة, ماكينة قهوة, الة القهوة",
      },
      {
        en: "machine maker capsules pods type kind make",
        fr: "machine capsules dosettes type",
        es: "maquina capsulas tipo",
        pt: "maquina capsulas tipo",
        ar: "كبسولات",
      },
    ),
    // "Coffee" on a listing is a jar of it
    listed: person(
      "coffee (machine|maker), nespresso, espresso machine",
      "cafetiere, machine a cafe, nespresso",
      "cafetera, maquina de cafe, nespresso",
      "cafeteira, maquina de cafe, nespresso",
      "(ماكينة|الة) القهوة",
    ),
  },
  kettle: {
    topic: "amenities",
    words: new Lexeme({
      en: "kettle",
      fr: "bouilloire",
      es: "hervidor",
      pt: "chaleira, jarro eletrico",
      ar: "غلاية",
    }),
  },
  oven: {
    topic: "amenities",
    hides: ["kitchen"],
    words: new Lexeme(
      { en: "oven", fr: "four", es: "horno", pt: "forno", ar: "فرن" },
      {
        en: "turn switch on",
        fr: "allumer",
        es: "encender",
        pt: "ligar",
        ar: "تشغيل",
      },
    ),
  },
  hob: {
    topic: "amenities",
    hides: ["kitchen"],
    words: new Lexeme(
      {
        en: "stove, hob, cooker, induction, cooktop",
        fr: "plaques, plaque, cuisiniere, induction, gaziniere",
        es: "vitroceramica, induccion, fogones, placa",
        pt: "fogao, placa, inducao",
        ar: "موقد",
      },
      { en: "turn switch on", fr: "allumer", es: "encender", pt: "ligar", ar: "تشغيل" },
    ),
  },
  microwave: {
    topic: "amenities",
    words: new Lexeme({
      en: "microwave",
      fr: "micro onde, micro ondes",
      es: "microondas",
      pt: "micro ondas, microondas",
      ar: "ميكروويف, مايكروويف",
    }),
  },
  fridge: {
    topic: "amenities",
    words: person(
      "fridge, refrigerator",
      "frigo, refrigerateur",
      "nevera, frigorifico, refrigerador",
      "frigorifico, geladeira",
      "ثلاجة, براد",
    ),
  },
  freezer: {
    topic: "amenities",
    words: person("freezer", "congelateur", "congelador", "congelador, arca", "فريزر, مجمد"),
  },
  cookware: {
    topic: "amenities",
    hides: ["kitchen"],
    words: person(
      "cutlery, utensils, pans, pots, plates, cooking equipment",
      "ustensiles, vaisselle, couverts, casseroles, poeles",
      "utensilios, vajilla, cubiertos, sartenes, ollas",
      "utensilios, loica, louca, talheres, panelas, tachos",
      "اواني, صحون, ادوات المطبخ",
    ),
  },
  kitchen: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "kitchen, cook, cooking",
        fr: "cuisine, cuisiner",
        es: "cocina, cocinar",
        pt: "cozinha, cozinhar",
        ar: "مطبخ, نطبخ, الطبخ",
      },
      { en: "equipped", fr: "equipee", es: "equipada", pt: "equipada", ar: "مجهز" },
    ),
  },
  air_conditioning: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "air conditioning, air con, aircon, ac, a c, air conditioner, air conditioned",
        fr: "climatisation, clim, climatiseur, climatise, climatisee",
        es: "aire acondicionado",
        pt: "ar condicionado",
        ar: "مكيف, تكييف, مكيفات, مكيف هواء, تكييف هواء",
      },
      {
        en: "work works turn switch on",
        fr: "fonctionne marche allumer mettre",
        es: "funciona encender poner",
        pt: "funciona ligar",
        ar: "يعمل نشغل تشغيل هواء",
      },
    ),
  },
  netflix: {
    topic: "amenities",
    hides: ["tv"],
    words: new Lexeme(
      { en: "netflix", fr: "netflix", es: "netflix", pt: "netflix", ar: "نتفليكس" },
      {
        en: "tv television",
        fr: "tele television tv",
        es: "tele television tv",
        pt: "televisao tv",
        ar: "تلفاز تلفزيون",
      },
    ),
  },
  tv: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "tv, television, smart tv",
        fr: "tele, television, tv",
        es: "tele, television, tv",
        pt: "televisao, tv",
        ar: "تلفاز, تلفزيون",
      },
      { en: "turn switch on", fr: "allumer", es: "encender", pt: "ligar", ar: "نشغل تشغيل" },
    ),
  },
  crib: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "cot, crib, baby bed, travel cot, baby cot",
        fr: "lit bebe, lit parapluie, berceau, lit pour bebe",
        es: "cuna",
        pt: "berco, cama de bebe",
        ar: "سرير اطفال, سرير طفل, سرير رضيع, مهد",
      },
      { en: "travel bed", fr: "lit", es: "viaje", pt: "cama", ar: "سرير" },
    ),
  },
  high_chair: {
    topic: "amenities",
    words: new Lexeme({
      en: "high chair, highchair, high chairs",
      fr: "chaise haute",
      es: "trona, silla alta",
      pt: "cadeira alta, cadeira de bebe, cadeira de refeicao",
      ar: "كرسي اطفال, كرسي طعام, كرسي طفل",
    }),
  },
  pool: {
    topic: "amenities",
    words: new Lexeme({
      en: "pool, swimming pool",
      fr: "piscine",
      es: "piscina, alberca",
      pt: "piscina",
      ar: "مسبح, حمام سباحة, حمام السباحة",
    }),
  },
  gym: {
    topic: "amenities",
    words: new Lexeme({
      en: "gym, fitness room",
      fr: "salle de sport, gym",
      es: "gimnasio",
      pt: "ginasio, academia",
      ar: "جيم, صالة رياضية, نادي رياضي",
    }),
  },
  lift: {
    topic: "amenities",
    words: new Lexeme({
      en: "lift, elevator",
      fr: "ascenseur",
      es: "ascensor, elevador",
      pt: "elevador",
      ar: "مصعد, اسانسير",
    }),
  },
  balcony: {
    topic: "amenities",
    words: new Lexeme({
      en: "balcony, terrace, patio",
      fr: "balcon, terrasse",
      es: "balcon, terraza",
      pt: "varanda, terraco",
      ar: "شرفة, بلكونة, تراس",
    }),
  },
  garden: {
    topic: "amenities",
    words: new Lexeme({
      en: "garden, backyard",
      fr: "jardin",
      es: "jardin",
      pt: "jardim, quintal",
      ar: "حديقة",
    }),
  },
  barbecue: {
    topic: "amenities",
    words: new Lexeme({
      en: "bbq, barbecue, barbeque, grill",
      fr: "barbecue, bbq",
      es: "barbacoa, parrilla",
      pt: "churrasqueira, barbecue, grelhador",
      ar: "شواء, باربيكيو, مشواة",
    }),
  },
  workspace: {
    topic: "amenities",
    words: new Lexeme(
      {
        en: "desk, workspace, work space, work from",
        fr: "bureau, teletravail, teletravailler, espace de travail",
        es: "escritorio, teletrabajo, teletrabajar, espacio de trabajo",
        pt: "secretaria, escrivaninha, teletrabalho, espaco de trabalho",
        ar: "مكتب, طاولة عمل",
      },
      { en: "work", fr: "travailler", es: "trabajar", pt: "trabalhar", ar: "للعمل" },
    ),
  },
  fireplace: {
    topic: "amenities",
    words: new Lexeme({
      en: "fireplace, fire place, wood stove",
      fr: "cheminee, poele a bois",
      es: "chimenea",
      pt: "lareira",
      ar: "مدفاة حطب",
    }),
  },
  restaurants: {
    topic: "local_tips",
    words: new Lexeme(
      {
        en: "restaurant, restaurants, dinner, lunch, places to eat, somewhere to eat, place to eat",
        fr: "restaurant, restaurants, resto, restos, manger, diner, dejeuner",
        es: "restaurante, restaurantes, comer, cenar, cena",
        pt: "restaurante, restaurantes, comer, jantar, almocar",
        ar: "مطعم, بمطعم, مطاعم, بمطاعم, ناكل, نتعشى, عشاء, غداء",
      },
      {
        en: "eat food out tonight evening",
        fr: "soir",
        es: "comida noche",
        pt: "comida noite",
        ar: "طعام الليلة",
      },
    ),
    said: person(
      "tavern, bistro, pizzeria, eat, food, meal",
      "bistro, brasserie, pizzeria",
      "taberna, tapas, pizzeria",
      "tasca, taberna, pizzaria, petiscos",
      "مقهى, طعام",
    ),
  },
  bars: {
    topic: "local_tips",
    words: person("bar, bars, pub, pubs", "bar, bars", "bar, bares", "bar, bares", "بار"),
  },
  supermarket: {
    topic: "local_tips",
    words: new Lexeme(
      {
        en: "supermarket, supermarkets, grocery, groceries, grocery store, minimarket",
        fr: "supermarche, supermarches, faire les courses, faire des courses, epicerie",
        es: "supermercado, supermercados, hacer la compra",
        pt: "supermercado, supermercados, fazer compras, mercearia",
        ar: "سوبر ماركت, سوبرماركت, بقالة",
      },
      {
        en: "store shop buy",
        fr: "courses acheter",
        es: "compra comprar",
        pt: "compras comprar",
        ar: "",
      },
    ),
    said: person(
      "shop, corner shop, market, store",
      "marche, magasin, courses",
      "mercado, tienda",
      "mercado, loja, minimercado",
      "محل, سوق",
    ),
  },
  bakery: {
    topic: "local_tips",
    words: person(
      "bakery, bakeries",
      "boulangerie, boulangeries",
      "panaderia, panaderias",
      "padaria, padarias, pastelaria",
      "مخبز",
    ),
  },
  beach: {
    topic: "local_tips",
    words: new Lexeme({
      en: "beach, beaches",
      fr: "plage, plages",
      es: "playa, playas",
      pt: "praia, praias",
      ar: "شاطئ, شواطئ, الشاطئ, البحر",
    }),
  },
  airport: {
    topic: "local_tips",
    words: new Lexeme(
      { en: "airport", fr: "aeroport", es: "aeropuerto", pt: "aeroporto", ar: "مطار, المطار" },
      {
        en: "best way take reach there",
        fr: "meilleur moyen",
        es: "mejor manera forma ir",
        pt: "melhor maneira forma ir",
        ar: "طريقة افضل",
      },
    ),
  },
  metro: {
    topic: "local_tips",
    words: new Lexeme(
      { en: "metro, subway, underground", fr: "metro", es: "metro", pt: "metro", ar: "مترو" },
      {
        en: "station stop line",
        fr: "station ligne",
        es: "estacion parada linea",
        pt: "estacao linha",
        ar: "محطة",
      },
    ),
  },
  bus: {
    topic: "local_tips",
    words: new Lexeme(
      {
        en: "bus, buses",
        fr: "bus",
        es: "autobus, autobuses, bus",
        pt: "autocarro, autocarros, onibus",
        ar: "حافلة, باص",
      },
      {
        en: "stop line goes",
        fr: "arret ligne",
        es: "parada linea",
        pt: "paragem linha",
        ar: "محطة",
      },
    ),
  },
  train: {
    topic: "local_tips",
    words: new Lexeme(
      {
        en: "train, trains, train station",
        fr: "train, trains, gare",
        es: "tren, trenes",
        pt: "comboio, comboios, trem",
        ar: "قطار",
      },
      { en: "station goes", fr: "", es: "estacion", pt: "estacao", ar: "محطة" },
    ),
  },
  tram: {
    topic: "local_tips",
    words: new Lexeme(
      { en: "tram, trams", fr: "tram, tramway", es: "tranvia", pt: "eletrico, bonde", ar: "ترام" },
      {
        en: "stop line goes",
        fr: "arret ligne",
        es: "parada linea",
        pt: "paragem linha",
        ar: "محطة",
      },
    ),
  },
  public_transport: {
    topic: "local_tips",
    words: person(
      "public transport, public transportation",
      "transports, transports en commun, transport en commun",
      "transporte publico",
      "transportes publicos, transporte publico, transportes",
      "مواصلات, المواصلات, النقل العام",
    ),
    said: person(
      "metro, subway, bus, buses, train, tram",
      "metro, bus, train, tram, tramway",
      "metro, autobus, bus, tren, tranvia",
      "metro, autocarro, comboio, eletrico",
      "مترو, حافلة, باص, قطار",
    ),
  },
  pharmacy: {
    topic: "local_tips",
    words: new Lexeme({
      en: "pharmacy, chemist",
      fr: "pharmacie",
      es: "farmacia",
      pt: "farmacia",
      ar: "صيدلية",
    }),
  },
  museums: {
    topic: "local_tips",
    words: person(
      "museum, museums",
      "musee, musees",
      "museo, museos",
      "museu, museus",
      "متحف, متاحف",
    ),
  },
  bins: {
    topic: "leaving",
    words: new Lexeme(
      {
        en: "rubbish, trash, garbage, bin, bins, recycling",
        fr: "poubelle, poubelles, dechets, ordures, recyclage",
        es: "basura, contenedor, contenedores, reciclaje, reciclar",
        pt: "lixo, contentor, contentores, reciclagem, ecoponto",
        ar: "قمامة, القمامة, زبالة, الزبالة, نفايات",
      },
      {
        en: "take put throw out go leave",
        fr: "jeter mettre sortir deposer",
        es: "tirar tira tiramos dejar dejamos poner sacar",
        pt: "deitar deixar por levar",
        ar: "نرمي نضع رمي",
      },
    ),
  },
};

/** What is asked of the answer: a yes, a price, a distance. */
/** The words that make a yes-or-no question, which the sentence may then contain. */
export const EXISTS_WORDS = new Lexeme({
  en: "included, provided, available, supplied, equipped, allowed, permitted, offer, supply, have, there, accept",
  fr: "inclus*, fourni*, disponible*, compris*, dispose*, equipe*",
  es: "incluid*, incluye*, disponible*, dispone*, tiene*",
  pt: "incluid*, inclui*, disponive*, dispoe*, existe*",
  ar: "متوفر*, متاح*, يوجد, توجد, هناك",
});
export const COST = new Lexeme({
  en: "free, how much, cost, costs, price*, pay, paid, paying, charge*, fee, fees, extra charge",
  fr: "gratuit*, combien, cout*, coute*, prix, payant*, payer, tarif*",
  es: "gratis, gratuito, gratuita, cuanto cuesta, cuanto, cuesta*, precio*, pagar, de pago",
  pt: "gratis, gratuito, gratuita, quanto custa, quanto, custa*, preco*, pagar, pago, paga",
  ar: "مجاني*, مجانا, بكم, سعر, تكلفة, رسوم, ندفع, كم",
});
/** What a price can be asked for without the sentence before it: the stay itself. */
export const THE_STAY = new Lexeme({
  en: "night, nights, week, weekend, month, stay, flat, apartment, house, room, place, villa, studio, person, people, guest, guests, adult, adults, child, children",
  fr: "nuit*, semaine, week end, weekend, mois, sejour, logement, appartement, appart, maison, chambre, villa, studio, personne*, adulte*, enfant*",
  es: "noche*, semana, fin de semana, mes, estancia, piso, apartamento, casa, habitacion, villa, estudio, persona*, adulto*, nino*",
  pt: "noite*, semana, fim de semana, mes, estadia, estada, apartamento, casa, quarto, moradia, estudio, pessoa*, adulto*, crianca*",
  ar: "ليلة, ليالي, اسبوع, شهر, اقامة, شقة, بيت, منزل, غرفة, شخص, اشخاص, طفل, اطفال",
});
export const DISTANCE = new Lexeme({
  en: "how (far|close|near|long), (within )?walking distance, distance, far",
  fr: "(a )?quelle distance, loin, distance, combien de temps",
  es: "(a )?que distancia, lejos, distancia, cuanto se tarda, cuanto tiempo",
  pt: "(a )?que distancia, longe, distancia, quanto tempo",
  ar: "كم تبعد, كم يبعد, بعيد*, المسافة",
});
/** "What time does the pool close?" wants a clock time in the answer. */
export const WHEN = new Lexeme({
  en: "what time, until when, opening (hours|times)",
  fr: "quelle heure, quelles heures, jusqu a quand, horaire*",
  es: "que hora, que horas, hasta cuando, horario*",
  pt: "que horas, que hora, ate quando, horario*",
  ar: "اي ساعة, اي وقت, حتى متى, مواعيد, اوقات",
});
/** "Where", "which": a yes would not answer it. */
export const OPEN_QUESTION = new Lexeme({
  en: "where, how, what, which, whats, wheres",
  fr: "ou, comment, quel, quelle, quels, quelles",
  es: "donde, como, cual, cuales, que",
  pt: "onde, como, qual, quais, que",
  ar: "اين, كيف, ما, ماهو, ماهي, وين",
});
/** Asking for instructions, and the words instructions are made of. */
export const HOW = new Lexeme({
  en: "how ~ (use|work|works|turn|switch|operate|start|open), (does|do|is|are) ~ (work|works|working)",
  fr: "comment ~ (fonctionne|fonctionnent|marche|marchent|allumer|utiliser|ouvrir|mettre), (fonctionne|marche)",
  es: "como ~ (funciona|funcionan|enciende|encender|usar|usa|abre|abrir|pone|poner), funciona",
  pt: "como ~ (funciona|funcionam|liga|ligar|usar|usa|abre|abrir), funciona",
  ar: "كيف ~ (يعمل|تعمل|نشغل|تشغيل|استخدام|نستخدم|نفتح), (يعمل|تعمل)",
});
export const HOW_WORDS = person(
  "how use work works working turn switch operate start open on",
  "comment fonctionne fonctionnent marche marchent allumer utiliser ouvrir mettre",
  "como funciona funcionan enciende encender usar usa abre abrir pone poner",
  "como funciona funcionam liga ligar usar usa abre abrir",
  "كيف يعمل تعمل نشغل تشغيل استخدام نستخدم نفتح",
);
export const INSTRUCTIONS = new Lexeme({
  en: "press*, turn*, push*, use, select*, set, switch*, program*, button*, remote, plug*, hold, put, takes, open*, start*, pull*, choose, wait*, insert*, key",
  fr: "appuy*, tourn*, pouss*, utilis*, selectionn*, regl*, programme*, bouton*, telecommande, branch*, mettez, mettre, ouvr*, tirez, choisi*, attend*, inser*",
  es: "puls*, gir*, empuj*, usa*, seleccion*, programa*, boton*, mando, enchuf*, pon*, abr*, tir*, elig*, esper*, inser*, enciend*",
  pt: "carreg*, prem*, gir*, rod*, empurr*, us*, selecion*, programa*, bota*, comando, lig*, ponha, coloqu*, abr*, pux*, escolh*, esper*, inser*",
  ar: "اضغط*, ادر, استخدم*, اختر, زر, جهاز التحكم, ضع, افتح, شغل, انتظر",
});
/** Asking for the Wi-Fi itself, not whether there is any. */
export const WIFI_DETAILS = person(
  "password, code, name, network, login, details, called, connect, connecting",
  "passe, code, nom, reseau, connecter",
  "contrasena, clave, codigo, nombre, red, conectar*",
  "senha, palavra passe, password, codigo, nome, rede, ligar, conectar",
  "كلمة, رمز, كود, اسم, باسورد, الرقم",
);
/** Where keys and codes live: an answer about them has to name them. */
export const KEY_PLACES = person(
  "gate, lockbox, safe, garage, keypad, box, intercom, barrier, reception, concierge",
  "portail, boite, coffre, garage, barriere, interphone, digicode, gardien, gardienne, reception",
  "caja, garaje, barrera, cofre, portero, conserje, recepcion",
  "portao, cofre, caixa, garagem, barreira, porteiro, rececao",
  "الصندوق, البوابة, الكراج, الحارس, البواب",
);
/** The same for a code: the one of the building is not the one of the flat. */
export const CODE_PLACES = person(
  "gate, lockbox, building, safe, garage, keypad, box, intercom, barrier",
  "portail, immeuble, boite, coffre, garage, barriere, interphone, residence",
  "portal, edificio, caja, garaje, barrera, cofre",
  "portao, predio, edificio, cofre, caixa, garagem, barreira",
  "المبنى, العمارة, الصندوق, البوابة, الكراج",
);
/** "Is that ok?": turns the sentence before it into the question. */
export const TAG = new Lexeme({
  en: "(is|would|will) (that|this|it) (be )?(ok|okay|possible|alright|fine|allowed|a problem|work|work for you|right|correct), (that|this) (ok|okay|possible|alright|fine), ok, okay, right, possible",
  fr: "(est ce|c est|ce serait|cela est|serait ce) (que c est )?(possible|ok|bon|bien|un probleme), (ca|cela) (vous |te )?(va|convient|irait), possible, ok, d accord",
  es: "(es|seria|esta) (posible|bien|ok|correcto), (hay|es un|algun) problema, vale, posible, ok",
  pt: "(e|seria|esta) (possivel|bem|ok|certo), (ha|e um|algum) problema, pode ser, possivel, ok",
  ar: "(هل )?(هذا |ذلك )?(ممكن|مناسب)",
});
/** Coming by car is asking about parking, however it is put. */
export const BY_CAR = new Lexeme({
  en: "by car, (rental|rented|rent|hire) (a )?car, with (a|our|my) car",
  fr: "en voiture, voiture de location, avec (une|notre|ma) voiture",
  es: "en coche, coche de alquiler, con (el|un|nuestro|mi) coche",
  pt: "de carro, carro alugado, com (o|um|nosso) carro",
  ar: "بالسيارة, سيارة مستاجرة",
});
/** "The pool was great" says thank you; "a pool would be great" does not. */
export const PRAISE = new Lexeme({
  en: "great, nice, lovely, perfect, beautiful, amazing, wonderful, excellent, fantastic, love, loved, enjoyed, comfortable, super, awesome",
  fr: "super, parfait, parfaite, genial, geniale, magnifique, superbe, excellent, excellente, adore, aime, belle, beau, top, agreable",
  es: "genial, perfecto, perfecta, precioso, preciosa, bonito, bonita, estupendo, estupenda, encanta, encanto, maravilloso, maravillosa, excelente",
  pt: "otimo, otima, perfeito, perfeita, lindo, linda, bonito, bonita, maravilhoso, maravilhosa, excelente, adoramos, gostamos",
  ar: "رائع*, جميل*, ممتاز*, اعجبنا, احببنا",
});
/** Wishes and conditions: praise in one of these is not praise yet. */
export const WISH = new Lexeme({
  en: "would, could, if, need, needed, want, wanted, wish, but, should",
  fr: "serait, si, besoin, faudrait, faut, mais, voudrions, voudrais, veux, voulons, aimerions, aimerais, souhait*",
  es: "seria, si, necesit*, pero, gustaria, querria, quiero, queremos, quisiera*",
  pt: "seria, se, precis*, mas, gostaria*, gostava*, quero, queremos",
  ar: "لو, اذا, نحتاج, احتاج, نريد, اريد, لكن",
});
export const CODE = new Lexeme({
  en: "code, codes, pin",
  fr: "code, codes, digicode",
  es: "codigo, codigos",
  pt: "codigo, codigos",
  ar: "رمز, كود, الرمز",
});

/** Coming and going, for sentences that also give a time. */
export const ARRIVING = new Lexeme(
  {
    en: "arrive, arrives, arriving, arrival, land, lands, landing, be there, be (at|in) (the|your) (apartment|apt|flat|house|place|property|villa|studio|building), get there, getting there, reach, check in, checking in, checkin, come, coming, flight, eta",
    fr: "arriver, arrive, arrivons, arriverons, arrivee, atterrir, atterrit, atterrissons, atterrira, serons (la|chez vous|a l appartement|au logement), vol, check in, checkin, venir, entrer",
    es: "llegar, llegamos, llego, llega, llegaremos, llegare, llegada, aterriza*, vuelo, check in, checkin, estaremos, entrar",
    pt: "chegar, chegamos, chego, chega, chegaremos, chegarei, chegada, aterra*, voo, check in, checkin, estaremos, entrar",
    ar: "نصل, سنصل, اصل, ساصل, الوصول, وصولنا, تصل, رحلتنا, تهبط, الطائرة, سنكون",
  },
  {
    en: "arrives lands landing plan planning expect expecting expected estimated flight plane train bus airport around about approximately approx roughly between probably late evening night afternoon there reach there eta latest hopefully straight directly",
    fr: "vol avion train aeroport environ vers prevu prevoyons pensons atterrit la tard soiree probablement directement serons apres midi",
    es: "vuelo avion tren aeropuerto alrededor sobre aproximadamente previsto pensamos estaremos alli tarde noche probablemente directamente",
    pt: "voo aviao comboio aeroporto volta cerca aproximadamente previsto pensamos estaremos la tarde noite provavelmente diretamente",
    ar: "رحلتنا الطائرة المطار حوالي تقريبا حدود مساء ليلا القطار سنكون",
  },
);
export const LEAVING = new Lexeme({
  en: "check out, checking out, checkout, leave, leaving, depart, departing, vacate",
  fr: "partir, partirons, partons, quitter, check out, checkout, depart, liberer, rester",
  es: "salir, salimos, saldremos, irnos, check out, checkout, salida, dejar, quedarnos",
  pt: "sair, saimos, sairemos, check out, checkout, saida, deixar, ficar",
  ar: "نغادر, نخرج, المغادرة, الخروج, سنغادر, نبقى",
});

/** "A family emergency" is about somebody at home: the stay has to change, nobody has to run. */
export const AT_HOME = new Lexeme({
  en: "(family|personal) (medical )?emergenc*, (medical )?emergency (at home|back home|in (the|my|our) family)",
  fr: "urgence* (medicale* )?(familiale*|personnelle*), urgence (a la maison|dans (la|ma|notre) famille)",
  es: "(emergencia*|urgencia*) (medica* )?(familiar*|personal*), (emergencia|urgencia) (en casa|en (la|mi|nuestra) familia)",
  pt: "(emergencia*|urgencia*) (medica* )?(familiar*|pessoa*), (emergencia|urgencia) (em casa|na familia)",
  ar: "(ظرف|ظروف|حالة) (عائلي|عائلية) (طارئ|طارئة), (طارئ|ظرف|ظروف|حالة) (طارئ |طارئة )?(عائلي|عائلية), (طارئ|حالة طارئة) في العائلة, (ظرف|ظروف) (طارئ|طارئة)",
});

/** What is left to a person, in the order of `PERSON_TOPICS`. */
export const PERSON: ReadonlyArray<readonly [PersonTopic, Lexeme]> = [
  [
    "emergency",
    person(
      `(on|there is a|there s a|theres a|caught) fire, smoke (alarm|detector|everywhere|coming), (gas|burning) (leak*|smell*), smell* ~ (gas|burning|smoke), flood*, ambulance, police, burglar*, robbed, stolen, theft, injur*, bleeding, unconscious, accident, carbon monoxide, electric shock, water ~ (everywhere|pouring|ceiling|flooding), emergency, urgent*, danger*, unsafe, threaten*, (need|needs|call|see|find|nearest|closest) ~ (doctor|hospital), hospital, (broke|break|broken) into`,
      `incendie, (le|au|du|prend|pris) feu, fumee, fuite de gaz, odeur de (gaz|brule), sent ~ (gaz|brule), inondation*, inonde*, ambulance, pompier*, police, cambriol*, (a|ete|ont) vole*, blesse*, saigne*, accident, monoxyde, urgence, urgences, urgent*, danger*, medecin, hopital`,
      `incendio, fuego, humo, (fuga|escape|olor) (de|a) gas, huele a (gas|quemado), inundacion*, inundad*, inundando, ambulancia, policia, bomberos, robo, robado, robaron, herid*, sangr*, accidente, monoxido, emergencia*, urgencia*, urgente*, peligro*, medico, hospital`,
      `incendio, fogo, fumo a, fumaca, (fuga|cheiro) (de|a) gas, cheira a (gas|queimado), inundacao, inundad*, ambulancia, policia, bombeiros, roubo, roubado, roubaram, assalto, ferid*, sangr*, acidente, monoxido, emergencia*, urgencia*, urgente*, perigo*, medico, hospital`,
      `حريق, نار, دخان, تسرب الغاز, تسرب غاز, رائحة غاز, رائحة الغاز, فيضان, اسعاف, الشرطة, شرطة, سرقة, سرق, جريح, حادث, خطر, الطوارئ, طوارئ, طارئ, طارئة, عاجل, مستشفى, طبيب`,
    ),
  ],
  [
    "locked_out",
    person(
      `locked out, (can|could|couldn) (not|t) ~ (get in|get into|enter|open|access|unlock), (cannot|cant) ~ (get in|get into|enter|open|access|unlock), unable to (get in|enter|open|access), (door|key|keys|code|lock|lockbox|keypad|gate) ~ (not|t|stuck|jammed|wrong|invalid), (wrong|incorrect|invalid) (code|key|pin), (standing|waiting|stuck) ~ (outside|in front|door), (outside|in front of) the (door|building|apartment|house|flat), at the door now, (can|could|couldn) (not|t) find the (apartment|flat|house|building|entrance|door|place|property|key|keys|lockbox|key box), (cannot|cant) find the (apartment|flat|house|building|entrance|door|place|property|key|keys|lockbox|key box), (nobody|no one|noone) ~ (here|there|answer*|open*), (are|am|got|get) lost`,
      `(enferme*|coince*|bloque*) (dehors|a l exterieur|devant), (peux|peut|pouvons|arrive|arrivons|arrivent|parviens|parvenons) pas ~ (entrer|rentrer|ouvrir|acceder), impossible ~ (entrer|rentrer|ouvrir|acceder), (porte|cle|cles|code|serrure|badge) ~ (pas|plus|bloque*|coince*|faux|incorrect*), (mauvais|faux) code, (devant|en bas de) (la porte|l immeuble|l appartement|le logement), (trouve|trouvons|trouver) pas ~ (appartement|logement|maison|immeuble|entree|cle|cles|boite), (sommes|suis) (perdu*|dehors), il n y a personne`,
      `(no|sin) ~ (puedo|podemos|poder|consigo|conseguimos) ~ (entrar|abrir|acceder), (puerta|llave|llaves|codigo|cerradura) ~ (no|atascad*|incorrect*|equivocad*), no ~ (funciona|abre|va) ~ (puerta|llave|codigo|cerradura), (codigo|llave) (incorrect*|equivocad*|erron*), (delante de|frente a|en) la puerta, (encerrad*|atrapad*|estamos|estoy) fuera, no ~ (encuentro|encontramos) ~ (apartamento|piso|casa|edificio|entrada|llave|llaves|caja), no hay nadie, (estamos|estoy) perdid*`,
      `(nao|sem) ~ (consigo|conseguimos|posso|podemos|conseguir) ~ (entrar|abrir|aceder|acessar), (porta|chave|chaves|codigo|fechadura|cofre) ~ (nao|presa|encravad*|incorret*|errad*), nao ~ (funciona|abre) ~ (porta|chave|codigo|fechadura), (codigo|chave) (incorret*|errad*), (em frente a|frente a|fora da) porta, (estamos|estou) (a porta|fora|perdid*|la fora), (trancad*|preso*) ~ fora, nao ~ (encontro|encontramos) ~ (apartamento|casa|predio|entrada|chave|chaves|cofre|caixa), nao (ha|esta|tem) ninguem`,
      `(لا|لم|ما) ~ (نستطيع|استطيع|نقدر|اقدر|يمكننا|يمكنني) ~ (الدخول|ندخل|ادخل|نفتح|افتح|فتح), (الباب|المفتاح|الرمز|الكود|القفل) (لا|لم|ما|مش|ليس|غير), (امام|قدام) (الباب|المبنى|العمارة|الشقة), (لا|لم) (نجد|اجد) ~ (الشقة|المفتاح|المبنى), لا يوجد احد`,
    ),
  ],
  [
    "broken",
    person(
      `(not|t|stopped|stop|stops) ~ (work*|function*|start*|flush*|drain*|heat*|cool*|charge*), broken, broke, leak*, dripping, (no|without) (hot water|water|electricity|power|heating|wifi|wi fi|internet|light|lights|gas|signal), (is|there) ~ (not|t) any (hot water|water|electricity|power|heating|wifi|internet), (don|haven|doesn|do not|does not) t? ?have (any )?(hot water|water|electricity|power|heating|wifi|wi fi|internet)(?! (password|code|name|details|login)), (blocked|clogged|jammed|stuck), out of order, fault*, defect*, malfunction*,
       (won|wont|will not) (t )?(turn|start|flush|open|close|drain|connect), (problem|problems|issue|issues|trouble) (with|in|on), (a|an|some|small|another) (problem*|issue*|trouble), (mould|mold|mouldy|moldy), (cockroach*|bed bug*|bedbug*|bugs|ants|mice|mouse|rat|rats|insect*|wasp*), (shower|water|radiator*|heating|apartment|room|flat|house) is ~ (cold|freezing), beep*, (power|electricity) (cut|outage|went|is out|is off|tripped), (fuse|breaker), (fell|came|falling|coming) (off|down), (smashed|cracked|damaged),
       (wifi|wi fi|internet|tv|heating|power|connection) (is|went|keeps) ~ (down|off|slow|dropping|out|weak), (can|could|couldn) (not|t) ~ (connect|turn on|switch on|turn off|turn it|start|use), (cannot|cant) ~ (connect|turn on|switch on|turn off|turn it|start|use), password ~ (wrong|incorrect|not|t)`,
      `(marche|marchent|fonctionne|fonctionnent|demarre|s allume|chauffe|chauffent|coule|connecte) (pas|plus|mal), (ne|n) ~ (marche|marchent|fonctionne|fonctionnent|demarre|s allume|chauffe|coule), casse*, en panne, panne, fuite*, fuit, (pas|plus|sans|aucun*) (d |de |du )?(eau chaude|eau|electricite|courant|chauffage|wifi|wi fi|internet|lumiere|gaz)(?! (password|code)), (bouche|bouchee|bouches), (coince*|bloque*), (probleme*|souci*), defectueu*, moisi*, (cafard*|punaise*|insecte*|souris|rat|rats|fourmi*|guepe*), disjonct*, coupure, (eau|douche) ~ froide, (fait|trop|tres) froid, abime*, (mot de passe|code wifi) ~ (pas|faux|incorrect*)`,
      `no ~ (funciona*|va|enciende*|calienta*|enfria*|arranca|sale|desagua|carga|conecta*), dejo de funcionar, (roto|rota|rotos|rotas|averiad*|estropead*), averia*, (fuga*|gotea*|gotera*), (no hay|sin|no tenemos|no tengo) (agua caliente|agua|luz|electricidad|calefaccion|wifi|wi fi|internet|gas), (atascad*|bloquead*|obstruid*), (problema*|incidencia*), (moho|humedad*), (cucaracha*|chinche*|insecto*|bicho*|raton*|rata|ratas|hormiga*), (agua|ducha) ~ fria, (hace|mucho) frio, (salto|saltado) ~ (luz|automatico|diferencial), apagon, contrasena ~ (no|incorrect*)`,
      `nao ~ (funciona*|liga|ligam|aquece*|arrefece*|arranca|sai|escoa|carrega|conecta|trabalha|da), (deixou|parou) de funcionar, (partido|partida|partidos|partidas|quebrad*|avariad*|estragad*), avaria*, (fuga|vazamento|infiltracao|pinga*|vazando), (nao ha|nao tem|sem|nao temos|nao tenho) (agua quente|agua|luz|eletricidade|energia|aquecimento|wifi|wi fi|internet|gas), (entupid*|bloquead*|encravad*), problema*, (bolor|mofo|humidade|umidade), (barata|baratas|percevejo*|inseto*|bicho*|rato|ratos|formiga*), (agua|chuveiro|duche) ~ fria, (muito|faz|esta) frio, disjuntor, apagao, (senha|palavra passe) ~ (nao|incorret*|errad*)`,
      `(لا|لم|ما|مش|ليس) (يعمل|تعمل|يشتغل|تشتغل|شغال|شغالة|خدام|يسخن|تسخن), (معطل|معطلة|عطل|عطلان|مكسور|مكسورة|خربان|خربانة), (تسرب|تسريب|يسرب|تسرب الماء), (لا يوجد|لا توجد|بدون|ما فيه|ليس هناك) (ماء ساخن|ماء حار|ماء|كهرباء|تدفئة|واي فاي|انترنت), (مسدود|مسدودة|عالق), (مشكلة|مشاكل|مشكل), (صراصير|حشرات|فئران|نمل|بق), (انقطع|انقطعت|انقطاع), (الماء|الدش) بارد, (الجو|الغرفة|الشقة) باردة*`,
    ),
  ],
  [
    "complaint",
    person(
      `disappoint*, unacceptable, complain*, terribl*, horribl*, awful, disgust*, dirty, filthy, (not|t|wasn|isn) ~ (clean|cleaned), not (as|like|what) ~ (described|advertised|shown|pictures|photos|expected), (noisy|loud), (a lot of|so much|too much|lots of) noise, (worst|rude|scam|lied|misleading), not (happy|satisfied|good|ok|okay|acceptable), unhappy, (nobody|no one|noone) (answer*|repl*|respond*), still waiting, no (answer|reply|response), (hair|hairs), smell*, stink*, bad, annoying, annoyed, frustrat*, ridiculous`,
      `decu*, inacceptable, plaindre, plainte*, reclamation, horrible*, degoutant*, (sale|sales|salete*), (pas|mal) (tres |ete )?(propre*|nettoye*), (pas|non) ~ conforme*, bruyant*, (beaucoup de|du|trop de) bruit, (honte*|arnaque*|mensonge*|impoli*), mecontent*, (personne|aucune) ~ (repond|reponse), attend* toujours, mauvais*, odeur*, inadmissible, enerve*`,
      `decepcion*, inaceptable, quej*, reclamacion, horrible*, asqueros*, suci*, (no|poco) ~ limpi*, no (es|era|esta) (como|igual), ruidos*, (mucho|hay) ruido, (verguenza|estafa|mentira*|maleducad*), (nadie|no) (contesta*|responde*|respondio), sin respuesta, seguimos esperando, (huele|olor), mal, mala, malo, fatal, pesim*`,
      `desiludid*, decepcion*, inaceitavel, queix*, reclam*, horrivel, nojent*, (sujo|suja|sujos|sujas|sujidade), (nao|pouco) ~ limp*, nao (e|era|esta) (como|igual), barulhent*, (muito|ha) (barulho|ruido), (vergonha|burla|mentira*|mal educad*), (ninguem|nao) (responde*|respondeu), sem resposta, (cheira|cheiro), mal, mau, ma, pessim*`,
      `شكوى, اشتكي, سيء, سيئة, سيئ, قذر, قذرة, وسخ, وسخة, غير نظيف*, ليست نظيفة, مخيب, ضوضاء, ازعاج, مزعج, غير مقبول, لا احد يرد, رائحة, اسوا`,
    ),
  ],
  [
    "refund",
    person(
      "refund*, reimburs*, money back, compensat*",
      "rembours*, dedommag*, compensation, geste commercial",
      "reembols*, devolucion, devolver ~ dinero, compensa*, indemniza*",
      "reembols*, devolucao, devolver ~ dinheiro, compensa*, indemniza*, estorno",
      "استرداد, استرجاع, تعويض, ارجاع المبلغ",
    ),
  ],
  [
    "cancellation",
    person("cancel*", "annul*", "cancel*, anul*", "cancel*, anul*", "الغاء, الغي, نلغي, الالغاء"),
  ],
  [
    "luggage",
    person(
      "luggage, bag, bags, suitcase*, baggage",
      "bagage*, valise*, sac, sacs, affaires",
      "equipaje*, maleta*, bolsa*, consigna",
      "bagagem, bagagens, mala, malas, mochila*",
      "امتعة, الامتعة, حقيبة, حقائب, شنط, شنطة, امتعتنا, حقائبنا",
    ),
  ],
  [
    "early_check_in",
    person(
      `early (check in|checkin|arrival|access|check), (check in|checkin|arrive|arriving|come|get in|enter|access|arrival|in|there) ~ (early|earlier|sooner|before), (earlier|sooner) ~ (check in|checkin|arrive|come|arrival), before (the )?(official |normal )?(check in|checkin), (arrive|arriving|land|landing|come|coming|be there|flight) ~ (in the|early|that|this|tomorrow|next) morning`,
      `(arriver|arriverons|arrivons|arrive|entrer|venir|check in|checkin|arrivee|rentrer) ~ (plus tot|avant|en avance|tot|le matin|dans la matinee), arrivee anticipee, early check in, check in anticipe, (plus tot|en avance) ~ (arriver|check in|entrer), (plus tot|en avance)`,
      `(llegar|llegamos|llegaremos|entrar|check in|checkin|entrada|llegada) ~ (antes|temprano|pronto|por la manana), (entrada|llegada|check in) (anticipad*|temprana), (antes|temprano) ~ (check in|entrar|llegar), early check in, mas temprano`,
      `(chegar|chegamos|chegaremos|entrar|check in|checkin|entrada|chegada) ~ (antes|mais cedo|cedo|de manha|pela manha), (entrada|chegada|check in) antecipad*, (antes|mais cedo) ~ (check in|entrar|chegar), early check in, mais cedo`,
      `(الدخول|الوصول|نصل|سنصل|ندخل|دخول|وصول) ~ (مبكر|مبكرا|ابكر|قبل|صباحا|باكرا|بكير), (مبكر|مبكرا) ~ (الدخول|الوصول)`,
    ),
  ],
  [
    "late_check_out",
    person(
      `late (check out|checkout|departure), (check out|checkout|leave|leaving|departure) ~ (late|later|after|longer), (later|longer) ~ (check out|checkout|leave), extend ~ (check out|checkout)`,
      `(depart|check out|checkout|partir|quitter|rester|liberer) ~ (plus tard|tard|tardif*|apres), late check out, check out tardif, plus tard`,
      `(salida|check out|checkout|salir|dejar|irnos|quedarnos) ~ (mas tarde|tarde|despues), salida tardia, late check out, mas tarde`,
      `(saida|check out|checkout|sair|deixar|ficar) ~ (mais tarde|tarde|depois), saida tardia, late check out, mais tarde`,
      `(الخروج|المغادرة|نغادر|نخرج|خروج|مغادرة) ~ (متاخر|متاخرة|لاحقا|لاحق|بعد|متاخرا), البقاء ~ (بعد|اطول)`,
    ),
  ],
  [
    "change",
    person(
      `(change|changing|modify|move|extend|shorten|postpone|reschedule|prolong|switch|swap|add|book) ~ (date*|booking|reservation|stay|day|days|night|nights|apartment|room), (stay|staying) (for )?(longer|another|extra|one more|two more|an extra|a bit longer), (extra|additional|another|one more|two more|more) (night*|day*), extend*, extension, (day|night) (early|earlier|later|longer|more), (different|other|new) date*, instead`,
      `(changer|modifier|deplacer|prolonger|reporter|raccourcir|echanger|decaler) ~ (date*|reservation|sejour|jour*|nuit*|appartement|arrivee|depart), prolong*, (nuit*|jour*) (de plus|supplementaire*|en plus), (rester|sejourner) ~ (plus longtemps|une nuit de plus|un jour de plus), (autre*|nouvelle*) date*, une autre nuit, au lieu`,
      `(cambiar|modificar|mover|aplazar|acortar|ampliar|extender|alargar|prolongar) ~ (fecha*|reserva|estancia|dia*|noche*|apartamento|habitacion), (noche|noches|dia|dias) (mas|extra|adicional*), una noche mas, quedar* ~ mas, otra* fecha*, en (vez|lugar) de`,
      `(mudar|alterar|modificar|trocar|adiar|encurtar|estender|prolongar|alargar) ~ (data*|reserva|estadia|dia*|noite*|apartamento|quarto), (noite|noites|dia|dias) (extra|adiciona*), mais (uma|duas|um|dois) (noite*|dia*), ficar mais, outra* data*, em vez de`,
      `(تغيير|تعديل|تمديد|نغير|نمدد|اغير|امدد|تاجيل), ليلة (اضافية|اخرى), ليالي اضافية, يوم اضافي, تاريخ اخر`,
    ),
  ],
  [
    "extra_guests",
    person(
      `(extra|additional|another|one more|two more|more) (guest*|person|people|friend*|adult*|child*|kid*), (bring|add|invite|join*) ~ (friend*|guest*|person|people|someone|family|another), (we will be|we are|there will be|we ll be|we re) (now )?[0-9]+ ~ (instead|now), (friend*|family|brother|sister|mother|father|parents) ~ (join*|sleep*)`,
      `(personne*|invite*|adulte*|enfant*|ami*) (supplementaire*|de plus|en plus), (amener|ajouter|inviter|heberger|accueillir) ~ (ami*|personne*|famille|quelqu un|invite*), (ami*|famille|frere|soeur|mere|pere|parents) ~ (rejoin*|dormir)`,
      `(persona*|huesped*|invitad*|adulto*|nino*|amig*) (mas|extra|adicional*), una persona mas, (traer|anadir|invitar|llevar) ~ (amig*|persona*|alguien|invitad*), (amig*|familia*) ~ (unirse|quedarse|dormir), (puede|pueden) venir ~ (amig*|madre|padre|herman*|familia*)`,
      `(pessoa*|hospede*|convidad*|adulto*|crianca*|amig*) (a mais|extra|adiciona*), mais (uma|duas|um|dois) (pessoa*|hospede*|convidad*|adulto*|crianca*|amig*), (trazer|acrescentar|adicionar|convidar|levar) ~ (amig*|pessoa*|alguem|convidad*), (amig*|familia*) ~ (juntar|dormir)`,
      `(شخص|ضيف|اشخاص|ضيوف) (اضافي*|اخر|اخرين|زيادة), (نحضر|احضار|ندعو|دعوة) ~ (صديق|اصدقاء|ضيوف|احد)`,
    ),
  ],
  [
    "lost_item",
    person(
      `forgot*, forget, left behind, lost, missing, left (my|our|a|an|his|her|some|something)(?! (key|keys|review))`,
      `oubli*, perdu*, egare*, (avez vous|quelqu un) ~ (trouve|retrouve|vu), laisse (mon|ma|mes|notre|nos|un|une)(?! cle)`,
      `olvid*, perdi*, extravi*, (habeis|han|ha|has) (encontrado|visto), dejado (mi|mis|nuestro|nuestra|un|una), me deje, nos dejamos`,
      `esquec*, perdi*, perdemos, extravi*, (encontraram|encontrou|viram), deixei (o|um|uma|meu|minha|os), deixamos (o|os|um|uma)(?! (apartamento|lixo))`,
      `نسيت, نسينا, فقدت, فقدنا, ضاع, ضاعت, ضائع, (هل وجدتم|هل وجدت)`,
    ),
  ],
  [
    "service",
    person(
      `cleaning, cleaner, housekeeping, maid, (fresh|new|more|extra|clean|additional|change|changing|changed|spare|replace) (towel*|sheet*|linen*|pillow*|blanket*|toilet|bed|key*), (pick|collect|drop) us (up|off), (airport )?(transfer*|shuttle*|pickup), pick up from, (book|arrange|organise|organize|order|reserve) ~ (taxi*|transfer*|tour*|table|restaurant|car|driver|massage|chef), (could|can|would|please|will) (you )?(please )?(bring|prepare|put|set up|install|deliver|leave|add|place|clean|come|fix|repair)(?! (our|my|a) (dog|dogs|cat|pet|pets)), private chef, refill`,
      `menage, nettoyage, nettoyer, (serviette*|draps|linge|couverture*|oreiller*) (supplementaire*|propre*|en plus|de plus), (changer|changement|autres|nouveaux|nouvelles) ~ (draps|serviette*|linge), (nous|me) chercher, transfert*, navette*, (reserver|organiser|commander) ~ (taxi*|transfert*|table|voiture|chauffeur|visite*|massage), (pouvez|pourriez) vous ~ (apporter|amener|preparer|installer|mettre|deposer|livrer|remplacer|ajouter|passer|venir)`,
      `limpieza, limpiar, (toalla*|sabana*|manta*|almohada*) (extra|limpia*|adicional*|mas), mas (toalla*|sabana*|manta*|almohada*), cambi* ~ (sabana*|toalla*), (recogernos|recogerme|traslado*|transfer*), (reservar|organizar|pedir) ~ (taxi*|traslado*|mesa|coche|excursion*|masaje), (puede|puedes|podria|podrias|podeis|pueden) ~ (traer|preparar|poner|instalar|colocar|reponer|dejar)`,
      `limpeza, limpar, (toalha*|lencois|cobertor*|almofada*) (extra|limp*|adiciona*|a mais), mais (toalha*|lencois|cobertor*|almofada*), (trocar|troca) ~ (lencois|toalha*), (nos buscar|buscar nos|transfer*|translado*), (reservar|organizar|marcar|pedir|chamar) ~ (taxi*|transfer*|mesa|carro|passeio*|massagem), (pode|podem|podia|poderia|podiam) ~ (trazer|preparar|colocar|instalar|repor|vir|deixar)`,
      `تنظيف, خدمة الغرف, (مناشف|شراشف|بطانيات) (اضافية|نظيفة|جديدة), تغيير (الشراشف|المناشف), (توصيل|نقل|استقبال) ~ المطار, (تحجز|حجز|ترتيب) ~ (تاكسي|سيارة|طاولة|مطعم), (يمكنكم|يمكنك|ممكن) (احضار|تجهيز|توفير)`,
    ),
  ],
  [
    "availability",
    person(
      `availability, vacan*, (apartment|flat|house|place|property|villa|studio|room|it|dates) ~ (available|free) (for|from|on|in|between|during|next|the), (next|this) (year|summer|winter|spring|autumn), book (again|directly|direct), come back, (still|also) available, dates (available|free|open)`,
      `disponibilite*, (appartement|logement|maison|villa|studio|chambre|dates) ~ (disponible*|libre*) ~ (du|le|pour|en|entre|au|a|cet|cette), (annee|ete|hiver|mois) prochain*, reserver (a nouveau|directement|en direct|de nouveau), revenir`,
      `disponibilidad, (apartamento|piso|casa|villa|estudio|habitacion|fechas) ~ (disponible*|libre*) ~ (del|el|para|en|entre|desde), (proximo|proxima) (ano|verano|mes), (verano|ano|mes) que viene, reservar (otra vez|directamente|de nuevo), volver`,
      `disponibilidade, (apartamento|casa|villa|estudio|quarto|datas) ~ (disponive*|livre*) ~ (de|no|para|em|entre|desde), (proximo|proxima) (ano|verao|mes), (verao|ano|mes) que vem, reservar (outra vez|diretamente|novamente|de novo), voltar`,
      `(الشقة|المنزل|البيت|الفيلا) ~ (متاح*|متوفر*|شاغر*) ~ (من|في|خلال|يوم), (السنة|الصيف|الشهر) (القادم|المقبل|القادمة|المقبلة), نحجز مرة`,
    ),
  ],
  [
    "payment",
    person(
      "payment*, invoice*, receipt*, deposit, credit card, debit card, bank transfer, tax, taxes, cash, bill, vat",
      "paiement*, facture*, caution, acompte, carte bancaire, carte de credit, virement, taxe*, especes",
      "pago pendiente, factura*, recibo*, deposito, fianza, tarjeta, transferencia, tasa, tasas, impuesto*, efectivo",
      "pagamento*, fatura*, factura*, recibo*, deposito, caucao, cartao, transferencia, taxa, taxas, imposto*, dinheiro",
      "الدفع, فاتورة, عربون, تامين, بطاقة, تحويل, ضريبة, نقدا",
    ),
  ],
  [
    "price",
    person(
      "discount*, cheaper, best price, special (price|offer), deal, expensive, quote",
      "reduction*, remise de, moins cher, promo*, geste, devis",
      "descuento*, mas barato, oferta*, rebaja*, presupuesto",
      "desconto*, mais barato, oferta*, promocao, orcamento",
      "خصم, تخفيض, ارخص, عرض خاص",
    ),
  ],
  [
    "contact",
    person(
      `(call|phone|ring|text|whatsapp|contact|reach) (me|you|us|the host|the owner|someone), (your|a|phone|telephone|mobile|whatsapp|contact) number, (speak|talk) (to|with), (real|actual) (person|human), (meet|meeting|welcome|greet) (us|someone), whatsapp, telegram, (someone|somebody|anyone) ~ (there|meet|welcome|greet)`,
      `(appeler|appelez|telephoner|joindre|contacter|parler), (votre|un|numero de) (numero|telephone), whatsapp, (quelqu un) ~ (accueil*|sur place|la)`,
      `(llamar*|llame|llamen|contactar*|hablar), (su|tu|un|numero de) (numero|telefono|movil), whatsapp, alguien ~ (recibir*|alli)`,
      `(ligar me|ligar nos|telefonar*|contactar*|contatar*|falar), (seu|vosso|um|numero de) (numero|telefone|telemovel|celular), whatsapp, alguem ~ (receber*|la)`,
      `(اتصل|الاتصال|نتصل|اتصال|اكلم|التحدث), (رقم الهاتف|رقمكم|رقمك|رقم هاتف), واتساب, واتس`,
    ),
  ],
];

/** Which trade a broken thing belongs to; the first match wins. */
export const ISSUES: ReadonlyArray<readonly [IssueCategory, Lexeme]> = [
  [
    "pests",
    person(
      "cockroach*, bed bug*, bedbug*, bugs, ants, mice, mouse, rat, rats, insect*, wasp*",
      "cafard*, punaise*, insecte*, souris, rat, rats, fourmi*, guepe*",
      "cucaracha*, chinche*, insecto*, bicho*, raton*, rata, ratas, hormiga*",
      "barata, baratas, percevejo*, inseto*, bicho*, rato, ratos, formiga*",
      "صراصير, حشرات, فئران, نمل, بق",
    ),
  ],
  [
    "internet",
    person(
      "wifi, wi fi, internet, router, connection",
      "wifi, wi fi, internet, box, connexion",
      "wifi, wi fi, internet, router, conexion",
      "wifi, wi fi, internet, router, ligacao",
      "واي فاي, انترنت, الشبكة",
    ),
  ],
  [
    "heating",
    person(
      "heating, heater*, radiator*, hot water, boiler, thermostat, air conditioning, aircon, air con, ac, cold, freezing",
      "chauffage, radiateur*, eau chaude, chaudiere, thermostat, climatisation, clim, froid, froide",
      "calefaccion, radiador*, agua caliente, caldera, termostato, aire acondicionado, frio, fria",
      "aquecimento, aquecedor*, agua quente, caldeira, esquentador, ar condicionado, frio, fria",
      "تدفئة, سخان, ماء ساخن, الماء الساخن, مكيف, تكييف, بارد, باردة",
    ),
  ],
  [
    "plumbing",
    person(
      "leak*, water, toilet, sink, tap, shower, drain, pipe*, flood*, flush*, bathtub, faucet, dripping",
      "fuite*, fuit, eau, toilette*, wc, evier, lavabo, robinet, douche, tuyau*, inond*, baignoire, chasse",
      "fuga*, agua, bano, vater, inodoro, fregadero, lavabo, grifo, ducha, tuberia*, inund*, banera, cisterna, gotera*",
      "fuga, agua, sanita, lava loica, torneira, chuveiro, duche, cano, canos, inund*, banheira, autoclismo, vazamento",
      "ماء, الماء, مرحاض, حمام, مغسلة, حنفية, دش, تسرب, انبوب, فيضان",
    ),
  ],
  [
    "electricity",
    person(
      "electric*, power, light, lights, fuse, breaker, socket*, plug*, outlet*",
      "electri*, courant, lumiere*, disjonct*, prise*, ampoule*, coupure",
      "electric*, luz, luces, diferencial, enchufe*, bombilla*, apagon",
      "eletric*, luz, luzes, disjuntor, tomada*, lampada*, apagao",
      "كهرباء, الكهرباء, ضوء, اضاءة, مقبس",
    ),
  ],
  [
    "access",
    person(
      "door, lock, key, keys, code, lockbox, gate, keypad",
      "porte, serrure, cle, cles, code, portail, badge",
      "puerta, cerradura, llave, llaves, codigo, portal",
      "porta, fechadura, chave, chaves, codigo, portao, cofre",
      "الباب, القفل, المفتاح, الرمز",
    ),
  ],
  [
    "appliance",
    person(
      "washing machine, washer, dryer, dishwasher, oven, stove, hob, fridge, freezer, microwave, coffee machine, kettle, tv, television, hairdryer, iron",
      "machine a laver, lave linge, seche linge, lave vaisselle, four, plaque*, frigo, refrigerateur, congelateur, micro onde*, cafetiere, bouilloire, tele, television, seche cheveux",
      "lavadora, secadora, lavavajillas, horno, vitroceramica, nevera, frigorifico, microondas, cafetera, hervidor, tele, television, secador",
      "maquina de lavar, maquina de secar, forno, fogao, placa, frigorifico, microondas, micro ondas, maquina de cafe, chaleira, televisao, secador",
      "غسالة, فرن, ثلاجة, ميكروويف, تلفاز, تلفزيون",
    ),
  ],
];

/** Cannot wait until the morning. */
export const URGENT = person(
  "fire, smoke, gas, flood*, burst, pouring, everywhere, ceiling, electric shock, sparks, carbon monoxide, urgent*, emergency, danger*",
  "feu, incendie, fumee, gaz, inond*, plafond, partout, urgent*, urgence, danger*, etincelle*",
  "fuego, incendio, humo, gas, inund*, techo, por todas partes, urgente*, emergencia, peligro*, chispas",
  "fogo, incendio, fumaca, gas, inund*, teto, por todo o lado, urgente*, emergencia, perigo*, faiscas",
  "حريق, نار, دخان, غاز, فيضان, السقف, عاجل, طوارئ, خطر",
);
/** Spoils the stay today. */
export const HIGH = person(
  "leak*, no (hot water|water|electricity|power|heating|heat), without (hot water|water|electricity|power|heating), toilet, lock, freezing, bed bug*, bedbug*, cockroach*, mice, rat, rats",
  "fuite*, fuit, (pas|plus) (d |de )?(eau chaude|eau|electricite|courant|chauffage), toilette*, wc, serrure, punaise*, cafard*, rat, rats",
  "fuga*, (no hay|sin) (agua caliente|agua|luz|electricidad|calefaccion), inodoro, vater, cerradura, chinche*, cucaracha*, rata, ratas",
  "fuga, vazamento, (nao ha|sem) (agua quente|agua|luz|eletricidade|aquecimento), sanita, fechadura, percevejo*, barata, baratas, rato, ratos",
  "تسرب, (لا يوجد|لا توجد|بدون) (ماء ساخن|ماء|كهرباء|تدفئة), مرحاض, القفل, بق, صراصير, فئران",
);

/** Around a time of day: "at about 8 in the evening". */
export const CLOCK_WORDS = new Lexeme({
  en: "am pm m o clock around about approximately approx roughly between probably late noon midday midnight afternoon evening night hopefully latest maybe",
  fr: "h heure heures environ vers midi minuit soir soiree apres matin",
  es: "h hs hora horas mediodia medianoche tarde noche sobre aproximadamente",
  pt: "h hora horas meio meia noite tarde pelas cerca aproximadamente",
  ar: "مساء ليلا ظهرا منتصف حوالي تقريبا الساعة",
});
export const NOTHING = new Lexeme({ en: "", fr: "", es: "", pt: "", ar: "" });
