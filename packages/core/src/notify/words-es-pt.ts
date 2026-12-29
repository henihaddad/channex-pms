import type { NoticeWords } from "./words.js";

/**
 * Spanish and Portuguese, for whoever works with a link of their own (spec 08 §8.7a). The office
 * reads the console in the languages it has; the words for its kinds are here too, so that no
 * notice is ever half in English.
 */
export const es: NoticeWords = {
  someone: "Un huésped",
  direct: "directo",
  nights: { one: "{n} noche", other: "{n} noches" },
  bookingNew: "Reserva nueva: {place}",
  bookingsNew: { one: "{n} reserva nueva", other: "{n} reservas nuevas" },
  bookingChanged: {
    title: "Reserva modificada: {place}",
    dates: "{dates} en lugar de {was}",
    amount: "{amount} en lugar de {was}",
  },
  bookingCancelled: {
    title: "Reserva cancelada: {place}",
    free: "Esas noches vuelven a estar libres.",
  },
  bookingUnplaced: {
    title: "Reserva sin habitación: {place}",
    act: "Elige su habitación; si no, esas noches pueden venderse dos veces.",
  },
  bookingUnread: {
    title: "Aquí falta una reserva: {place}",
    changed: "Aquí falta un cambio de reserva: {place}",
    cancelled: "Aquí falta una cancelación: {place}",
    act: "No hemos podido leerla. Mantén cerradas esas noches hasta que llegue.",
    look: "No hemos podido leerla. Compruébala en el canal.",
    cancelledAct: "No hemos podido leerla, así que esas noches aún parecen reservadas aquí.",
    again: "Lo intentamos cada minuto.",
  },
  doubleBooked: {
    title: "Reservado dos veces: {place}",
    act: "Cambia de lugar una de las estancias antes de que lleguen los huéspedes.",
    elsewhere:
      "Uno de los huéspedes reservó en {who}. Cambia de lugar al otro o cancela la estancia allí.",
    bothElsewhere:
      "Otros dos sitios vendieron las mismas noches. Cancela allí una de las estancias.",
    closed: "Reservado cuando estaba cerrado: {place}",
    closedAct: "El huésped viene igualmente. Cambia de lugar la estancia o abre las noches.",
  },
  barredGuest: {
    title: "Ha reservado un huésped que no quieres volver a recibir: {place}",
    act: "La reserva recuerda el motivo y lo que puedes hacer ahora.",
    maybe: "Reserva a nombre de un huésped que no quieres volver a recibir: {place}",
    compare: "Puede ser otra persona. Compara las dos en la reserva.",
  },
  requestNew: {
    inquiry: "Pregunta antes de reservar: {place}",
    request: "Solicitud de reserva: {place}",
    change: "Quiere cambiar una reserva: {place}",
    until: "Responde antes de: {until}.",
  },
  requestEnding: {
    title: "Responde antes de {time}: {place}",
    body: "{guest}, {dates}. Después, la solicitud se pierde.",
  },
  message: {
    title: "{guest} · {place}",
    file: "Ha enviado una foto o un archivo.",
    goes: "La respuesta sale sola a las {time}.",
    covered: "Ha escrito un mensaje.",
  },
  waiting: { title: "{guest} sigue esperando una respuesta", since: "{place}, desde {time}" },
  review: {
    hidden: "{guest} ha valorado {place}",
    hiddenBody: "Podrás leerlo cuando hayas escrito tu propia reseña del huésped.",
  },
  paymentIn: "Pago recibido: {amount}",
  cardRefused: {
    title: "Tarjeta rechazada: {amount}",
    link: "El huésped tiene un enlace para pagar con otra tarjeta.",
    again: "Lo intentamos otra vez mañana.",
    last: "No lo intentamos más. Pide otra tarjeta.",
    deposit: "La fianza sigue pendiente: el huésped puede dejarla con otra tarjeta.",
  },
  paymentReturned: {
    title: "Pago devuelto: {amount}",
    byHand: "Pago por devolver: {amount}",
    gone: "Llegó cuando otra persona ya tenía el alojamiento, así que no hay nada reservado.",
    twice: "La estancia se había pagado dos veces. La reserva sigue en pie.",
    refused:
      "La pasarela de pago no quiso devolverlo: hazlo desde tu cuenta allí o de otra manera.",
  },
  refundRefused: {
    title: "El reembolso no se ha hecho: {amount}",
    deposit: "La fianza no se ha devuelto: {amount}",
    silent: "Reembolso por comprobar: {amount}",
    act: "El huésped todavía tiene que recibirlo. Inténtalo de nuevo o devuélveselo de otra manera.",
    look: "La pasarela de pago nunca confirmó si se devolvió. Míralo primero allí.",
  },
  payoutFailed: {
    title: "Ha fallado el pago a {who}",
    why: {
      never_sent: "Nunca se envió, así que no se ha pagado nada.",
      no_destination: "Faltan los datos bancarios de este propietario.",
      account_closed: "La cuenta bancaria del propietario está cerrada.",
      reversed: "La transferencia ha vuelto.",
      balance_insufficient: "Todavía no hay dinero suficiente en tu cuenta de pagos.",
    },
  },
  channelStopped: {
    title: "{place} no se vende en {channel}",
    off: "Allí se cortó la conexión. Vuelve a conectarla para recibir reservas.",
    listing: "El anuncio se desconectó. Vuelve a conectarlo para recibir reservas.",
    refused:
      "{channel} rechaza nuestro acceso: los precios y las noches libres ya no llegan. Vuelve a conectar la cuenta.",
    gone: "La conexión ya no existe en el gestor de canales. Vuelve a crearla.",
  },
  channelEnding: {
    channel: "{place}: la conexión con {channel} termina el {day}",
    channelBody: "Lleva semanas apagada y se va a borrar. Enciéndela si todavía vendes allí.",
    place: "{place} sale del gestor de canales el {day}",
    placeBody: "No tiene ningún canal activo. Conecta uno o archiva el alojamiento.",
  },
  syncRefused: {
    title: "Los canales no están al día: {place}",
    body: "Cambios rechazados: {n}. El estado de sincronización muestra qué noches y por qué.",
  },
  calendarUnreadable: {
    title: "No se puede leer el calendario de {who}: {place}",
    body: "Las noches que conocemos siguen cerradas. Las reservas nuevas de allí no cierran noches aquí.",
  },
  changeoverOpen: {
    title: "Nadie para limpiar {place}",
    body: "{day}: un huésped se va y el siguiente llega a las {time}.",
  },
  cleanDeclined: { title: "{who} no puede limpiar {place}", nobody: "Ahora no la tiene nadie." },
  placeReady: {
    title: "{place} está listo",
    done: "{who} terminó a las {time}",
    next: "próximo huésped: {day}, {time}",
  },
  problem: { title: "Problema: {place}", said: "{who}: {words}" },
  repairDone: "Reparado: {place}",
  ownerBlocked: {
    title: "{who} ha bloqueado noches: {place}",
    body: "{dates}. Ya no están a la venta.",
  },
  ownerDispute: "{who} no está de acuerdo con un extracto",
  cleanGiven: {
    title: "Limpieza nueva: {place}",
    sameDay: "El próximo huésped llega el mismo día.",
  },
  cleansGiven: { one: "{n} limpieza nueva", other: "{n} limpiezas nuevas" },
  cleansFirst: "La primera: {place}, {when}",
  cleanFrom: "desde las {time}",
  cleanAsk: "Hola, {name}: ¿puede limpiar {place} el {day}, {hours}? Responda sí o no aquí:",
  cleanChanged: {
    title: "Limpieza modificada: {place}",
    body: "Ahora {now}. Antes era {was}.",
  },
  cleanGone: {
    title: "Esta limpieza ya no es suya: {place}",
    unneeded: "{when}. Ya no hace falta.",
    other: "{when}. La hace otra persona.",
  },
  cleansGone: { one: "{n} limpieza ya no es suya", other: "{n} limpiezas ya no son suyas" },
  dayAhead: {
    tomorrow: "Mañana: {what}",
    today: "Hoy: {what}",
    on: "{day}: {what}",
    answer: "Responda sí o no.",
  },
  dayCleans: { one: "{n} limpieza", other: "{n} limpiezas" },
  dayAnswers: {
    one: "{n} todavía espera su respuesta.",
    other: "{n} todavía esperan su respuesta.",
  },
  cleanDay: {
    hello: "Hola, {name}. Sus limpiezas del {day}:",
    answer: "Responda sí o no aquí:",
    more: "Todos los detalles están aquí:",
  },
  repairGiven: "Reparación para usted: {place}",
  topics: {
    bookings: "Reservas",
    requests: "Solicitudes",
    messages: "Mensajes",
    reviews: "Reseñas",
    money: "Dinero",
    channels: "Canales",
    cleaning: "Limpieza",
    ready: "Alojamientos listos",
    problems: "Problemas",
    owners: "Propietarios",
    my_work: "Su trabajo",
  },
  many: { one: "{n} novedad", other: "{n} novedades" },
  more: { other: "{first}, y {n} más" },
  mail: {
    title: "Novedades para usted",
    lead: "Todavía no las ha abierto.",
    open: "Abrir",
    see: "Abrir {product}",
    why: "Recibe este correo porque aún no lo había visto en {product}.",
    choose: "Elegir lo que recibe",
  },
  test: {
    title: "Funciona",
    body: "Así le llegarán los avisos a este dispositivo.",
  },
};

