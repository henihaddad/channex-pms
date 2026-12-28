import { GUEST_LANGUAGES, type GuestLanguage } from "../mail/types.js";
import type { AutomationTrigger, RuleConditions } from "./types.js";

/**
 * Messages a host can switch on as they are (spec 09 §9.5, AUTO-12), written in the eight languages
 * guests get their letters in. They are starting points: once added, the words belong to the host.
 *
 * They promise nothing the system cannot keep: dates instead of "tomorrow", because a message can
 * leave later than planned; "if any" on whatever a host may not have filled in; and the same words
 * for a guest who books an hour before arriving.
 */
type Words = Record<GuestLanguage, string>;

export interface ReadyMade {
  key: string;
  trigger: AutomationTrigger;
  offsetDays?: number;
  atLocalTime?: string;
  conditions?: RuleConditions;
  quietHours?: { from: string; to: string };
  /** One of the six that see every guest through, from the booking to the goodbye. */
  usual: boolean;
  texts: Words;
}

const HELLO: Words = {
  en: "Hi {{guest.first_name}},",
  fr: "Bonjour {{guest.first_name}},",
  es: "Hola, {{guest.first_name}}:",
  pt: "Olá {{guest.first_name}},",
  it: "Buongiorno {{guest.first_name}},",
  de: "Hallo {{guest.first_name}},",
  nl: "Hallo {{guest.first_name}},",
  ar: "مرحبًا {{guest.first_name}}،",
};

const letter = (words: Words): Words =>
  Object.fromEntries(
    GUEST_LANGUAGES.map((l) => [l, `${HELLO[l]}\n\n${words[l]}\n\n{{host.name}}`]),
  ) as Words;

/** The two lines of the Wi-Fi, each left out by itself when it is not known. */
const WIFI: Words = {
  en: "Wi-Fi: {{unit.wifi_name?}}\nWi-Fi password: {{unit.wifi_password?}}",
  fr: "Wi-Fi : {{unit.wifi_name?}}\nMot de passe du Wi-Fi : {{unit.wifi_password?}}",
  es: "Wifi: {{unit.wifi_name?}}\nContraseña del wifi: {{unit.wifi_password?}}",
  pt: "Wi-Fi: {{unit.wifi_name?}}\nPalavra-passe do Wi-Fi: {{unit.wifi_password?}}",
  it: "Wi-Fi: {{unit.wifi_name?}}\nPassword del Wi-Fi: {{unit.wifi_password?}}",
  de: "WLAN: {{unit.wifi_name?}}\nWLAN-Passwort: {{unit.wifi_password?}}",
  nl: "Wifi: {{unit.wifi_name?}}\nWifi-wachtwoord: {{unit.wifi_password?}}",
  ar: "شبكة Wi-Fi: {{unit.wifi_name?}}\nكلمة مرور Wi-Fi: {{unit.wifi_password?}}",
};

const NIGHT = { from: "22:00", to: "08:00" } as const;