export const pt: NoticeWords = {
  someone: "Um hóspede",
  direct: "direta",
  nights: { one: "{n} noite", other: "{n} noites" },
  bookingNew: "Nova reserva: {place}",
  bookingsNew: { one: "{n} nova reserva", other: "{n} novas reservas" },
  bookingChanged: {
    title: "Reserva alterada: {place}",
    dates: "{dates} em vez de {was}",
    amount: "{amount} em vez de {was}",
  },
  bookingCancelled: {
    title: "Reserva cancelada: {place}",
    free: "Estas noites voltam a estar livres.",
  },
  bookingUnplaced: {
    title: "Reserva sem quarto: {place}",
    act: "Escolha o quarto; caso contrário, estas noites podem ser vendidas duas vezes.",
  },
  bookingUnread: {
    title: "Falta aqui uma reserva: {place}",
    changed: "Falta aqui uma alteração de reserva: {place}",
    cancelled: "Falta aqui um cancelamento: {place}",
    act: "Não conseguimos lê-la. Mantenha estas noites fechadas até ela chegar.",
    look: "Não conseguimos lê-la. Confirme-a no canal.",
    cancelledAct: "Não conseguimos lê-lo, por isso estas noites ainda parecem reservadas aqui.",
    again: "Tentamos de novo a cada minuto.",
  },
  doubleBooked: {
    title: "Reservado duas vezes: {place}",
    act: "Mude uma das estadias antes de os hóspedes chegarem.",
    elsewhere: "Um dos hóspedes reservou em {who}. Mude o outro ou cancele lá a estadia.",
    bothElsewhere: "Dois outros sites venderam as mesmas noites. Cancele lá uma das estadias.",
    closed: "Reservado quando estava fechado: {place}",
    closedAct: "O hóspede vem na mesma. Mude a estadia ou volte a abrir as noites.",
  },
  barredGuest: {
    title: "Reservou um hóspede que não quer voltar a receber: {place}",
    act: "A reserva lembra o motivo e o que pode fazer agora.",
    maybe: "Reserva em nome de um hóspede que não quer voltar a receber: {place}",
    compare: "Pode ser outra pessoa. Compare as duas na reserva.",
  },
  requestNew: {
    inquiry: "Pergunta antes de reservar: {place}",
    request: "Pedido de reserva: {place}",
    change: "Quer alterar uma reserva: {place}",
    until: "Responda até: {until}.",
  },
  requestEnding: {
    title: "Responda até {time}: {place}",
    body: "{guest}, {dates}. Depois disso, o pedido perde-se.",
  },
  message: {
    title: "{guest} · {place}",
    file: "Enviou uma foto ou um ficheiro.",
    goes: "A resposta sai sozinha às {time}.",
    covered: "Escreveu uma mensagem.",
  },
  waiting: { title: "{guest} ainda espera uma resposta", since: "{place}, desde {time}" },
  review: {
    hidden: "{guest} avaliou {place}",
    hiddenBody: "Pode lê-la depois de escrever a sua própria avaliação do hóspede.",
  },
  paymentIn: "Pagamento recebido: {amount}",
  cardRefused: {
    title: "Cartão recusado: {amount}",
    link: "O hóspede tem uma ligação para pagar com outro cartão.",
    again: "Tentamos de novo amanhã.",
    last: "Não tentamos mais. Peça outro cartão.",
    deposit: "A caução continua por pagar: o hóspede pode deixá-la com outro cartão.",
  },
  paymentReturned: {
    title: "Pagamento devolvido: {amount}",
    byHand: "Pagamento por devolver: {amount}",
    gone: "Chegou quando o alojamento já era de outra pessoa, por isso nada ficou reservado.",
    twice: "A estadia tinha sido paga duas vezes. A reserva mantém-se.",
    refused:
      "O processador de pagamentos não o quis devolver: faça-o na sua conta lá ou de outra forma.",
  },
  refundRefused: {
    title: "O reembolso não foi feito: {amount}",
    deposit: "A caução não foi devolvida: {amount}",
    silent: "Reembolso por verificar: {amount}",
    act: "O hóspede ainda tem este valor a receber. Tente de novo ou devolva-o de outra forma.",
    look: "O processador de pagamentos nunca confirmou se foi devolvido. Veja primeiro lá.",
  },
  payoutFailed: {
    title: "O pagamento a {who} falhou",
    why: {
      never_sent: "Nunca foi enviado, por isso nada foi pago.",
      no_destination: "Faltam os dados bancários deste proprietário.",
      account_closed: "A conta bancária do proprietário está encerrada.",
      reversed: "A transferência voltou para trás.",
      balance_insufficient: "Ainda não há dinheiro suficiente na sua conta de pagamentos.",
    },
  },
  channelStopped: {
    title: "{place} não está à venda em {channel}",
    off: "A ligação foi desligada lá. Volte a ligá-la para receber reservas.",
    listing: "O anúncio foi desligado. Volte a ligá-lo para receber reservas.",
    refused:
      "{channel} recusa o nosso acesso: os preços e as noites livres já não chegam lá. Volte a ligar a conta.",
    gone: "A ligação já não existe no gestor de canais. Volte a criá-la.",
  },
  channelEnding: {
    channel: "{place}: a ligação a {channel} termina a {day}",
    channelBody: "Está desligada há semanas e vai ser apagada. Ligue-a se ainda vende lá.",
    place: "{place} sai do gestor de canais a {day}",
    placeBody: "Nenhum canal está ativo. Ligue um ou arquive o alojamento.",
  },
  syncRefused: {
    title: "Os canais não estão atualizados: {place}",
    body: "Alterações recusadas: {n}. O estado da sincronização mostra as noites e o motivo.",
  },
  calendarUnreadable: {
    title: "Não é possível ler o calendário {who}: {place}",
    body: "As noites que conhecemos continuam fechadas. As novas reservas de lá não fecham noites aqui.",
  },
  changeoverOpen: {
    title: "Ninguém para limpar {place}",
    body: "{day}: um hóspede sai e o seguinte chega às {time}.",
  },
  cleanDeclined: { title: "{who} não pode limpar {place}", nobody: "Agora ninguém a tem." },
  placeReady: {
    title: "{place} está pronto",
    done: "{who} terminou às {time}",
    next: "próximo hóspede: {day}, {time}",
  },
  problem: { title: "Problema: {place}", said: "{who}: {words}" },
  repairDone: "Reparado: {place}",
  ownerBlocked: {
    title: "{who} bloqueou noites: {place}",
    body: "{dates}. Já não estão à venda.",
  },
  ownerDispute: "{who} contesta um extrato",
  cleanGiven: {
    title: "Nova limpeza: {place}",
    sameDay: "O próximo hóspede chega no mesmo dia.",
  },
  cleansGiven: { one: "{n} nova limpeza", other: "{n} novas limpezas" },
  cleansFirst: "A primeira: {place}, {when}",
  cleanFrom: "a partir das {time}",
  cleanAsk:
    "Olá, {name}! Pode fazer a limpeza de {place}, {day}, {hours}? Responda sim ou não aqui:",
  cleanChanged: { title: "Limpeza alterada: {place}", body: "Agora {now}. Antes era {was}." },
  cleanGone: {
    title: "Esta limpeza já não é sua: {place}",
    unneeded: "{when}. Já não é necessária.",
    other: "{when}. Outra pessoa trata dela.",
  },
  cleansGone: { one: "{n} limpeza já não é sua", other: "{n} limpezas já não são suas" },
  dayAhead: {
    tomorrow: "Amanhã: {what}",
    today: "Hoje: {what}",
    on: "{day}: {what}",
    answer: "Responda sim ou não.",
  },
  dayCleans: { one: "{n} limpeza", other: "{n} limpezas" },
  dayAnswers: {
    one: "{n} ainda espera a sua resposta.",
    other: "{n} ainda esperam a sua resposta.",
  },
  cleanDay: {
    hello: "Olá, {name}! As suas limpezas de {day}:",
    answer: "Responda sim ou não aqui:",
    more: "Todos os detalhes estão aqui:",
  },
  repairGiven: "Reparação para si: {place}",
  topics: {
    bookings: "Reservas",
    requests: "Pedidos",
    messages: "Mensagens",
    reviews: "Avaliações",
    money: "Dinheiro",
    channels: "Canais",
    cleaning: "Limpeza",
    ready: "Alojamentos prontos",
    problems: "Problemas",
    owners: "Proprietários",
    my_work: "O seu trabalho",
  },
  many: { one: "{n} novidade", other: "{n} novidades" },
  more: { other: "{first}, e mais {n}" },
  mail: {
    title: "Novidades para si",
    lead: "Ainda não as abriu.",
    open: "Abrir",
    see: "Abrir {product}",
    why: "Recebe este e-mail porque ainda não tinha visto isto em {product}.",
    choose: "Escolher o que recebe",
  },
  test: {
    title: "Funciona",
    body: "É assim que os avisos chegam a este dispositivo.",
  },
};