export const READY_MADE: readonly ReadyMade[] = [
  {
    key: "thanks",
    trigger: "booking_confirmed",
    quietHours: NIGHT,
    usual: true,
    texts: letter({
      en: "Thank you for booking {{property.name}} from {{booking.arrival}} to {{booking.departure}}. We look forward to having you.\n\nBefore you arrive we will write to you with the address, the way to us and everything you need to get in. If you have a question until then, just answer here.",
      fr: "Merci d'avoir réservé {{property.name}} du {{booking.arrival}} au {{booking.departure}}. Nous nous réjouissons de vous accueillir.\n\nAvant votre arrivée, nous vous enverrons l'adresse, le chemin et tout ce qu'il faut pour entrer. Si vous avez une question d'ici là, répondez simplement ici.",
      es: "Gracias por reservar {{property.name}} del {{booking.arrival}} al {{booking.departure}}. Tenemos muchas ganas de recibirle.\n\nAntes de su llegada le escribiremos con la dirección, cómo llegar y todo lo necesario para entrar. Si tiene alguna pregunta hasta entonces, responda aquí mismo.",
      pt: "Obrigado por ter reservado {{property.name}} de {{booking.arrival}} a {{booking.departure}}. Esperamos por si.\n\nAntes da sua chegada, escrevemos-lhe com a morada, o caminho e tudo o que precisa para entrar. Se tiver alguma pergunta até lá, responda aqui.",
      it: "grazie per aver prenotato {{property.name}} da {{booking.arrival}} a {{booking.departure}}. Non vediamo l'ora di accogliervi.\n\nPrima dell'arrivo vi scriveremo con l'indirizzo, le indicazioni per raggiungerci e tutto ciò che serve per entrare. Se nel frattempo avete una domanda, rispondete pure qui.",
      de: "vielen Dank für Ihre Buchung: {{property.name}}, von {{booking.arrival}} bis {{booking.departure}}. Wir freuen uns auf Sie.\n\nVor Ihrer Anreise schreiben wir Ihnen die Adresse, den Weg zu uns und alles, was Sie zum Hineinkommen brauchen. Wenn Sie bis dahin eine Frage haben, antworten Sie einfach hier.",
      nl: "Bedankt voor het boeken van {{property.name}}, van {{booking.arrival}} tot {{booking.departure}}. We kijken ernaar uit u te ontvangen.\n\nVoor uw aankomst sturen we u het adres, de route en alles wat u nodig hebt om binnen te komen. Hebt u voor die tijd een vraag, antwoord dan gewoon hier.",
      ar: "شكرًا لحجزكم {{property.name}} من {{booking.arrival}} إلى {{booking.departure}}. يسعدنا استقبالكم.\n\nقبل وصولكم سنرسل إليكم العنوان وطريقة الوصول وكل ما يلزم للدخول. وإذا كان لديكم سؤال قبل ذلك فاكتبوا لنا هنا.",
    }),
  },
  {
    key: "directions",
    trigger: "before_arrival",
    offsetDays: 3,
    atLocalTime: "10:00",
    quietHours: NIGHT,
    usual: true,
    texts: letter({
      en: "Your stay at {{property.name}} is coming up: {{booking.arrival}} to {{booking.departure}}. The address is {{property.address}}, and you can check in from {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nParking: {{guide.parking?}}\n\nWhen do you think you will arrive?",
      fr: "Votre séjour à {{property.name}} approche : du {{booking.arrival}} au {{booking.departure}}. L'adresse est {{property.address}}, et vous pouvez arriver à partir de {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nStationnement : {{guide.parking?}}\n\nÀ quelle heure pensez-vous arriver ?",
      es: "Se acerca su estancia en {{property.name}}: del {{booking.arrival}} al {{booking.departure}}. La dirección es {{property.address}} y puede entrar a partir de las {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nAparcamiento: {{guide.parking?}}\n\n¿A qué hora cree que llegará?",
      pt: "A sua estadia em {{property.name}} está a chegar: de {{booking.arrival}} a {{booking.departure}}. A morada é {{property.address}} e pode entrar a partir das {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nEstacionamento: {{guide.parking?}}\n\nA que horas pensa chegar?",
      it: "il vostro soggiorno presso {{property.name}} si avvicina: da {{booking.arrival}} a {{booking.departure}}. L'indirizzo è {{property.address}} e potete arrivare dalle {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nParcheggio: {{guide.parking?}}\n\nA che ora pensate di arrivare?",
      de: "bald ist es so weit: {{property.name}}, von {{booking.arrival}} bis {{booking.departure}}. Die Adresse ist {{property.address}}, und Sie können ab {{property.check_in_time}} Uhr einchecken.\n\n{{guide.arrival?}}\n\nParken: {{guide.parking?}}\n\nWann werden Sie voraussichtlich ankommen?",
      nl: "Het is bijna zover: {{property.name}}, van {{booking.arrival}} tot {{booking.departure}}. Het adres is {{property.address}} en u kunt inchecken vanaf {{property.check_in_time}} uur.\n\n{{guide.arrival?}}\n\nParkeren: {{guide.parking?}}\n\nHoe laat denkt u aan te komen?",
      ar: "اقترب موعد إقامتكم في {{property.name}}: من {{booking.arrival}} إلى {{booking.departure}}. العنوان: {{property.address}}، ويمكنكم الدخول ابتداءً من الساعة {{property.check_in_time}}.\n\n{{guide.arrival?}}\n\nموقف السيارات: {{guide.parking?}}\n\nمتى تتوقعون الوصول؟",
    }),
  },
  {
    key: "code",
    trigger: "access_window",
    offsetDays: 1,
    atLocalTime: "15:00",
    usual: true,
    texts: letter({
      en: `Here is your way in to {{property.name}}:\n\nDoor code: {{access.code}}\nFrom {{property.check_in_time}} on {{booking.arrival}} until {{property.check_out_time}} on {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.en}\n\nIf something does not work, write to us here.`,
      fr: `Voici comment entrer à {{property.name}} :\n\nCode de la porte : {{access.code}}\nÀ partir de {{property.check_in_time}} le {{booking.arrival}}, jusqu'à {{property.check_out_time}} le {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.fr}\n\nSi quelque chose ne marche pas, écrivez-nous ici.`,
      es: `Así se entra en {{property.name}}:\n\nCódigo de la puerta: {{access.code}}\nDesde las {{property.check_in_time}} del {{booking.arrival}} hasta las {{property.check_out_time}} del {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.es}\n\nSi algo no funciona, escríbanos aquí.`,
      pt: `É assim que entra em {{property.name}}:\n\nCódigo da porta: {{access.code}}\nDas {{property.check_in_time}} de {{booking.arrival}} até às {{property.check_out_time}} de {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.pt}\n\nSe alguma coisa não funcionar, escreva-nos aqui.`,
      it: `ecco come entrare nell'alloggio {{property.name}}:\n\nCodice della porta: {{access.code}}\nDalle {{property.check_in_time}} di {{booking.arrival}} alle {{property.check_out_time}} di {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.it}\n\nSe qualcosa non funziona, scriveteci qui.`,
      de: `so kommen Sie hinein ({{property.name}}):\n\nTürcode: {{access.code}}\nAb {{property.check_in_time}} Uhr am {{booking.arrival}} bis {{property.check_out_time}} Uhr am {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.de}\n\nWenn etwas nicht funktioniert, schreiben Sie uns hier.`,
      nl: `Zo komt u binnen bij {{property.name}}:\n\nDeurcode: {{access.code}}\nVanaf {{property.check_in_time}} uur op {{booking.arrival}} tot {{property.check_out_time}} uur op {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.nl}\n\nWerkt er iets niet, schrijf ons dan hier.`,
      ar: `إليكم طريقة الدخول إلى {{property.name}}:\n\nرمز الباب: {{access.code}}\nمن الساعة {{property.check_in_time}} يوم {{booking.arrival}} حتى الساعة {{property.check_out_time}} يوم {{booking.departure}}\n\n{{unit.access_instructions?}}\n\n${WIFI.ar}\n\nإذا لم يعمل شيء ما فاكتبوا لنا هنا.`,
    }),
  },
  {
    key: "all_right",
    trigger: "after_arrival",
    offsetDays: 1,
    atLocalTime: "10:00",
    conditions: { minNights: 2 },
    usual: true,
    texts: letter({
      en: "We hope you had a good first night. Is everything all right? If something is missing or not working, tell us and we will take care of it.\n\n{{guide.local_tips?}}",
      fr: "Nous espérons que votre première nuit s'est bien passée. Tout va bien ? S'il manque quelque chose ou si quelque chose ne marche pas, dites-le-nous et nous nous en occupons.\n\n{{guide.local_tips?}}",
      es: "Esperamos que haya pasado una buena primera noche. ¿Está todo bien? Si falta algo o algo no funciona, díganoslo y nos ocupamos.\n\n{{guide.local_tips?}}",
      pt: "Esperamos que a primeira noite tenha corrido bem. Está tudo em ordem? Se faltar alguma coisa ou algo não funcionar, diga-nos e tratamos disso.\n\n{{guide.local_tips?}}",
      it: "speriamo che la prima notte sia andata bene. È tutto a posto? Se manca qualcosa o qualcosa non funziona, ditecelo e ce ne occupiamo.\n\n{{guide.local_tips?}}",
      de: "wir hoffen, Sie hatten eine gute erste Nacht. Ist alles in Ordnung? Wenn etwas fehlt oder nicht funktioniert, sagen Sie uns Bescheid, und wir kümmern uns darum.\n\n{{guide.local_tips?}}",
      nl: "We hopen dat u een goede eerste nacht hebt gehad. Is alles in orde? Als er iets ontbreekt of niet werkt, laat het ons weten en we regelen het.\n\n{{guide.local_tips?}}",
      ar: "نأمل أن تكون ليلتكم الأولى قد مرت بخير. هل كل شيء على ما يرام؟ إذا كان ينقصكم شيء أو كان هناك شيء لا يعمل فأخبرونا وسنهتم بالأمر.\n\n{{guide.local_tips?}}",
    }),
  },
  {
    key: "leaving",
    trigger: "checkout_day",
    offsetDays: 1,
    atLocalTime: "18:00",
    usual: true,
    texts: letter({
      en: "Your stay ends on {{booking.departure}}. Please check out by {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nThank you for staying with us, and have a safe journey!",
      fr: "Votre séjour se termine le {{booking.departure}}. Merci de libérer le logement avant {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nMerci d'avoir séjourné chez nous, et bonne route !",
      es: "Su estancia termina el {{booking.departure}}. Le pedimos que deje el alojamiento antes de las {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nGracias por alojarse con nosotros y ¡buen viaje!",
      pt: "A sua estadia termina em {{booking.departure}}. Pedimos-lhe que saia até às {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nObrigado por ter ficado connosco e boa viagem!",
      it: "il vostro soggiorno termina {{booking.departure}}. Vi chiediamo di lasciare l'alloggio entro le {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nGrazie per aver soggiornato da noi e buon viaggio!",
      de: "Ihr Aufenthalt endet am {{booking.departure}}. Bitte checken Sie bis {{property.check_out_time}} Uhr aus.\n\n{{guide.departure?}}\n\nDanke, dass Sie bei uns waren, und gute Reise!",
      nl: "Uw verblijf eindigt op {{booking.departure}}. Wilt u uiterlijk om {{property.check_out_time}} uur uitchecken?\n\n{{guide.departure?}}\n\nBedankt voor uw verblijf en goede reis!",
      ar: "تنتهي إقامتكم يوم {{booking.departure}}. نرجو المغادرة قبل الساعة {{property.check_out_time}}.\n\n{{guide.departure?}}\n\nشكرًا لإقامتكم عندنا، ونتمنى لكم رحلة سعيدة!",
    }),
  },
  {
    key: "goodbye",
    trigger: "after_departure",
    offsetDays: 1,
    atLocalTime: "11:00",
    usual: true,
    texts: letter({
      en: "Thank you for staying at {{property.name}}. We hope you had a good trip home.\n\nWe would be glad if you left us a review: it helps other travellers to find us. And if something was not right, please tell us here, so that we can do better.",
      fr: "Merci d'avoir séjourné à {{property.name}}. Nous espérons que votre retour s'est bien passé.\n\nUn petit avis nous ferait plaisir : il aide d'autres voyageurs à nous trouver. Et si quelque chose n'allait pas, dites-le-nous ici, pour que nous fassions mieux.",
      es: "Gracias por alojarse en {{property.name}}. Esperamos que haya tenido un buen viaje de vuelta.\n\nNos alegraría que nos dejara una opinión: ayuda a otros viajeros a encontrarnos. Y si algo no estuvo bien, cuéntenoslo aquí para que podamos mejorar.",
      pt: "Obrigado por ter ficado em {{property.name}}. Esperamos que o regresso tenha corrido bem.\n\nGostávamos muito de ter a sua avaliação: ajuda outros viajantes a encontrar-nos. E se alguma coisa não esteve bem, diga-nos aqui, para podermos melhorar.",
      it: "grazie per aver soggiornato presso {{property.name}}. Speriamo che il viaggio di ritorno sia andato bene.\n\nCi farebbe piacere una vostra recensione: aiuta altri viaggiatori a trovarci. E se qualcosa non andava, ditecelo qui, così possiamo migliorare.",
      de: "vielen Dank für Ihren Aufenthalt: {{property.name}}. Wir hoffen, Sie sind gut nach Hause gekommen.\n\nÜber eine kurze Bewertung würden wir uns freuen: Sie hilft anderen Reisenden, uns zu finden. Und wenn etwas nicht gepasst hat, schreiben Sie es uns bitte hier, damit wir es besser machen können.",
      nl: "Bedankt voor uw verblijf in {{property.name}}. We hopen dat u goed thuis bent gekomen.\n\nWe zouden het fijn vinden als u een beoordeling achterlaat: dat helpt andere reizigers ons te vinden. En als iets niet goed was, laat het ons dan hier weten, zodat we het beter kunnen doen.",
      ar: "شكرًا لإقامتكم في {{property.name}}. نأمل أن تكون رحلة عودتكم قد مرت بخير.\n\nيسعدنا أن تكتبوا تقييمًا قصيرًا، فهو يساعد المسافرين الآخرين على العثور علينا. وإذا كان هناك شيء لم يعجبكم فأخبرونا هنا لنتحسن.",
    }),
  },
  {
    key: "ready_early",
    trigger: "place_ready",
    usual: false,
    texts: letter({
      en: "Good news: {{property.name}} is ready, so you do not have to wait until {{property.check_in_time}}. Come whenever you like.",
      fr: "Bonne nouvelle : le logement {{property.name}} est prêt, inutile donc d'attendre {{property.check_in_time}}. Venez quand vous voulez.",
      es: "Buenas noticias: el alojamiento {{property.name}} ya está listo, así que no hace falta esperar hasta las {{property.check_in_time}}. Venga cuando quiera.",
      pt: "Boas notícias: {{property.name}} já está à sua espera, por isso não precisa de aguardar até às {{property.check_in_time}}. Venha quando quiser.",
      it: "buone notizie: l'alloggio {{property.name}} è pronto, quindi non serve aspettare le {{property.check_in_time}}. Venite quando volete.",
      de: "gute Nachrichten: Die Unterkunft {{property.name}} ist fertig, Sie müssen also nicht bis {{property.check_in_time}} Uhr warten. Kommen Sie, wann Sie möchten.",
      nl: "Goed nieuws: {{property.name}} is klaar, dus u hoeft niet te wachten tot {{property.check_in_time}} uur. Kom wanneer u wilt.",
      ar: "خبر سار: أصبح المكان جاهزًا ({{property.name}})، فلا داعي للانتظار حتى الساعة {{property.check_in_time}}. تفضلوا متى شئتم.",
    }),
  },
  {
    key: "night_before",
    trigger: "before_arrival",
    offsetDays: 7,
    atLocalTime: "11:00",
    conditions: { skipLate: true, freeBefore: true },
    quietHours: NIGHT,
    usual: false,
    texts: letter({
      en: "The night before your arrival at {{property.name}} is still free. If you would like to come a day earlier, tell us here and we will arrange it.",
      fr: "La nuit qui précède votre arrivée à {{property.name}} est encore libre. Si vous souhaitez venir un jour plus tôt, dites-le-nous ici et nous nous occupons du reste.",
      es: "La noche anterior a su llegada a {{property.name}} sigue libre. Si quiere venir un día antes, díganoslo aquí y nos ocupamos de todo.",
      pt: "A noite antes da sua chegada a {{property.name}} ainda está livre. Se quiser vir um dia mais cedo, diga-nos aqui e tratamos do resto.",
      it: "la notte prima del vostro arrivo presso {{property.name}} è ancora libera. Se volete arrivare un giorno prima, scrivetecelo qui e pensiamo noi al resto.",
      de: "die Nacht vor Ihrer Anreise ist noch frei ({{property.name}}). Wenn Sie einen Tag früher kommen möchten, schreiben Sie uns hier, und wir kümmern uns um den Rest.",
      nl: "De nacht voor uw aankomst in {{property.name}} is nog vrij. Wilt u een dag eerder komen, laat het ons hier weten en wij regelen de rest.",
      ar: "الليلة التي تسبق وصولكم إلى {{property.name}} ما زالت متاحة. إذا رغبتم في الوصول قبل يوم فاكتبوا لنا هنا وسنتولى الباقي.",
    }),
  },
  {
    key: "night_after",
    trigger: "checkout_day",
    offsetDays: 2,
    atLocalTime: "17:00",
    conditions: { minNights: 3, freeAfter: true },
    quietHours: NIGHT,
    usual: false,
    texts: letter({
      en: "The night of {{booking.departure}} is still free at {{property.name}}. If you would like to stay one more night, tell us here and we will arrange it.",
      fr: "La nuit du {{booking.departure}} est encore libre à {{property.name}}. Si vous souhaitez rester une nuit de plus, dites-le-nous ici et nous nous occupons du reste.",
      es: "La noche del {{booking.departure}} sigue libre en {{property.name}}. Si quiere quedarse una noche más, díganoslo aquí y nos ocupamos de todo.",
      pt: "A noite de {{booking.departure}} ainda está livre em {{property.name}}. Se quiser ficar mais uma noite, diga-nos aqui e tratamos do resto.",
      it: "la notte di {{booking.departure}} è ancora libera presso {{property.name}}. Se volete fermarvi una notte in più, scrivetecelo qui e pensiamo noi al resto.",
      de: "{{property.name}} ist am {{booking.departure}} noch frei. Wenn Sie eine Nacht länger bleiben möchten, schreiben Sie uns hier, und wir kümmern uns um den Rest.",
      nl: "De nacht van {{booking.departure}} is nog vrij in {{property.name}}. Wilt u een nacht langer blijven, laat het ons hier weten en wij regelen de rest.",
      ar: "ليلة {{booking.departure}} ما زالت متاحة في {{property.name}}. إذا رغبتم في البقاء ليلة إضافية فاكتبوا لنا هنا وسنتولى الباقي.",
    }),
  },
  {
    key: "half_way",
    trigger: "mid_stay",
    atLocalTime: "10:00",
    conditions: { minNights: 5 },
    usual: false,
    texts: letter({
      en: "You are half way through your stay. Do you need anything, such as fresh towels or a change of bed linen? Just tell us here.",
      fr: "Vous voilà à la moitié de votre séjour. Avez-vous besoin de quelque chose, par exemple de serviettes propres ou de draps ? Dites-le-nous ici.",
      es: "Ya ha pasado la mitad de su estancia. ¿Necesita algo, por ejemplo toallas limpias o un cambio de sábanas? Díganoslo aquí.",
      pt: "Está a meio da sua estadia. Precisa de alguma coisa, como toalhas limpas ou uma troca de lençóis? Diga-nos aqui.",
      it: "siete a metà del vostro soggiorno. Vi serve qualcosa, per esempio asciugamani puliti o un cambio di lenzuola? Scrivetecelo qui.",
      de: "die Hälfte Ihres Aufenthalts ist vorbei. Brauchen Sie etwas, zum Beispiel frische Handtücher oder neue Bettwäsche? Schreiben Sie uns einfach hier.",
      nl: "U bent halverwege uw verblijf. Hebt u iets nodig, zoals schone handdoeken of schoon beddengoed? Laat het ons hier weten.",
      ar: "وصلتم إلى منتصف إقامتكم. هل تحتاجون إلى شيء، مثل مناشف نظيفة أو تغيير أغطية السرير؟ أخبرونا هنا.",
    }),
  },
  {
    key: "welcome",
    trigger: "checked_in",
    usual: false,
    texts: letter({
      en: `Welcome to {{property.name}}! We hope you like it.\n\n${WIFI.en}\n\nIf you need anything, write to us here at any time.`,
      fr: `Bienvenue à {{property.name}} ! Nous espérons que vous vous y plairez.\n\n${WIFI.fr}\n\nSi vous avez besoin de quoi que ce soit, écrivez-nous ici à tout moment.`,
      es: `Le damos la bienvenida a {{property.name}}. Esperamos que se sienta como en casa.\n\n${WIFI.es}\n\nSi necesita algo, escríbanos aquí en cualquier momento.`,
      pt: `Damos-lhe as boas-vindas a {{property.name}}. Esperamos que goste.\n\n${WIFI.pt}\n\nSe precisar de alguma coisa, escreva-nos aqui a qualquer hora.`,
      it: `benvenuti! Speriamo che {{property.name}} vi piaccia.\n\n${WIFI.it}\n\nSe vi serve qualcosa, scriveteci qui in qualsiasi momento.`,
      de: `herzlich willkommen! Wir hoffen, es gefällt Ihnen bei uns ({{property.name}}).\n\n${WIFI.de}\n\nWenn Sie etwas brauchen, schreiben Sie uns jederzeit hier.`,
      nl: `Welkom in {{property.name}}! We hopen dat het u bevalt.\n\n${WIFI.nl}\n\nHebt u iets nodig, schrijf ons dan gerust hier.`,
      ar: `أهلًا بكم في {{property.name}}! نأمل أن يعجبكم المكان.\n\n${WIFI.ar}\n\nإذا احتجتم إلى أي شيء فاكتبوا لنا هنا في أي وقت.`,
    }),
  },
  {
    key: "cancelled",
    trigger: "booking_cancelled",
    quietHours: NIGHT,
    usual: false,
    texts: letter({
      en: "Your booking at {{property.name}} from {{booking.arrival}} to {{booking.departure}} is cancelled. We are sorry that it did not work out, and we would be glad to have you another time.",
      fr: "Votre réservation à {{property.name}} du {{booking.arrival}} au {{booking.departure}} est annulée. C'est dommage, et nous serions heureux de vous accueillir une autre fois.",
      es: "Su reserva en {{property.name}} del {{booking.arrival}} al {{booking.departure}} está cancelada. Sentimos que no haya podido ser y nos encantaría recibirle en otra ocasión.",
      pt: "A sua reserva em {{property.name}} de {{booking.arrival}} a {{booking.departure}} está cancelada. Temos pena que não tenha dado certo e esperamos por si noutra ocasião.",
      it: "la vostra prenotazione presso {{property.name}} da {{booking.arrival}} a {{booking.departure}} è cancellata. Ci dispiace che non sia andata e saremo felici di accogliervi un'altra volta.",
      de: "Ihre Buchung ({{property.name}}, von {{booking.arrival}} bis {{booking.departure}}) ist storniert. Schade, dass es nicht geklappt hat. Wir würden uns freuen, Sie ein anderes Mal zu begrüßen.",
      nl: "Uw boeking in {{property.name}} van {{booking.arrival}} tot {{booking.departure}} is geannuleerd. Jammer dat het niet doorgaat. We ontvangen u graag een andere keer.",
      ar: "أُلغي حجزكم في {{property.name}} من {{booking.arrival}} إلى {{booking.departure}}. يؤسفنا أن الأمر لم يتم، ونأمل أن نستقبلكم في مرة أخرى.",
    }),
  },
  {
    key: "inquiry",
    trigger: "inquiry_received",
    usual: false,
    texts: letter({
      en: "Thank you for your interest in {{property.name}}. Your message has arrived, and one of us will answer you shortly.",
      fr: "Merci de votre intérêt pour {{property.name}}. Votre message est bien arrivé et l'un de nous vous répond très vite.",
      es: "Gracias por su interés en {{property.name}}. Su mensaje ha llegado y uno de nosotros le responderá en breve.",
      pt: "Obrigado pelo seu interesse em {{property.name}}. A sua mensagem chegou e um de nós responde-lhe em breve.",
      it: "grazie per l'interesse per {{property.name}}. Il vostro messaggio è arrivato e uno di noi vi risponderà a breve.",
      de: "vielen Dank für Ihr Interesse ({{property.name}}). Ihre Nachricht ist angekommen, und jemand von uns antwortet Ihnen in Kürze.",
      nl: "Bedankt voor uw interesse in {{property.name}}. Uw bericht is aangekomen en een van ons antwoordt u binnenkort.",
      ar: "شكرًا لاهتمامكم بحجز {{property.name}}. وصلت رسالتكم وسيرد عليكم أحدنا قريبًا.",
    }),
  },
  {
    key: "outside_hours",
    trigger: "message_outside_hours",
    quietHours: { from: "21:00", to: "08:00" },
    usual: false,
    texts: letter({
      en: "Thank you for your message. It has reached us outside our hours, and one of us will answer as soon as we are back.\n\nIf it cannot wait, call {{property.contact_phone?}}.",
      fr: "Merci pour votre message. Il nous est parvenu en dehors de nos horaires, et l'un de nous vous répondra dès notre retour.\n\nSi cela ne peut pas attendre, appelez le {{property.contact_phone?}}.",
      es: "Gracias por su mensaje. Nos ha llegado fuera de nuestro horario y uno de nosotros le responderá en cuanto volvamos.\n\nSi no puede esperar, llame al {{property.contact_phone?}}.",
      pt: "Obrigado pela sua mensagem. Chegou fora do nosso horário e um de nós responde-lhe assim que voltarmos.\n\nSe não puder esperar, ligue para {{property.contact_phone?}}.",
      it: "grazie per il vostro messaggio. È arrivato fuori dal nostro orario e uno di noi vi risponderà appena torniamo.\n\nSe non può aspettare, chiamate il {{property.contact_phone?}}.",
      de: "vielen Dank für Ihre Nachricht. Sie ist außerhalb unserer Zeiten angekommen, und jemand von uns antwortet Ihnen, sobald wir wieder da sind.\n\nWenn es nicht warten kann, rufen Sie {{property.contact_phone?}} an.",
      nl: "Bedankt voor uw bericht. Het is buiten onze uren binnengekomen en een van ons antwoordt zodra we er weer zijn.\n\nKan het niet wachten, bel dan {{property.contact_phone?}}.",
      ar: "شكرًا لرسالتكم. وصلتنا خارج ساعات عملنا، وسيرد عليكم أحدنا فور عودتنا.\n\nإذا كان الأمر لا يحتمل الانتظار فاتصلوا بالرقم {{property.contact_phone?}}.",
    }),
  },
];

export const readyMade = (key: string): ReadyMade | null =>
  READY_MADE.find((m) => m.key === key) ?? null;
