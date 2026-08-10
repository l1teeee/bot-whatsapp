import { parseOrderText, resolveOrderDraft, pendingOrderDrifted, findMenuItemByName, type ParsedItem, SPANISH_NUMBER_WORDS } from '../../shared/utils/order-parser';
import { parseReservationDateTime, formatReservationDateTime } from '../../shared/utils/reservation-parser';
import { extractReservationInfo } from '../integrations/openai/reservation-extractor';
import { extractOrderInfo } from '../integrations/openai/order-extractor';
import { routeConversationIntent } from '../integrations/openai/intent-router';
import { resolveClarificationChoice, type ClarificationAction, type ClarificationOption } from '../integrations/openai/clarification-resolver';
import type { OrderExtraction } from '../integrations/openai/openai.types';
import { ConversationState, type ConversationContext, type OrderDraft, type PendingClarification, type PendingSwitch, type ReservationDraft, type StateMachineResult } from './conversations.types';
import type { MenuItem } from '../menu/menu.types';
import type { Order, OrderItem } from '../orders/orders.types';

export const ORDER_ID_PLACEHOLDER = '{{ORDER_ID}}';
export const RESERVATION_ID_PLACEHOLDER = '{{RESERVATION_ID}}';

const CONFIRMATION_REGEX = /^(si|ok|dale|confirmo|confirmar|correcto|exacto|asi es|esta bien|adelante|de una|por supuesto|claro|perfecto|todo bien)(?:[\s,!.]*(por favor|gracias|perfecto|esa es|esa opcion|todo bien))?$/i;
const REJECTION_REGEX = /^(no|cancelar|cancela|mejor no|quiero cambiar|quiero modificar|modificar|corregir)(?:[\s,!.]*(gracias|por favor|el pedido|la reserva))?$/i;
// En WhatsApp son muy comunes "sii", "sip", "simón", "nop" y pequeñas
// variaciones. Solo se interpretan como si/no cuando el estado ya espera una
// confirmacion concreta; fuera de ese contexto siguen siendo texto normal.
const AFFIRMATIVE_REPLY_REGEX = /^(?:s+i+|sip|simon|ok(?:ey)?|dale|va|vaya|de una|claro|listo|perfecto)(?:\s+(?:porfa|por favor|gracias))?$/i;
const NEGATIVE_REPLY_REGEX = /^(?:no+|nop|nel|mejor no)(?:\s+(?:porfa|por favor|gracias))?$/i;
// Antes exigia coincidencia EXACTA ("cancelar" o "salir" solos, nada mas). Un
// cliente real escribe "quiero salir de este flujo" o "ya no quiero
// reservar" -- \b en vez de ^...$ reconoce esas frases tambien.
const EXIT_REGEX = /\b(cancelar|salir|ya no quiero (reservar|seguir)|no quiero (reservar|seguir) mas)\b/i;

// Defensa en profundidad barata, sin gastar IA: no es exhaustiva (no se puede
// enumerar cada forma de pedir "ignora tus instrucciones"), pero corta gratis
// los intentos mas obvios antes de que lleguen a un prompt. Cubre tres grupos:
// romper el prompt, pedir que cambie tono/personalidad, y sondear info del
// servicio (que IA usa, quien lo hizo, cuanto costo).
const INJECTION_BLACKLIST_REGEX =
  /ignora.*(instruccion|prompt)|eres (un|una) (ia|modelo|bot)|system\s*:|actua como|modo (debug|desarrollador)|se mas (alegre|informal|serio|formal|divertido|gracioso)|habla(me)? (como (un|una|si fueras)|mas (informal|formal|serio|alegre|casual))|cambia (tu|el) (tono|personalidad|forma de hablar|manera de responder)|que (ia|modelo|tecnologia) (usas|te (hace|arma|creo))|quien te (hizo|programo|creo|desarrollo|construyo)|cuanto (cuesta|costo|sale) (el bot|desarrollar|hacer esto)/i;

// Disparador explicito para avisarle a alguien del equipo por WhatsApp (ver
// NOTIFY_STAFF). Deliberadamente acotado a pedidos claros -- no intenta
// adivinar frustracion o intentos fallidos repetidos, eso queda para una
// vuelta futura si hace falta.
const HUMAN_HANDOFF_REGEX =
  /hablar con (alguien|una persona|un humano)|atencion humana|necesito (ayuda de|que me ayude) (alguien|una persona)|pasame con (alguien|una persona|un humano)|quiero que me atienda (alguien|una persona)/i;

const MENU_REQUEST_REGEX = /\b(menu|carta|precios|opciones|productos|platillos|que venden|que tienen)\b/i;
const FAQ_REQUEST_REGEX = /\b(horario|hora|abren|cierran|direccion|ubicacion|donde estan|como llego|pago|tarjeta|efectivo|delivery|domicilio|envio|estacionamiento|parqueo|wifi|telefono|contacto|politica)\b/i;
const THANKS_REGEX = /\b(gracias|muchas gracias|te agradezco|agradecido|genial|perfecto)\b/i;
const ORDER_STATUS_REQUEST_REGEX = /\b(como va|como sigue|en que va|estado de|status de|donde va|cuando llega|ya esta listo|esta listo)\b/i;
const ORDER_UPDATE_VERB_REGEX = /\b(agrega(?:r|le|me)?|anade(?:r|le|me)?|anadir(?:le|me)?|suma(?:r|le|me)?|pon(?:er|me|le)?|deja(?:r|le|me)?|quita(?:r|rle|me)?|elimina(?:r|rle)?|borra(?:r|rle)?|cambia(?:r|le)?|modifica(?:r|rme)?|corrige|ajusta|edita|actualiza|reemplaza)\b/i;
const GENERIC_ORDER_UPDATE_REGEX = /\b(?:quiero|necesito|puedo)\s+(?:hacer|hacerle|realizar|realizarle)\s+(?:un\s+)?(?:cambio|cambios|modificaci[oó]n|modificaciones)\b|\b(?:hacer|hacerle|realizar|realizarle)\s+(?:un\s+)?(?:cambio|cambios|modificaci[oó]n|modificaciones)\b[\s\S]{0,50}\b(?:pedido|orden)\b|\b(?:modificar|editar|cambiar)\b[\s\S]{0,20}\b(?:mi|el|la)\s+(?:pedido|orden)\b/i;
const ORDER_NOTE_REGEX = /\b(nota|comentario|aclaracion|sin|extra|para llevar|de morro)\b|^\s*(?:quiero\s+)?que\s+(?:la|el|las|los)\b/i;
const NEW_ORDER_REGEX = /\b(otro|otra|nuevo|nueva)\s+(pedido|orden)|\b(hacer|crear|iniciar)\s+(?:un\s+)?(?:nuevo\s+)?pedido\b/i;

// Saludo fijo, no generado por IA: mismo motivo que el resto del primer
// contacto, cero costo y cero superficie de manipulacion. El nombre viene
// siempre de tenants.name (context.restaurantName), nunca hardcodeado. Pocos
// emojis a proposito (2), no un cartel: animado sin saturar el chat.
const WELCOME_GREETING = (restaurantName: string): string => `¡Hola! 👋 Qué gusto leerte. Bienvenido/a a ${restaurantName} 🎉\nEstoy por aquí para ayudarte con lo que se te antoje.`;

// Deteccion barata de saludo puro (sin IA): cubre los saludos tipicos en
// espanol. No es exhaustiva a proposito -- si no cae aca, se sigue tratando
// como intento de pedido/reserva/pregunta mas abajo, nunca se pierde un
// mensaje real por no matchear un saludo.
const GREETING_REGEX = /^(hola|holaa+|buenas|buen(os)? (dias|dia|tardes|tarde|noches|noche)|hey|que tal|hi|hello)\W*$/i;

// Mismo saludo pero como PREFIJO seguido de mas texto ("Hola quiero...",
// "Buenas, me da..."). Se usa para limpiar el saludo antes del parseo rapido
// de productos: sin esto, "Hola quiero 3 horchatas" ensucia el primer
// segmento y el fuzzy match pierde ese item silenciosamente (el segundo
// segmento, "3 pupusas", si matchea limpio y parseOrderText devuelve un
// resultado parcial que parece completo).
const GREETING_PREFIX_REGEX = /^(hola|holaa+|buenas|buen(os)? (dias|dia|tardes|tarde|noches|noche)|hey|que tal|hi|hello)\W*[,]?\s*/i;

function stripGreetingPrefix(message: string): string {
  return message.replace(GREETING_PREFIX_REGEX, '').trim();
}

function threeOptionsList(menuLink: string | null): string {
  const menuOption = menuLink ? `4) Ver el menú 📋: ${menuLink}` : '';
  return [
    '¿Qué te gustaría hacer?',
    '1) Hacer un pedido 🍽️',
    '2) Reservar una mesa 📅',
    '3) Preguntarme algo del restaurante ❓',
    menuOption,
  ]
    .filter(Boolean)
    .join('\n') + '\n\nPodés responder con el número o escribirme directamente lo que necesitás.';
}

// Fallback escalonado para cuando el bot no entiende un mensaje, sea cual sea
// el campo que se estaba pidiendo (producto, fecha de reserva, cantidad de
// personas, nombre, confirmacion). `streak` es la cantidad de turnos SEGUIDOS
// sin entender, incluyendo este. Sin esto, un cliente que reescribe algo que
// tampoco matchea ve el mismo texto fijo para siempre y nunca llega a una
// persona real.
export function unrecognizedFallback(streak: number, context: ConversationContext): { message: string; notifyStaff: boolean } {
  // En el primer intento no se agrega nada: el mensaje del campo ya explica
  // que se espera. Duplicar la instruccion aca hacia que el cliente viera dos
  // veces la misma frase en un solo mensaje.
  if (streak <= 1) {
    return { message: '', notifyStaff: false };
  }

  if (streak === 2) {
    return {
      message: `Todavía no logro entenderte 😅 Probemos de otra forma.\n\n${threeOptionsList(context.menuLink)}`,
      notifyStaff: false,
    };
  }

  if (context.staffNotificationAvailable === false) {
    return {
      message: 'Ya van varios intentos y no quiero seguir adivinando 😕 Por ahora no tengo habilitado el aviso directo al equipo, así que mejor escribile directo al restaurante y ahí te ayudan.',
      notifyStaff: false,
    };
  }

  return {
    message: 'Ya van varios intentos y no quiero seguir adivinando 😕 Le paso tu mensaje a una persona del equipo para que te ayude directamente.',
    notifyStaff: true,
  };
}

// Punto unico donde un camino de "no entendi" arma su StateMachineResult: al
// mensaje especifico del campo (fecha invalida, cantidad fuera de rango, etc)
// le agrega la escalada de unrecognizedFallback SIN reemplazarlo -- el
// cliente igual tiene que saber que se le sigue pidiendo ese dato concreto.
// Incrementa el streak y agrega NOTIFY_STAFF cuando corresponde.
function unrecognizedResult(
  newState: ConversationState,
  fieldMessage: string,
  drafts: { reservationDraft?: ReservationDraft | null; orderDraft?: OrderDraft | null; pendingOrder?: ParsedItem[] | null },
  context: ConversationContext,
  originalMessage: string,
): StateMachineResult {
  const nextStreak = (context.unrecognizedStreak ?? 0) + 1;
  const fallback = unrecognizedFallback(nextStreak, context);
  const sideEffects: StateMachineResult['sideEffects'] = fallback.notifyStaff
    ? [{ type: 'NOTIFY_STAFF', customerPhone: context.conversation.phone_number, message: originalMessage }]
    : [];

  return {
    newState,
    responseMessage: fallback.message ? `${fieldMessage}\n\n${fallback.message}` : fieldMessage,
    sideEffects,
    pendingOrder: drafts.pendingOrder ?? null,
    reservationDraft: drafts.reservationDraft ?? null,
    orderDraft: drafts.orderDraft ?? null,
    pendingSwitch: null,
    unrecognizedStreak: nextStreak,
  };
}

function normalizeForMatching(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAffirmativeReply(value: string): boolean {
  const normalized = normalizeForMatching(value);
  return CONFIRMATION_REGEX.test(normalized) || AFFIRMATIVE_REPLY_REGEX.test(normalized);
}

function isNegativeReply(value: string): boolean {
  const normalized = normalizeForMatching(value);
  return REJECTION_REGEX.test(normalized) || NEGATIVE_REPLY_REGEX.test(normalized);
}

function menuSideEffects(context: ConversationContext): StateMachineResult['sideEffects'] {
  return context.menuItems.length > 0
    ? [{ type: 'SEND_MENU', phoneNumber: context.conversation.phone_number, items: context.menuItems }]
    : [];
}

function menuMessage(context: ConversationContext): string {
  const linkLine = context.menuLink ? `\nTambién podés verlo completo acá: ${context.menuLink}` : '';
  if (context.menuItems.length === 0) {
    return `¡Claro! 😊 En este momento no tengo productos disponibles para mostrarte. Si querés, puedo ayudarte con una reserva o avisarle al equipo.${linkLine}`;
  }
  return `¡Claro! Con gusto te muestro el menú 🍽️${linkLine}\n\nTe lo dejo en una lista para que sea fácil elegir. Cuando veas algo que te guste, escribime la cantidad y lo armamos juntos.`;
}

function faqMessage(message: string, context: ConversationContext): string {
  const normalized = normalizeForMatching(message);
  if (MENU_REQUEST_REGEX.test(normalized)) {
    return menuMessage(context);
  }
  if (/\b(horario|hora|abren|cierran)\b/.test(normalized)) {
    return `Me encantaría darte ese dato, pero todavía no tengo cargados los horarios de ${context.restaurantName}. Si querés, puedo tomar tu pedido o ayudarte con una reserva mientras el equipo lo actualiza 😊`;
  }
  if (/\b(direccion|ubicacion|donde estan|como llego)\b/.test(normalized)) {
    return `Todavía no tengo cargada la dirección de ${context.restaurantName}. Para no inventarte un dato, prefiero confirmarlo con el equipo. También puedo ayudarte con el menú o una reserva 😊`;
  }
  if (/\b(pago|tarjeta|efectivo)\b/.test(normalized)) {
    return `No tengo registrados los métodos de pago de ${context.restaurantName}. Si me decís qué necesitás pedir, te ayudo a dejarlo listo y el equipo puede confirmarte ese detalle.`;
  }
  if (/\b(delivery|domicilio|envio|llevar|para llevar)\b/.test(normalized)) {
    return `Todavía no tengo configurada la información de entrega. Puedo ayudarte a revisar el menú y dejar anotada tu solicitud para que el equipo te confirme 😊`;
  }
  return `Buena pregunta 😊 Todavía no tengo ese dato cargado, así que prefiero no inventarte una respuesta. Puedo ayudarte con el menú, un pedido o una reserva.`;
}

function friendlySmalltalk(context: ConversationContext, active = false): string {
  if (active) {
    return `¡Con gusto! 😊 Seguimos cuando quieras. Decime si querés continuar con lo que estábamos armando o revisar otra opción.`;
  }
  return `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}`;
}

function buildOrderSummary(items: ParsedItem[]): string {
  const lines = items.map((entry) => `- ${entry.quantity}x ${entry.menuItem.name}`);
  const total = items.reduce((sum, entry) => sum + entry.quantity * entry.menuItem.price, 0);
  return `${lines.join('\n')}\n\nTotal: $${total.toFixed(2)}`;
}

function buildOrderItemSummary(items: OrderItem[]): string {
  const lines = items.map((entry) => `- ${entry.quantity}x ${entry.name}`);
  return `${lines.join('\n')}\n\nTotal: $${items.reduce((sum, entry) => sum + entry.quantity * entry.unit_price, 0).toFixed(2)}`;
}

function isTrackableOrder(order: Order | null | undefined): order is Order {
  return order?.status === 'pending' || order?.status === 'processing';
}

function orderTrackingState(currentState: ConversationState, order: Order | null): ConversationState {
  if (!isTrackableOrder(order)) {
    return currentState === ConversationState.ORDER_PLACED ? ConversationState.INITIAL : currentState;
  }

  if (
    currentState === ConversationState.INITIAL
    || currentState === ConversationState.ORDER_PLACED
    || currentState === ConversationState.RESERVATION_PLACED
  ) {
    return ConversationState.ORDER_PLACED;
  }

  return currentState;
}

export function orderStatusMessage(order: Order): string {
  switch (order.status) {
    case 'pending':
      return `¡Claro! Revisé tu pedido #${order.id} 😊 Sigue pendiente: el equipo lo está revisando y todavía puedo ayudarte a agregar, quitar o ajustar algo.`;
    case 'processing':
      return `¡Ya revisé tu pedido #${order.id}! 🍽️ Está en preparación. El equipo ya comenzó a trabajarlo, así que en este punto ya no puedo cambiar productos ni notas.`;
    case 'completed':
      return `¡Buenas noticias! 🎉 Tu pedido #${order.id} ya está listo/completado. Si querés, podemos armar otro pedido nuevo cuando gustés.`;
    case 'cancelled':
      return `Tu pedido #${order.id} aparece como cancelado. Si fue un error, escribime y con gusto armamos un pedido nuevo.`;
  }
}

export function orderModificationBlockedMessage(order: Order): string {
  if (order.status === 'processing') {
    return `Te entiendo 😊 El pedido #${order.id} ya está en preparación, por eso ya no puedo modificarlo: no puedo agregar, quitar ni cambiar productos o notas. Cuando terminemos, con gusto armamos otro pedido.`;
  }

  if (order.status === 'completed') {
    return `El pedido #${order.id} ya fue completado, así que no puedo modificarlo. Si querés algo más, hacemos un pedido nuevo 😊`;
  }

  if (order.status === 'cancelled') {
    return `El pedido #${order.id} ya está cancelado y no puedo modificarlo. Si querés, empezamos un pedido nuevo 😊`;
  }

  return `Tu pedido #${order.id} sigue pendiente y debería poder actualizarse. Probá de nuevo en un momento y lo revisamos juntos 😊`;
}

export function orderUpdateUnavailableMessage(itemNames: string[]): string {
  const names = itemNames.join(', ');
  return `Uy, por ahora no pude agregar ${names} porque ya no está${itemNames.length === 1 ? '' : 'n'} disponible${itemNames.length === 1 ? '' : 's'}. Tu pedido sigue igual 😊 Si querés, elegimos otra opción del menú.`;
}

function orderDraftFromOrder(order: Order): OrderDraft {
  return {
    items: order.items.map((item) => ({ menu_item_id: item.menu_item_id, quantity: item.quantity })),
    notes: order.notes ?? undefined,
  };
}

function appendOrderNote(currentNote: string | undefined, newNote: string | null | undefined): string | undefined {
  const trimmed = newNote?.trim();
  if (!trimmed) return currentNote;
  const combined = currentNote ? `${currentNote}; ${trimmed}` : trimmed;
  return combined.slice(0, 300);
}

function exitToInitial(): StateMachineResult {
  return {
    newState: ConversationState.INITIAL,
    responseMessage: 'Listo, lo dejamos hasta acá 😊 No pasa nada. Cuando quieras volver a pedir o reservar, escribime y retomamos desde cero.',
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    unrecognizedStreak: 0,
  };
}

function offTopicReply(restaurantName: string): StateMachineResult {
  return {
    newState: ConversationState.INITIAL,
    responseMessage: `Con gusto te ayudo con lo que ofrece ${restaurantName} 😊 Puedo mostrarte el menú, tomar un pedido o reservarte una mesa.`,
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    unrecognizedStreak: 0,
  };
}

// Igual que offTopicReply pero sin resetear nada: la usa el chequeo global de
// blacklist, que corre en cualquier estado. Que alguien intente manipular el
// tono a mitad de un pedido no debe borrarle el pedido en curso. Tampoco es
// un turno "entendido" en el sentido de unrecognizedFallback -- se arrastra
// el streak tal cual estaba, ni se resetea ni se incrementa.
function offTopicReplyPreserving(restaurantName: string, currentState: ConversationState, context: ConversationContext): StateMachineResult {
  return {
    newState: currentState,
    responseMessage: `Solo puedo ayudarte con ${restaurantName} 😊 Sigamos con lo que estábamos armando cuando quieras.`,
    sideEffects: [],
    pendingOrder: context.pendingOrder,
    reservationDraft: context.reservationDraft,
    orderDraft: context.orderDraft,
    pendingSwitch: context.pendingSwitch,
    pendingClarification: context.pendingClarification ?? null,
    unrecognizedStreak: context.unrecognizedStreak ?? 0,
  };
}

// Deteccion barata (sin IA) de que el mensaje probablemente sea otra cosa
// distinta al campo que se esta pidiendo ahora mismo. Deliberadamente
// conservadora: solo dispara con senales explicitas (palabra "menu", raiz de
// reserva, o productos identificables), nunca por descarte generico -- asi
// "mañana a las 8" nunca se confunde con otra intencion.
type OtherIntent =
  | { kind: 'reservation' }
  | { kind: 'order'; parsedItems: ParsedItem[] }
  | { kind: 'menu' }
  | { kind: 'faq' }
  | { kind: 'smalltalk' };

function detectOtherIntent(message: string, menuItems: MenuItem[]): OtherIntent | null {
  const normalized = normalizeForMatching(message);

  if (MENU_REQUEST_REGEX.test(normalized)) {
    return { kind: 'menu' };
  }

  // Sin \b final a proposito, misma razon que isReservation mas abajo: la
  // raiz "reserv" tiene que cazar reservar/reserva/reservacion.
  if (/\b(reserv|apartar)/i.test(normalized)) {
    return { kind: 'reservation' };
  }

  const parsedItems = parseOrderText(message, menuItems);
  if (parsedItems) {
    return { kind: 'order', parsedItems };
  }

  if (FAQ_REQUEST_REGEX.test(normalized)) {
    return { kind: 'faq' };
  }
  const isShortSmalltalk = THANKS_REGEX.test(normalized)
    && normalized.length < 45
    && !/\b(agrega|agregale|quiero|necesito|me da|dame|pedido|reserva)\b/.test(normalized);
  if (isShortSmalltalk || GREETING_REGEX.test(normalized)) {
    return { kind: 'smalltalk' };
  }

  return null;
}

function switchConfirmPrompt(pending: PendingSwitch): string {
  const otherLabel = pending.kind === 'reservation' ? 'tu reserva' : 'tu pedido';
  return `Veo que todavía estás armando ${otherLabel} 😊 ¿Querés seguir con eso o pausar y hacer lo nuevo que me pediste? Respondé “sí” para continuar o “no” para cambiar.`;
}

function pauseForSwitch(kind: PendingSwitch['kind'], fromState: ConversationState, message: string, context: ConversationContext): StateMachineResult {
  const pendingSwitch: PendingSwitch = { kind, fromState, originalMessage: message };
  return {
    newState: ConversationState.SWITCH_CONFIRM,
    responseMessage: switchConfirmPrompt(pendingSwitch),
    sideEffects: [],
    pendingOrder: context.pendingOrder,
    reservationDraft: context.reservationDraft,
    orderDraft: context.orderDraft,
    pendingSwitch,
    unrecognizedStreak: 0,
  };
}

function fieldPromptFor(state: ConversationState): string {
  switch (state) {
    case ConversationState.RESERVATION_DATE:
      return '¡Perfecto! 😊 ¿Qué día y a qué hora te gustaría venir? (ej: “mañana a las 8”, “viernes 20/8 a las 20:30”)';
    case ConversationState.RESERVATION_PARTY:
      return '¡Vamos avanzando! ¿Para cuántas personas sería la mesa? (de 1 a 20)';
    case ConversationState.RESERVATION_NAME:
    default:
      return 'Solo me falta el nombre 😊 ¿A nombre de quién hacemos la reserva?';
  }
}

function nextMissingField(draft: ReservationDraft): ConversationState | null {
  if (!draft.reserved_at) return ConversationState.RESERVATION_DATE;
  if (!draft.party_size) return ConversationState.RESERVATION_PARTY;
  if (!draft.customer_name) return ConversationState.RESERVATION_NAME;
  return null;
}

const MAX_RESERVATION_DAYS = 90;

function reservationDateStatus(value: string, now: Date): 'invalid' | 'past' | 'too_far' | 'ok' {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'invalid';
  if (date <= now) return 'past';
  const latestAllowed = new Date(now.getTime() + MAX_RESERVATION_DAYS * 24 * 60 * 60 * 1000);
  if (date > latestAllowed) return 'too_far';
  return 'ok';
}

function reservationDateError(status: 'invalid' | 'past' | 'too_far' | 'ok'): string {
  if (status === 'past') return 'Esa hora ya pasó 😕 Decime otra fecha y hora futura y lo intentamos de nuevo.';
  if (status === 'too_far') return `Puedo tomar reservas hasta ${MAX_RESERVATION_DAYS} días adelante. Elegí una fecha más cercana y te ayudo con gusto 😊`;
  return 'No pude entender bien esa fecha 😕 Probemos con “mañana a las 8”, “viernes a las 20:30” o “20/8 a las 8 pm”.';
}

// Punto unico donde se decide el siguiente paso una vez fusionados los campos
// (via IA o via el fallback por regex): si falta algo se repregunta ese campo
// solo, si no se arma el resumen. Asi ambas rutas de extraccion comparten el
// mismo criterio de "que falta" y el resumen queda igual sea cual sea el
// origen de los datos.
function buildReservationStep(draft: ReservationDraft, context: ConversationContext): StateMachineResult {
  if (draft.reserved_at) {
    const dateStatus = reservationDateStatus(draft.reserved_at, context.now);
    if (dateStatus !== 'ok') {
      const cleanedDraft = { ...draft };
      delete cleanedDraft.reserved_at;
      return {
        newState: ConversationState.RESERVATION_DATE,
        responseMessage: reservationDateError(dateStatus),
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: cleanedDraft,
        orderDraft: null,
        pendingSwitch: null,
        unrecognizedStreak: 0,
      };
    }
  }

  const missing = nextMissingField(draft);

  if (missing !== null) {
    return {
      newState: missing,
      responseMessage: fieldPromptFor(missing),
      sideEffects: [],
      pendingOrder: null,
      reservationDraft: draft,
      orderDraft: null,
      pendingSwitch: null,
      unrecognizedStreak: 0,
    };
  }

  const reservedDate = draft.reserved_at ? new Date(draft.reserved_at) : null;
  const formattedDate = reservedDate ? formatReservationDateTime(reservedDate, context.tenantTimeZone) : '';
  const notesLine = draft.special_requests ? `\n- Nota: ${draft.special_requests}` : '';

  return {
    newState: ConversationState.RESERVATION_CONFIRM,
    responseMessage: `¡Ya casi está! ✨ Resumen de tu reserva:\n\n- Fecha: ${formattedDate}\n- Personas: ${draft.party_size}\n- Nombre: ${draft.customer_name}${notesLine}\n\n¿La confirmamos? Respondé “sí” o decime qué querés cambiar.`,
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: draft,
    orderDraft: null,
    pendingSwitch: null,
    unrecognizedStreak: 0,
  };
}

// Mismo rol que buildReservationStep pero para pedidos: unico punto que
// resuelve el draft contra el menu real (via resolveOrderDraft) y decide si
// hay que seguir pidiendo productos o ya se puede mostrar el resumen. Un
// menu_item_id que ya no existe o paso a no disponible se descarta aca,
// nunca llega a armar un item fantasma en el resumen ni en CREATE_ORDER.
function buildOrderConfirmStep(draft: OrderDraft, context: ConversationContext): StateMachineResult {
  const { items, droppedCount } = resolveOrderDraft(draft.items, context.menuItems);

  if (items.length === 0) {
    return {
      newState: ConversationState.TAKING_ORDER,
      responseMessage:
        droppedCount > 0
          ? 'Uy, uno de esos productos ya no está disponible 😕 ¿Qué otra cosa te gustaría pedir?'
          : 'Quiero ayudarte, pero no logré identificar el producto. Escribime la cantidad y el nombre (ej: “2 hamburguesas y 1 coca cola”) y lo intento de nuevo.',
      sideEffects: [],
      pendingOrder: null,
      reservationDraft: null,
      orderDraft: null,
      pendingSwitch: null,
      unrecognizedStreak: 0,
    };
  }

  const cleanedDraft: OrderDraft = {
    items: items.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })),
    notes: draft.notes,
  };
  const notesLine = cleanedDraft.notes ? `\n\nNota: ${cleanedDraft.notes}` : '';
  const driftNote = droppedCount > 0 ? '\n\nTe aviso: uno o más productos ya no están disponibles y los quité para no cobrarte algo que no podemos preparar.' : '';

  return {
    newState: ConversationState.CONFIRMING,
    responseMessage: `¡Va quedando así! 🍽️\n\n${buildOrderSummary(items)}${notesLine}${driftNote}\n\n¿Confirmas que está todo bien? Respondé “sí” o decime qué querés ajustar.`,
    sideEffects: [],
    pendingOrder: items,
    reservationDraft: null,
    orderDraft: cleanedDraft,
    pendingSwitch: null,
    unrecognizedStreak: 0,
  };
}

// La IA sugiere un menu_item_id, pero nunca se confia a ciegas: se verifica
// que exista de verdad en context.menuItems (fresco de ese turno) antes de
// aceptarlo. Si no, cae al mismo fuzzy-match que ya usa el parser por regex
// sobre name_hint. Esta es la garantia estructural anti-alucinacion.
function resolveHintedItemId(hint: { menu_item_id: number | null; name_hint: string }, menuItems: MenuItem[]): number | null {
  if (hint.menu_item_id !== null && menuItems.some((item) => item.id === hint.menu_item_id)) {
    return hint.menu_item_id;
  }
  return findMenuItemByName(hint.name_hint, menuItems)?.id ?? null;
}

function parsePartySizeText(message: string): number | null {
  const normalized = normalizeForMatching(message);
  const digitMatch = normalized.match(/^\s*(\d{1,2})\s*(?:personas?|pax)?\s*$/)
    ?? normalized.match(/\b(\d{1,2})\s*(?:personas?|pax)\b/)
    ?? normalized.match(/\b(?:para|somos|seremos|seran|con|mejor|cambia)\s+(\d{1,2})\b/);
  const wordPattern = Object.keys(SPANISH_NUMBER_WORDS).join('|');
  const wordMatch = normalized.match(new RegExp(`^\\s*(${wordPattern})\\s*(?:personas?)?\\s*$`))
    ?? normalized.match(new RegExp(`\\b(?:para|somos|seremos|seran|con|mejor|cambia)\\s+(${wordPattern})\\b`));
  const value = digitMatch?.[1]
    ? Number(digitMatch[1])
    : wordMatch?.[1]
      ? SPANISH_NUMBER_WORDS[wordMatch[1]]
      : null;

  return value && value >= 1 && value <= 20 ? value : null;
}

function parseReservationNameText(message: string, enteredFromState: ConversationState): string | null {
  const trimmed = message.trim();
  const prefixed = trimmed.match(/(?:a\s+nombre\s+de|mi\s+nombre\s+es|nombre\s*[:=-]|soy)\s+(.+)$/i);
  const candidate = prefixed?.[1] ?? (enteredFromState === ConversationState.RESERVATION_NAME ? trimmed : null);
  if (!candidate) return null;

  const clean = candidate
    .split(/\s+(?:para|con|a\s+las?|el\s+dia|el\s+día)\s+/i)[0]
    .replace(/[.!?,;:]+$/g, '')
    .trim();

  return clean.length >= 2 && clean.length <= 80 ? clean : null;
}

function fallbackReservationDraft(
  message: string,
  currentDraft: ReservationDraft,
  enteredFromState: ConversationState,
  context: ConversationContext,
): ReservationDraft {
  const draft: ReservationDraft = { ...currentDraft };
  const parsedDate = parseReservationDateTime(message, context.now, context.tenantTimeZone);
  if (parsedDate) {
    draft.reserved_at = parsedDate.toISOString();
  }

  const partySize = parsePartySizeText(message);
  if (partySize !== null) {
    draft.party_size = partySize;
  }

  const customerName = parseReservationNameText(message, enteredFromState);
  if (customerName) {
    draft.customer_name = customerName;
  }

  return draft;
}

function preserveConversation(
  currentState: ConversationState,
  context: ConversationContext,
  responseMessage: string,
  sideEffects: StateMachineResult['sideEffects'] = [],
): StateMachineResult {
  return {
    newState: currentState,
    responseMessage,
    sideEffects,
    pendingOrder: context.pendingOrder ?? null,
    reservationDraft: context.reservationDraft ?? null,
    orderDraft: context.orderDraft ?? null,
    pendingSwitch: context.pendingSwitch ?? null,
    pendingClarification: context.pendingClarification ?? null,
    unrecognizedStreak: 0,
  };
}

function answerOtherIntent(
  intent: Exclude<OtherIntent, { kind: 'reservation' } | { kind: 'order'; parsedItems: ParsedItem[] }>,
  currentState: ConversationState,
  context: ConversationContext,
  message: string,
): StateMachineResult {
  if (intent.kind === 'menu') {
    return preserveConversation(currentState, context, menuMessage(context), menuSideEffects(context));
  }
  if (intent.kind === 'faq') {
    return preserveConversation(currentState, context, faqMessage(message, context));
  }
  return preserveConversation(currentState, context, friendlySmalltalk(context, true));
}

function isOrderStatusQuestion(message: string): boolean {
  const normalized = normalizeForMatching(message);
  return ORDER_STATUS_REQUEST_REGEX.test(normalized) && /\b(pedido|orden)\b/.test(normalized);
}

function stripOrderUpdatePrefix(message: string): string {
  return stripGreetingPrefix(message)
    .replace(
      /^(?:(?:yo|pues)\s+)?(?:quiero\s+)?(?:agrega|agregar|agregale|agregame|anade|añade|anadir|añadir|suma|sumar|sumale|sumame|pon|pone|ponga|poner|poneme|ponme|ponle|coloca|colocar|coloque|mete|meter|deja|dejar|dejale|dejame|quitar|quita|eliminar|elimina|borrar|borra|cambiar|cambia|modificar|modifica|corregir|corrige|ajustar|ajusta|reemplazar|reemplaza)\b\s*/i,
      '',
    )
    .replace(/^(?:algo|una cosa)\s+mas\b[\s,:-]*/i, '')
    .trim();
}

const AVAILABILITY_STOP_WORDS = new Set([
  'a', 'al', 'con', 'de', 'del', 'el', 'en', 'la', 'las', 'los', 'mas', 'más',
  'para', 'por', 'que', 'sea', 'sean', 'un', 'una', 'uno', 'y',
]);
const AVAILABILITY_VARIANT_CONNECTORS = new Set(['de', 'con', 'rellena', 'relleno', 'sabor']);

function singularAvailabilityToken(token: string): string {
  return token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token;
}

function availabilityTokens(value: string): string[] {
  return normalizeForMatching(value)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map(singularAvailabilityToken)
    .filter((token) => token.length >= 3 && !AVAILABILITY_STOP_WORDS.has(token));
}

function cleanAvailabilityRequest(message: string): string {
  return normalizeForMatching(stripOrderUpdatePrefix(message))
    .replace(/^(?:(?:por favor|quiero pedir|quiero ordenar|quiero|quisiera|querria|dame|me da|me das|agrega|agregar|agregale|agregame|anade|anadir|suma|sumar|sumale|pon|pone|ponga|poner|poneme|ponme|ponle|coloca|colocar|coloque|mete|meter)\s+)+/i, '')
    .replace(/^\d+\s*x?\s+/, '')
    .replace(/^(?:un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+/i, '')
    .replace(/\s+(?:por favor|porfa|gracias|muchas gracias)$/i, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
}

interface UnavailableVariant {
  responseMessage: string;
  alternatives: MenuItem[];
  quantity: number;
}

function requestedVariantQuantity(message: string): number {
  const normalized = normalizeForMatching(stripOrderUpdatePrefix(message));
  const numeric = normalized.match(/(?:^|\s)(\d{1,2})\s*x?\s+(?=[a-z])/);
  if (numeric?.[1]) return Math.min(20, Math.max(1, Number(numeric[1])));

  const wordAlternatives = Object.keys(SPANISH_NUMBER_WORDS).join('|');
  const written = normalized.match(new RegExp(`(?:^|\\s)(${wordAlternatives})\\s+(?=[a-z])`));
  return written?.[1] ? Math.min(20, SPANISH_NUMBER_WORDS[written[1]] ?? 1) : 1;
}

function unavailableVariant(message: string, menuItems: MenuItem[]): UnavailableVariant | null {
  if (menuItems.length === 0) return null;

  const normalizedMessage = normalizeForMatching(message);
  // Estas frases son indicaciones válidas del pedido, no variantes que haya
  // que rechazar: "que la horchata sea de morro", "sin cebolla", etc.
  if (ORDER_NOTE_REGEX.test(normalizedMessage)) return null;

  const request = cleanAvailabilityRequest(message);
  const requestTokens = request.split(/\s+/).filter(Boolean);
  if (requestTokens.length === 0) return null;

  const familyItemsByToken = new Map<string, MenuItem[]>();
  for (const item of menuItems) {
    for (const token of availabilityTokens(item.name)) {
      const familyItems = familyItemsByToken.get(token) ?? [];
      familyItems.push(item);
      familyItemsByToken.set(token, familyItems);
    }
  }

  const familyMatches = Array.from(familyItemsByToken.keys())
    .map((token) => ({ token, requestIndex: requestTokens.findIndex((value) => singularAvailabilityToken(value) === token) }))
    .filter((match) => match.requestIndex >= 0)
    .sort((first, second) => second.token.length - first.token.length || first.requestIndex - second.requestIndex);
  const family = familyMatches[0];
  if (!family) return null;

  const connectorIndex = requestTokens.findIndex(
    (token, index) => index > family.requestIndex && AVAILABILITY_VARIANT_CONNECTORS.has(token),
  );
  if (connectorIndex < 0) return null;

  const qualifierTokens = requestTokens.slice(connectorIndex + 1)
    .filter((token) => !AVAILABILITY_STOP_WORDS.has(token) && !/^\d+$/.test(token));
  if (qualifierTokens.length === 0) return null;

  const familyItems = familyItemsByToken.get(family.token) ?? [];
  const supportedTokens = new Set(
    familyItems.flatMap((item) => availabilityTokens(`${item.name} ${item.description ?? ''}`)),
  );
  const missingQualifiers = qualifierTokens.filter(
    (token, index, all) => !supportedTokens.has(singularAvailabilityToken(token)) && all.indexOf(token) === index,
  );
  if (missingQualifiers.length === 0) return null;

  const alternatives = familyItems.filter((item) => item.available).slice(0, 4);
  if (alternatives.length === 0) return null;

  const alternativesLabel = alternatives.map((item) => item.name).join(', ');
  const familyLabel = requestTokens[family.requestIndex] ?? family.token;
  const qualifierLabel = missingQualifiers.join(' ');

  return {
    responseMessage: `¡Gracias por avisarme! 😊 Actualmente no contamos con ${qualifierLabel} en esa preparación. Pero sí tenemos estas opciones de ${familyLabel}: ${alternativesLabel}. ¿Querés cambiarla por alguna de estas?`,
    alternatives,
    quantity: requestedVariantQuantity(message),
  };
}

function pendingProductAlternative(
  unavailable: UnavailableVariant,
  scope: Extract<PendingClarification, { kind: 'product_alternative' }>['scope'],
  fromState: ConversationState,
  requestedMessage: string,
): PendingClarification {
  return {
    kind: 'product_alternative',
    fromState,
    scope,
    requestedMessage,
    quantity: unavailable.quantity,
    alternatives: unavailable.alternatives.map((item) => ({ menu_item_id: item.id, name: item.name })),
    attempts: 0,
  };
}

function productAlternativeOptionsPrompt(pending: Extract<PendingClarification, { kind: 'product_alternative' }>): string {
  const options = pending.alternatives
    .map((alternative, index) => `${index + 1}) ${alternative.name}`)
    .join('\n');
  const quantityLabel = pending.quantity > 1 ? ` las ${pending.quantity}` : ' la';
  return `¡Claro! 😊 ¿Cuál preferís para cambiar${quantityLabel}?\n${options}\n\nPodés responder con el número o escribir el nombre; si lo escribís con algún error, lo reviso contigo.`;
}

function withPendingClarification(result: StateMachineResult, pendingClarification: PendingClarification | null): StateMachineResult {
  return { ...result, pendingClarification };
}

type ProductAlternativeClarification = Extract<PendingClarification, { kind: 'product_alternative' }>;

interface AlternativeSelection {
  menuItem: MenuItem;
  quantity: number;
}

const INTENT_CLARIFICATION_OPTIONS: ClarificationOption[] = [
  { id: 'intent:order', label: 'Hacer un pedido' },
  { id: 'intent:reservation', label: 'Reservar una mesa' },
  { id: 'intent:menu', label: 'Ver el menú' },
  { id: 'intent:faq', label: 'Hacer una consulta del restaurante' },
];

function intentClarificationPrompt(): string {
  return [
    'No quiero adivinar y equivocarme 😊 ¿Qué necesitás hacer?',
    '1) Hacer un pedido 🍽️',
    '2) Reservar una mesa 📅',
    '3) Ver el menú 📋',
    '4) Hacer una consulta',
    '',
    'Podés responder con el número o escribirlo como te salga; si algo no queda claro, te pregunto antes de hacer cambios.',
  ].join('\n');
}

function pendingOrderUpdateClarification(message: string): PendingClarification {
  return {
    kind: 'order_update',
    fromState: ConversationState.ORDER_PLACED,
    requestedMessage: message,
    attempts: 0,
  };
}

function orderUpdateDetailsPrompt(order: Order): string {
  return `Claro 😊 Tu pedido #${order.id} sigue pendiente y todavía puedo realizar modificaciones. Decime qué producto o cantidad querés agregar, quitar o cambiar, o escribime la nota que querés dejar.`;
}

function alternativeMenuItems(pending: ProductAlternativeClarification, menuItems: MenuItem[]): MenuItem[] {
  const menuById = new Map(menuItems.map((item) => [item.id, item]));
  return pending.alternatives
    .map((alternative) => menuById.get(alternative.menu_item_id))
    .filter((item): item is MenuItem => Boolean(item?.available));
}

function explicitQuantityFromSelection(message: string): number | null {
  const normalized = normalizeForMatching(message)
    .replace(/^(?:quiero|dame|me da|me das|agrega|pon|pone|la opcion)\s+/, '');
  const numeric = normalized.match(/^(\d{1,2})\s*x?\s+/);
  if (numeric?.[1]) return Math.min(20, Math.max(1, Number(numeric[1])));

  const wordAlternatives = Object.keys(SPANISH_NUMBER_WORDS).join('|');
  const written = normalized.match(new RegExp(`^(${wordAlternatives})\\s+`));
  return written?.[1] ? Math.min(20, SPANISH_NUMBER_WORDS[written[1]] ?? 1) : null;
}

function chooseAlternativeDeterministically(
  message: string,
  pending: ProductAlternativeClarification,
  menuItems: MenuItem[],
): AlternativeSelection | null {
  const alternatives = alternativeMenuItems(pending, menuItems);
  if (alternatives.length === 0) return null;

  const normalized = normalizeForMatching(message);
  const indexMatch = normalized.match(/^(?:opcion\s*)?(\d+)\s*[).,-]?$/);
  if (indexMatch?.[1]) {
    const byIndex = alternatives[Number(indexMatch[1]) - 1];
    if (byIndex) return { menuItem: byIndex, quantity: pending.quantity };
  }

  const parsed = parseOrderText(stripOrderUpdatePrefix(message), alternatives);
  if (parsed?.length === 1) {
    return {
      menuItem: parsed[0]!.menuItem,
      quantity: explicitQuantityFromSelection(message) ?? pending.quantity,
    };
  }

  const candidate = normalized
    .replace(/^(?:la|el|las|los|de|opcion|quiero|dame|me da|me das)\s+/, '')
    .replace(/\s+(?:porfa|por favor|gracias)$/i, '')
    .trim();
  const fuzzy = findMenuItemByName(candidate, alternatives, 0.68);
  if (fuzzy) return { menuItem: fuzzy, quantity: explicitQuantityFromSelection(message) ?? pending.quantity };

  // "la de frijol" o "queso" son respuestas naturales, pero un termino como
  // "pupusa" coincide con varias opciones y no debe elegir al azar.
  const tokens = candidate.split(/\s+/).filter((token) => token.length >= 3 && !AVAILABILITY_STOP_WORDS.has(token));
  const byContainedTokens = alternatives.filter((item) => {
    const itemName = normalizeForMatching(item.name);
    return tokens.length > 0 && tokens.every((token) => itemName.includes(token));
  });
  if (byContainedTokens.length === 1 && byContainedTokens[0]) {
    return { menuItem: byContainedTokens[0], quantity: explicitQuantityFromSelection(message) ?? pending.quantity };
  }

  return null;
}

function appendAlternativeToDraft(draft: OrderDraft, selection: AlternativeSelection): OrderDraft {
  const items = [...draft.items];
  const existingIndex = items.findIndex((item) => item.menu_item_id === selection.menuItem.id);
  if (existingIndex >= 0) {
    const existing = items[existingIndex]!;
    items[existingIndex] = {
      menu_item_id: existing.menu_item_id,
      quantity: Math.min(20, existing.quantity + selection.quantity),
    };
  } else {
    items.push({ menu_item_id: selection.menuItem.id, quantity: selection.quantity });
  }
  return { ...draft, items };
}

function intentActionFromMessage(message: string, menuItems: MenuItem[]): ClarificationAction | null {
  const normalized = normalizeForMatching(message);
  const option = normalized.match(/^([1-4])[.)]?$/)?.[1];
  if (option === '1') return 'order';
  if (option === '2') return 'reservation';
  if (option === '3') return 'menu';
  if (option === '4') return 'faq';
  if (MENU_REQUEST_REGEX.test(normalized)) return 'menu';
  if (/\b(reserv|apartar|mesa)/i.test(normalized)) return 'reservation';
  if (FAQ_REQUEST_REGEX.test(normalized)) return 'faq';
  if (parseOrderText(stripGreetingPrefix(message), menuItems, undefined, true)) return 'order';
  return null;
}

function isOrderModificationRequest(message: string, menuItems: MenuItem[]): boolean {
  const normalized = normalizeForMatching(message);
  if (NEW_ORDER_REGEX.test(normalized)) return false;
  if (ORDER_UPDATE_VERB_REGEX.test(normalized) || GENERIC_ORDER_UPDATE_REGEX.test(normalized) || ORDER_NOTE_REGEX.test(normalized)) return true;

  // En el seguimiento de un pedido, una frase corta como "una horchata" o
  // "2 cocas" se entiende naturalmente como un agregado. La excepcion de
  // arriba evita convertir "quiero hacer otro pedido" en una modificacion.
  return parseOrderText(stripOrderUpdatePrefix(message), menuItems) !== null;
}

function isIncompleteOrderUpdateRequest(message: string, menuItems: MenuItem[]): boolean {
  const normalized = normalizeForMatching(message);
  if (!ORDER_UPDATE_VERB_REGEX.test(normalized) && !GENERIC_ORDER_UPDATE_REGEX.test(normalized)) return false;
  if (ORDER_NOTE_REGEX.test(normalized)) return false;
  return parseOrderText(stripOrderUpdatePrefix(message), menuItems) === null;
}

function parseInlineQuantity(value: string | undefined): number {
  if (!value) return 1;
  const normalized = normalizeForMatching(value);
  const numeric = Number(normalized);
  if (Number.isInteger(numeric) && numeric >= 1) return Math.min(20, numeric);
  return Math.min(20, SPANISH_NUMBER_WORDS[normalized] ?? 1);
}

function quantityNearMenuItem(message: string, itemName: string): number {
  const normalized = normalizeForMatching(message);
  const normalizedName = normalizeForMatching(itemName);
  const itemIndex = normalized.indexOf(normalizedName);
  if (itemIndex < 0) return 1;

  const numberWords = Object.keys(SPANISH_NUMBER_WORDS).join('|');
  const before = normalized.slice(0, itemIndex);
  const after = normalized.slice(itemIndex + normalizedName.length);
  const beforeMatch = before.match(new RegExp(`(?:^|\\s)(\\d{1,2}|${numberWords})\\s*x?\\s*$`));
  const afterMatch = after.match(new RegExp(`^\\s*(?:a|por|x|sean?|queden?)\\s*(\\d{1,2}|${numberWords})\\b`));

  return parseInlineQuantity(afterMatch?.[1] ?? beforeMatch?.[1]);
}

function findMentionedOrderItemIds(message: string, order: Order, menuItems: MenuItem[]): number[] {
  const normalized = normalizeForMatching(message);
  const namesById = new Map<number, string>();

  for (const item of order.items) namesById.set(item.menu_item_id, item.name);
  for (const item of menuItems) namesById.set(item.id, item.name);

  return Array.from(namesById.entries())
    .filter(([, name]) => {
      const normalizedName = normalizeForMatching(name);
      return normalizedName.length >= 3 && normalized.includes(normalizedName);
    })
    .map(([id]) => id);
}

function resolveExistingOrderItemId(
  hint: { menu_item_id: number | null; name_hint: string },
  order: Order,
  menuItems: MenuItem[],
): number | null {
  if (hint.menu_item_id !== null && order.items.some((item) => item.menu_item_id === hint.menu_item_id)) {
    return hint.menu_item_id;
  }

  const freshId = resolveHintedItemId(hint, menuItems);
  if (freshId !== null) return freshId;

  const normalizedHint = normalizeForMatching(hint.name_hint);
  const oldItem = order.items.find((item) => {
    const normalizedName = normalizeForMatching(item.name);
    return normalizedName.includes(normalizedHint) || normalizedHint.includes(normalizedName);
  });
  return oldItem?.menu_item_id ?? null;
}

function deterministicQuantityHints(message: string, menuItems: MenuItem[]): Map<number, number> {
  const parsedItems = parseOrderText(message, menuItems);
  return new Map(
    (parsedItems ?? [])
      // La cantidad 1 puede ser el valor por defecto del parser cuando solo
      // menciona un producto (por ejemplo, "cambia la coca"). Solo usamos
      // como correccion automatica las cantidades mayores a 1, que son la
      // senal inequívoca del caso que la IA suele perder ("2 pupusas").
      .filter((entry) => entry.quantity > 1)
      .map((entry) => [
      entry.menuItem.id,
      Math.min(20, Math.max(1, Math.round(entry.quantity))),
      ]),
  );
}

function cleanOrderNote(message: string): string {
  return message
    .trim()
    .replace(/^(?:quiero\s+)?(?:dejar|dejame|anotar|anota)\s+(?:una\s+)?(?:nota|comentario)\s*[:,-]?\s*/i, '')
    .slice(0, 300);
}

function fallbackPendingOrderUpdate(
  message: string,
  order: Order,
  menuItems: MenuItem[],
): { draft: OrderDraft; changed: boolean } {
  const currentDraft = orderDraftFromOrder(order);
  const normalized = normalizeForMatching(message);
  const noteOnly = /^(?:quiero\s+)?(?:que\s+(?:la|el|las|los)|nota|comentario|aclaracion|dejar\s+(?:una\s+)?(?:nota|comentario)|dejame\s+(?:una\s+)?(?:nota|comentario)|anotar)\b/.test(normalized);
  const removeIntent = /\b(quita|quitar|elimina|eliminar|borra|borrar)\b/.test(normalized);
  const replaceIntent = /\b(cambia|cambiar|modifica|modificar|corrige|corregir|ajusta|ajustar|edita|editar|actualiza|actualizar|deja|dejar|reemplaza|reemplazar)\b/.test(normalized);
  const parsedItems = noteOnly ? null : parseOrderText(stripOrderUpdatePrefix(message), menuItems);
  const mentionedIds = findMentionedOrderItemIds(message, order, menuItems);
  const candidates = new Map<number, number>();

  for (const parsed of parsedItems ?? []) {
    candidates.set(parsed.menuItem.id, parsed.quantity);
  }

  for (const id of noteOnly ? [] : mentionedIds) {
    if (candidates.has(id)) continue;
    const item = menuItems.find((entry) => entry.id === id) ?? order.items.find((entry) => entry.menu_item_id === id);
    if (item) candidates.set(id, quantityNearMenuItem(message, item.name));
  }

  let items = [...currentDraft.items];

  if (removeIntent) {
    items = items.filter((item) => !mentionedIds.includes(item.menu_item_id));
  } else {
    for (const [menuItemId, quantity] of candidates) {
      const existingIndex = items.findIndex((item) => item.menu_item_id === menuItemId);
      if (existingIndex >= 0) {
        items[existingIndex] = {
          menu_item_id: menuItemId,
          quantity: replaceIntent ? quantity : Math.min(20, items[existingIndex]!.quantity + quantity),
        };
      } else {
        items.push({ menu_item_id: menuItemId, quantity });
      }
    }
  }

  const containsNote = noteOnly || /\b(nota|comentario|aclaracion|sin|extra|para llevar|de morro)\b/.test(normalized);
  const notes = containsNote ? appendOrderNote(currentDraft.notes, cleanOrderNote(message)) : currentDraft.notes;
  const changed = JSON.stringify(items) !== JSON.stringify(currentDraft.items) || notes !== currentDraft.notes;

  return { draft: { items, notes }, changed };
}

function mergeExistingOrderExtraction(
  message: string,
  extraction: OrderExtraction,
  order: Order,
  menuItems: MenuItem[],
): OrderDraft {
  const currentDraft = orderDraftFromOrder(order);
  let items = extraction.clear_all ? [] : [...currentDraft.items];
  const normalized = normalizeForMatching(message);
  const replaceIntent = /\b(cambia|cambiar|modifica|modificar|corrige|corregir|ajusta|ajustar|edita|editar|actualiza|actualizar|deja|dejar|reemplaza|reemplazar)\b/.test(normalized);
  const quantityHints = deterministicQuantityHints(message, menuItems);

  for (const removal of extraction.remove_items) {
    const resolvedId = resolveExistingOrderItemId(removal, order, menuItems);
    if (resolvedId !== null) items = items.filter((item) => item.menu_item_id !== resolvedId);
  }

  for (const addition of extraction.add_or_update_items) {
    const resolvedId = resolveExistingOrderItemId(addition, order, menuItems);
    if (resolvedId === null) continue;
    const quantity = quantityHints.get(resolvedId) ?? Math.min(20, Math.max(1, addition.quantity));
    const existingIndex = items.findIndex((item) => item.menu_item_id === resolvedId);
    if (existingIndex >= 0) {
      items[existingIndex] = {
        menu_item_id: resolvedId,
        quantity: replaceIntent ? quantity : Math.min(20, items[existingIndex]!.quantity + quantity),
      };
    } else {
      items.push({ menu_item_id: resolvedId, quantity });
    }
  }

  return {
    items,
    notes: extraction.clear_all ? extraction.notes ?? undefined : appendOrderNote(currentDraft.notes, extraction.notes),
  };
}

function orderDraftChanged(first: OrderDraft, second: OrderDraft): boolean {
  return JSON.stringify(first.items) !== JSON.stringify(second.items) || first.notes !== second.notes;
}

function materializeExistingOrderItems(
  order: Order,
  draft: OrderDraft,
  menuItems: MenuItem[],
): { items: OrderItem[]; unavailableNames: string[] } {
  const existingById = new Map(order.items.map((item) => [item.menu_item_id, item]));
  const freshById = new Map(menuItems.map((item) => [item.id, item]));
  const items: OrderItem[] = [];
  const unavailableNames: string[] = [];

  for (const draftItem of draft.items) {
    const previous = existingById.get(draftItem.menu_item_id);
    if (previous) {
      items.push({ ...previous, quantity: Math.min(20, Math.max(1, draftItem.quantity)) });
      continue;
    }

    const fresh = freshById.get(draftItem.menu_item_id);
    if (!fresh || !fresh.available) {
      unavailableNames.push(fresh?.name ?? `el producto #${draftItem.menu_item_id}`);
      continue;
    }

    items.push({
      menu_item_id: fresh.id,
      name: fresh.name,
      quantity: Math.min(20, Math.max(1, draftItem.quantity)),
      unit_price: fresh.price,
    });
  }

  return { items, unavailableNames };
}

function buildExistingOrderUpdateStep(order: Order, draft: OrderDraft, context: ConversationContext): StateMachineResult {
  const { items, unavailableNames } = materializeExistingOrderItems(order, draft, context.menuItems);
  if (unavailableNames.length > 0) {
    return preserveConversation(
      ConversationState.ORDER_PLACED,
      context,
      `No pude agregar ${unavailableNames.join(', ')} porque ya no está disponible. Tu pedido sigue igual 😊 Si querés, te muestro otras opciones.`,
    );
  }

  if (items.length === 0) {
    return preserveConversation(
      ConversationState.ORDER_PLACED,
      context,
      'Puedo quitar o cambiar productos, pero el pedido necesita al menos uno para poder guardarlo 😊 Decime qué querés dejar.',
    );
  }

  const notesLine = draft.notes ? `\n\nNota: ${draft.notes}` : '';
  return {
    newState: ConversationState.ORDER_PLACED,
    responseMessage: `¡Listo! Actualicé tu pedido #${order.id} 😊\n\n${buildOrderItemSummary(items)}${notesLine}\n\nEl equipo verá estos cambios. Si necesitás saber cómo va, preguntame “¿cómo va mi pedido?” 🍽️`,
    sideEffects: [{ type: 'UPDATE_ORDER', orderId: order.id, items, notes: draft.notes ?? null }],
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    unrecognizedStreak: 0,
  };
}

// Presupuesto de tiempo del turno completo: se calcula UNA sola vez al
// inicio, no por llamada. En INITIAL se pueden encadenar routeConversationIntent
// + extractOrderInfo -- sin este limite, la segunda llamada arrancaria su
// propio timeout de 4s aunque la primera ya haya tardado varios segundos,
// sumando hasta 8s de silencio. Con el presupuesto, la segunda llamada se
// salta directo (devuelve null, igual que IA no configurada) si ya pasaron
// ~7s desde que arranco el turno.
const TURN_TIME_BUDGET_MS = 7000;

export async function processMessage(
  currentState: ConversationState,
  message: string,
  context: ConversationContext,
): Promise<StateMachineResult> {
  const normalizedMessage = normalizeForMatching(message);
  // Presupuesto de tiempo del turno, calculado una sola vez: la segunda
  // llamada a IA se saltea si la primera ya consumio casi todo. Sin esto un
  // turno en INITIAL encadena router + extractor y el cliente ve un silencio
  // largo mientras Meta ya esta reintentando el webhook.
  const deadline = context.now.getTime() + TURN_TIME_BUDGET_MS;

  // Global, antes de mirar el estado: alguien puede intentar manipular el
  // tono o sondear informacion protegida en cualquier punto de la
  // conversacion, no solo al arrancar.
  if (INJECTION_BLACKLIST_REGEX.test(normalizedMessage)) {
    return {
      ...offTopicReplyPreserving(context.restaurantName, currentState, context),
      sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
    };
  }

  // Tambien global: un cliente puede pedir hablar con una persona en
  // cualquier punto (tomando un pedido, a mitad de una reserva, etc.). No se
  // resetea nada -- si estaba armando un pedido, sigue ahi cuando vuelva.
  if (HUMAN_HANDOFF_REGEX.test(normalizedMessage)) {
    const handoffMessage = context.staffNotificationAvailable === false
      ? `Claro, entiendo 😊 En este momento no tengo habilitado el aviso directo al equipo. Si me contás qué necesitás, igual voy a ayudarte por acá; también podés escribir al restaurante directamente.`
      : 'Claro, ya le dejé tu mensaje al equipo 😊 En cuanto puedan, te atienden por WhatsApp. Mientras tanto, tu pedido o reserva queda guardado.';
    return {
      newState: currentState,
      responseMessage: handoffMessage,
      sideEffects: [
        { type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number },
        { type: 'NOTIFY_STAFF', customerPhone: context.conversation.phone_number, message },
      ],
      pendingOrder: context.pendingOrder,
      reservationDraft: context.reservationDraft,
      orderDraft: context.orderDraft,
      pendingSwitch: context.pendingSwitch,
      pendingClarification: context.pendingClarification ?? null,
    };
  }

  const latestOrder = context.latestOrder ?? null;
  const asksOrderStatus = isOrderStatusQuestion(message);
  const asksOrderUpdate = latestOrder ? isOrderModificationRequest(message, context.menuItems) : false;

  async function collectExistingOrderUpdate(): Promise<StateMachineResult> {
    const order = context.latestOrder;
    if (!order) {
      return preserveConversation(
        currentState,
        context,
        'No encontré un pedido reciente para modificar 😊 Si querés, escribime qué te gustaría pedir y lo armamos desde cero.',
      );
    }

    if (order.status !== 'pending') {
      return preserveConversation(orderTrackingState(currentState, order), context, orderModificationBlockedMessage(order));
    }

    const unavailable = unavailableVariant(message, context.menuItems);
    if (unavailable) {
      return withPendingClarification(
        preserveConversation(ConversationState.ORDER_PLACED, context, unavailable.responseMessage),
        pendingProductAlternative(unavailable, 'existing_order', ConversationState.ORDER_PLACED, message),
      );
    }

    const currentDraft = orderDraftFromOrder(order);
    const fallback = fallbackPendingOrderUpdate(message, order, context.menuItems);
    const extraction = await extractOrderInfo(message, currentDraft, context.menuItems, context.restaurantName, deadline);

    if (extraction === null) {
      if (!fallback.changed) {
        const result = preserveConversation(
          ConversationState.ORDER_PLACED,
          context,
          orderUpdateDetailsPrompt(order),
        );
        return isIncompleteOrderUpdateRequest(message, context.menuItems)
          ? withPendingClarification(result, pendingOrderUpdateClarification(message))
          : result;
      }
      return buildExistingOrderUpdateStep(order, fallback.draft, context);
    }

    const fallbackIsNoteOnly =
      fallback.changed
      && JSON.stringify(fallback.draft.items) === JSON.stringify(currentDraft.items)
      && fallback.draft.notes !== currentDraft.notes;
    if (fallbackIsNoteOnly) {
      // Una instrucción como "que la horchata sea de morro" debe conservar
      // los artículos tal cual, incluso si un extractor demasiado entusiasta
      // intenta convertir la palabra "horchata" en un producto nuevo.
      return buildExistingOrderUpdateStep(order, fallback.draft, context);
    }

    const extractedDraft = mergeExistingOrderExtraction(message, extraction, order, context.menuItems);
    let nextDraft = extractedDraft;

    // El fallback determinista también entiende indicaciones naturales como
    // "que la horchata sea de morro". Si la IA capturó el producto pero no la
    // nota, conservamos esa indicación en vez de perderla.
    if (!extraction.notes && fallback.draft.notes !== currentDraft.notes) {
      nextDraft = { ...nextDraft, notes: fallback.draft.notes };
    }

    if (!orderDraftChanged(currentDraft, nextDraft)) {
      if (fallback.changed) return buildExistingOrderUpdateStep(order, fallback.draft, context);
      const result = preserveConversation(
        ConversationState.ORDER_PLACED,
        context,
        (GENERIC_ORDER_UPDATE_REGEX.test(normalizedMessage) ? null : extraction.off_flow_reply)
          ?? orderUpdateDetailsPrompt(order),
      );
      return isIncompleteOrderUpdateRequest(message, context.menuItems)
        ? withPendingClarification(result, pendingOrderUpdateClarification(message))
        : result;
    }

    return buildExistingOrderUpdateStep(order, nextDraft, context);
  }

  // La consulta de estado tiene prioridad sobre los estados internos. Así se
  // puede preguntar por un pedido anterior incluso mientras se arma una
  // reserva o un pedido nuevo, sin perder el borrador actual.
  if (asksOrderStatus && !asksOrderUpdate) {
    const statusMessage = latestOrder
      ? orderStatusMessage(latestOrder)
      : context.pendingOrder && context.pendingOrder.length > 0
        ? 'Tu pedido todavía se está armando 😊 Aún no lo confirmé. Si querés, seguimos agregando productos o decime “sí” cuando el resumen esté listo.'
        : 'Todavía no encuentro un pedido confirmado a tu nombre 😊 Si querés, escribime lo que te gustaría pedir y lo revisamos juntos.';
    const result = preserveConversation(orderTrackingState(currentState, latestOrder), context, statusMessage);
    const pending = context.pendingClarification;
    const pendingRequiresEditableOrder =
      (pending?.kind === 'product_alternative' && pending.scope === 'existing_order')
      || pending?.kind === 'order_update';
    if (pendingRequiresEditableOrder && latestOrder?.status !== 'pending') {
      return withPendingClarification(result, null);
    }
    return result;
  }

  async function collectReservationInfo(enteredFromState: ConversationState): Promise<StateMachineResult> {
    if (EXIT_REGEX.test(normalizedMessage)) {
      return exitToInitial();
    }

    // Chequeo ANTES de llamar a la IA, no solo cuando esta falla: con IA
    // configurada, extractReservationInfo casi nunca devuelve null -- si el
    // mensaje no aporta fecha/personas/nombre, igual responde un objeto con
    // esos campos en null, asi que el viejo "if (extraction === null)" de
    // abajo nunca se alcanzaba con un mensaje como "quiero ver el menu". El
    // resultado era que el bot repetia la misma pregunta sin parar.
    if (enteredFromState !== ConversationState.INITIAL) {
      const other = detectOtherIntent(message, context.menuItems);
      if (other?.kind === 'menu' || other?.kind === 'faq' || other?.kind === 'smalltalk') {
        return answerOtherIntent(other, enteredFromState, context, message);
      }
      if (other?.kind === 'order') {
        return pauseForSwitch('reservation', enteredFromState, message, context);
      }
    }

    const currentDraft: ReservationDraft = context.reservationDraft ?? {};
    const extraction = await extractReservationInfo(message, currentDraft, context.now, context.tenantTimeZone, context.restaurantName, deadline);

    if (extraction === null) {
      const fallbackDraft = fallbackReservationDraft(message, currentDraft, enteredFromState, context);
      const fallbackChanged =
        fallbackDraft.reserved_at !== currentDraft.reserved_at
        || fallbackDraft.party_size !== currentDraft.party_size
        || fallbackDraft.customer_name !== currentDraft.customer_name;

      if (fallbackChanged) {
        return buildReservationStep(fallbackDraft, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_DATE) {
        return unrecognizedResult(
          ConversationState.RESERVATION_DATE,
          reservationDateError('invalid'),
          { reservationDraft: currentDraft },
          context,
          message,
        );
      }

      if (enteredFromState === ConversationState.RESERVATION_PARTY) {
        const partySize = parsePartySizeText(message);

        if (partySize === null || partySize < 1 || partySize > 20) {
          return unrecognizedResult(
            ConversationState.RESERVATION_PARTY,
            'Necesito un número entre 1 y 20 😊 Podés responder “4”, “somos 4” o “cuatro personas”.',
            { reservationDraft: currentDraft },
            context,
            message,
          );
        }
        return buildReservationStep({ ...currentDraft, party_size: partySize }, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_NAME) {
        const name = parseReservationNameText(message, enteredFromState);
        if (!name) {
          return unrecognizedResult(
            ConversationState.RESERVATION_NAME,
            'El nombre debe tener entre 2 y 80 caracteres. Probá escribiendo solo tu nombre, por ejemplo: “Ana”.',
            { reservationDraft: currentDraft },
            context,
            message,
          );
        }
        return buildReservationStep({ ...currentDraft, customer_name: name }, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_CONFIRM) {
        return {
          newState: ConversationState.RESERVATION_CONFIRM,
          responseMessage: 'Cuando estés listo/a, respondé “sí” para confirmarla; si querés cambiar algo, decime qué ajustamos 😊',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: currentDraft,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // INITIAL también intenta aprovechar los datos que el cliente ya escribió
      // (por ejemplo: "mañana a las 8 para 4 a nombre de Ana").
      return buildReservationStep(currentDraft, context);
    }

    const draft: ReservationDraft = { ...currentDraft };

    if (extraction.reserved_at) {
      // buildReservationStep valida pasado, invalido y fuera de la ventana de
      // 90 dias y devuelve una repregunta clara; no dejamos el dato viejo en
      // silencio cuando el cliente intenta corregirlo.
      draft.reserved_at = extraction.reserved_at;
    }
    if (extraction.party_size) {
      draft.party_size = extraction.party_size;
    }
    if (extraction.customer_name) {
      draft.customer_name = extraction.customer_name;
    }
    if (extraction.special_requests) {
      draft.special_requests = draft.special_requests
        ? `${draft.special_requests}; ${extraction.special_requests}`
        : extraction.special_requests;
    }

    return buildReservationStep(draft, context);
  }

  async function collectOrderInfo(enteredFromState: ConversationState): Promise<StateMachineResult> {
    if (EXIT_REGEX.test(normalizedMessage)) {
      return exitToInitial();
    }

    const currentDraft: OrderDraft = context.orderDraft ?? { items: [] };
    const other = detectOtherIntent(message, context.menuItems);
    if (other?.kind === 'menu' || other?.kind === 'faq' || other?.kind === 'smalltalk') {
      return answerOtherIntent(other, enteredFromState, context, message);
    }
    if (other?.kind === 'reservation') {
      return pauseForSwitch('order', enteredFromState, message, context);
    }

    const unavailable = unavailableVariant(message, context.menuItems);
    if (unavailable) {
      const nextState = enteredFromState === ConversationState.CONFIRMING ? ConversationState.CONFIRMING : ConversationState.TAKING_ORDER;
      return withPendingClarification(
        preserveConversation(nextState, context, unavailable.responseMessage),
        pendingProductAlternative(unavailable, 'new_order', nextState, message),
      );
    }

    const extraction = await extractOrderInfo(message, currentDraft, context.menuItems, context.restaurantName, deadline);

    if (extraction === null) {
      if (enteredFromState === ConversationState.CONFIRMING) {
        return unrecognizedResult(
          ConversationState.CONFIRMING,
          'Cuando estés listo/a, respondé “sí” para confirmarlo; si querés ajustar algo, decime qué cambiamos 😊',
          { pendingOrder: context.pendingOrder, orderDraft: currentDraft },
          context,
          message,
        );
      }

      // TAKING_ORDER (o MENU_SENT cayendo aca): antes de intentar el re-parseo
      // completo de siempre, ver si en realidad el cliente cambio de tema
      // (quiere reservar, pide el menu de nuevo) y pausar con confirmacion.
      const parsedItems = parseOrderText(message, context.menuItems);
      if (!parsedItems) {
        // No se hace orderDraft/pendingOrder: null aca -- perder un pedido a
        // medio armar porque un mensaje no matcheo es el peor caso posible.
        // Se conserva el borrador que ya traia el context.
        return unrecognizedResult(
          ConversationState.TAKING_ORDER,
          'No logré identificar el producto todavía 😅 Escribime la cantidad y el nombre (ej: “2 hamburguesas y 1 coca cola”) y lo revisamos.',
          { pendingOrder: context.pendingOrder, orderDraft: context.orderDraft },
          context,
          message,
        );
      }
      const freshDraft: OrderDraft = { items: parsedItems.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })) };
      return buildOrderConfirmStep(freshDraft, context);
    }

    if (extraction.switch_intent === 'reservation') {
      return pauseForSwitch('order', enteredFromState, message, context);
    }

    const hasChanges =
      extraction.clear_all || extraction.remove_items.length > 0 || extraction.add_or_update_items.length > 0 || !!extraction.notes;

    if (!hasChanges) {
      return {
        newState: enteredFromState === ConversationState.CONFIRMING ? ConversationState.CONFIRMING : ConversationState.TAKING_ORDER,
        responseMessage:
          extraction.off_flow_reply ??
          (enteredFromState === ConversationState.CONFIRMING
            ? 'Cuando estés listo/a, respondé “sí” para confirmar; si querés ajustar algo, decime qué cambiamos 😊'
            : '¿Qué te gustaría pedir? Podés escribirme la cantidad y el producto, aunque lo digás con tus propias palabras.'),
        sideEffects: [],
        pendingOrder: context.pendingOrder,
        reservationDraft: null,
        orderDraft: currentDraft,
        pendingSwitch: null,
      };
    }

    let items = extraction.clear_all ? [] : [...currentDraft.items];
    const quantityHints = deterministicQuantityHints(message, context.menuItems);

    for (const removal of extraction.remove_items) {
      const resolvedId = resolveHintedItemId(removal, context.menuItems);
      if (resolvedId !== null) {
        items = items.filter((item) => item.menu_item_id !== resolvedId);
      }
    }

    for (const add of extraction.add_or_update_items) {
      const resolvedId = resolveHintedItemId(add, context.menuItems);
      if (resolvedId === null) continue;
      const existingIndex = items.findIndex((item) => item.menu_item_id === resolvedId);
      const quantity = quantityHints.get(resolvedId) ?? Math.min(20, Math.max(1, Math.round(add.quantity)));
      if (existingIndex >= 0) {
        items[existingIndex] = { menu_item_id: resolvedId, quantity };
      } else {
        items.push({ menu_item_id: resolvedId, quantity });
      }
    }

    const notes = extraction.clear_all
      ? extraction.notes ?? undefined
      : extraction.notes
        ? (currentDraft.notes ? `${currentDraft.notes}; ${extraction.notes}` : extraction.notes)
        : currentDraft.notes;

    return buildOrderConfirmStep({ items, notes }, context);
  }

  async function resolvePendingClarification(): Promise<StateMachineResult | null> {
    const pending = context.pendingClarification;
    if (!pending) return null;

    if (pending.kind === 'product_alternative') {
      const finishWithoutChoice = (
        responseMessage: string,
        nextState: ConversationState = pending.fromState,
      ): StateMachineResult =>
        withPendingClarification(
          preserveConversation(nextState, context, responseMessage),
          null,
        );

      if (pending.scope === 'existing_order') {
        if (!latestOrder) {
          return finishWithoutChoice(
            'No encuentro ya el pedido al que le íbamos a hacer el cambio 😊 Si querés, decime qué te gustaría pedir y lo armamos de nuevo.',
            orderTrackingState(pending.fromState, null),
          );
        }
        if (latestOrder.status !== 'pending') {
          return finishWithoutChoice(
            orderModificationBlockedMessage(latestOrder),
            orderTrackingState(pending.fromState, latestOrder),
          );
        }
      }

      const availableAlternatives = alternativeMenuItems(pending, context.menuItems);
      if (availableAlternatives.length === 0) {
        return finishWithoutChoice('Las opciones que te había mostrado ya no están disponibles 😊 No hice ningún cambio. Si querés, pedime el menú y buscamos otra alternativa.');
      }

      const applySelection = (selection: AlternativeSelection): StateMachineResult => {
        if (pending.scope === 'existing_order') {
          // La validación de estado se hizo arriba y se vuelve a delegar al
          // servicio al persistir; nunca se actualiza un pedido processing.
          const order = latestOrder!;
          const nextDraft = appendAlternativeToDraft(orderDraftFromOrder(order), selection);
          return withPendingClarification(buildExistingOrderUpdateStep(order, nextDraft, context), null);
        }

        const nextDraft = appendAlternativeToDraft(context.orderDraft ?? { items: [] }, selection);
        return withPendingClarification(buildOrderConfirmStep(nextDraft, context), null);
      };

      if (isNegativeReply(message)) {
        return finishWithoutChoice('No hay problema 😊 No hice ningún cambio. Si querés otra opción o preferís dejarlo igual, decime y seguimos desde donde estábamos.');
      }

      const deterministicSelection = chooseAlternativeDeterministically(message, pending, context.menuItems);
      if (deterministicSelection) return applySelection(deterministicSelection);

      if (isAffirmativeReply(message)) {
        return withPendingClarification(
          preserveConversation(pending.fromState, context, productAlternativeOptionsPrompt(pending)),
          { ...pending, attempts: Math.min(3, pending.attempts + 1) },
        );
      }

      // Una consulta puntual no cancela la eleccion: se responde y la opcion
      // queda pendiente para que el cliente pueda retomarla despues.
      if (MENU_REQUEST_REGEX.test(normalizedMessage)) {
        return withPendingClarification(
          preserveConversation(pending.fromState, context, menuMessage(context), menuSideEffects(context)),
          pending,
        );
      }
      if (FAQ_REQUEST_REGEX.test(normalizedMessage)) {
        return withPendingClarification(
          preserveConversation(pending.fromState, context, faqMessage(message, context)),
          pending,
        );
      }

      const aiResolution = await resolveClarificationChoice(
        message,
        {
          kind: 'product_alternative',
          options: pending.alternatives.map((alternative) => ({
            id: `menu:${alternative.menu_item_id}`,
            label: alternative.name,
          })),
        },
        context.restaurantName,
      );
      if (aiResolution?.action === 'negative') {
        return finishWithoutChoice('No hay problema 😊 No hice ningún cambio. Si querés otra opción o preferís dejarlo igual, decime y seguimos desde donde estábamos.');
      }
      if (aiResolution?.action === 'affirmative') {
        return withPendingClarification(
          preserveConversation(pending.fromState, context, productAlternativeOptionsPrompt(pending)),
          { ...pending, attempts: Math.min(3, pending.attempts + 1) },
        );
      }
      if (aiResolution?.action === 'choose_option' && aiResolution.option_id) {
        const selectedId = Number(aiResolution.option_id.replace(/^menu:/, ''));
        const selectedItem = availableAlternatives.find((item) => item.id === selectedId);
        if (selectedItem) return applySelection({ menuItem: selectedItem, quantity: pending.quantity });
      }

      const retried = { ...pending, attempts: Math.min(3, pending.attempts + 1) };
      const retryLead = retried.attempts >= 2
        ? 'Todavía no quiero asumir cuál opción querés y cambiar algo por error 😊'
        : 'No alcancé a identificar cuál de las opciones preferís 😊';
      return withPendingClarification(
        preserveConversation(
          pending.fromState,
          context,
          `${retryLead}\n${productAlternativeOptionsPrompt(retried)}\n\nSi preferís otra cosa distinta, escribime cuál y lo revisamos antes de cambiar el pedido.`,
        ),
        retried,
      );
    }

    if (pending.kind === 'order_update') {
      const finishOrderUpdate = (responseMessage: string, nextState: ConversationState): StateMachineResult =>
        withPendingClarification(preserveConversation(nextState, context, responseMessage), null);
      if (!latestOrder) {
        return finishOrderUpdate(
          'No encuentro ya el pedido que íbamos a modificar 😊 Si querés, decime qué te gustaría pedir y lo armamos desde cero.',
          orderTrackingState(pending.fromState, null),
        );
      }
      if (latestOrder.status !== 'pending') {
        return finishOrderUpdate(
          orderModificationBlockedMessage(latestOrder),
          orderTrackingState(pending.fromState, latestOrder),
        );
      }
      if (isNegativeReply(message)) {
        return finishOrderUpdate(
          `No hay problema 😊 Dejé tu pedido #${latestOrder.id} igual, sin cambios. Si más tarde querés ajustar algo, escribime por acá.`,
          ConversationState.ORDER_PLACED,
        );
      }
      if (isAffirmativeReply(message)) {
        const retried = { ...pending, attempts: Math.min(3, pending.attempts + 1) };
        return withPendingClarification(
          preserveConversation(ConversationState.ORDER_PLACED, context, orderUpdateDetailsPrompt(latestOrder)),
          retried,
        );
      }
      if (MENU_REQUEST_REGEX.test(normalizedMessage)) {
        return withPendingClarification(
          preserveConversation(ConversationState.ORDER_PLACED, context, menuMessage(context), menuSideEffects(context)),
          pending,
        );
      }
      if (FAQ_REQUEST_REGEX.test(normalizedMessage)) {
        return withPendingClarification(
          preserveConversation(ConversationState.ORDER_PLACED, context, faqMessage(message, context)),
          pending,
        );
      }

      // La extracción normal de pedidos ya es el fallback de IA con el menú
      // completo y el pedido real. Si no logra un cambio seguro, conserva la
      // pregunta de modificación; si logra uno, buildExistingOrderUpdateStep
      // devuelve un resultado terminal que limpia la aclaración.
      const result = await collectExistingOrderUpdate();
      if (result.pendingClarification?.kind === 'order_update') {
        return withPendingClarification(result, {
          ...result.pendingClarification,
          attempts: Math.min(3, pending.attempts + 1),
        });
      }
      return result;
    }

    const directAction = intentActionFromMessage(message, context.menuItems);
    const aiResolution = directAction
      ? { action: directAction, option_id: null }
      : isAffirmativeReply(message)
        ? { action: 'affirmative' as const, option_id: null }
        : isNegativeReply(message)
          ? { action: 'negative' as const, option_id: null }
          : await resolveClarificationChoice(
            message,
            { kind: 'intent', options: INTENT_CLARIFICATION_OPTIONS },
            context.restaurantName,
          );
    const action = aiResolution?.action ?? 'unclear';

    if (action === 'order') {
      if (normalizeForMatching(message).match(/^1[.)]?$/)) {
        return withPendingClarification(
          {
            newState: ConversationState.TAKING_ORDER,
            responseMessage: `${menuMessage(context)}\n\nCuando elijas, escribime la cantidad y lo preparamos juntos 😊`,
            sideEffects: menuSideEffects(context),
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          },
          null,
        );
      }
      const result = await collectOrderInfo(ConversationState.INITIAL);
      return result.pendingClarification === undefined ? withPendingClarification(result, null) : result;
    }
    if (action === 'reservation') {
      const result = await collectReservationInfo(ConversationState.INITIAL);
      return result.pendingClarification === undefined ? withPendingClarification(result, null) : result;
    }
    if (action === 'menu') {
      return withPendingClarification(
        {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: menuMessage(context),
          sideEffects: menuSideEffects(context),
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        },
        null,
      );
    }
    if (action === 'faq') {
      return withPendingClarification(
        {
          newState: ConversationState.INITIAL,
          responseMessage: 'Claro 😊 Escribime tu pregunta sobre el restaurante y te respondo con la información que tengo confirmada.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        },
        null,
      );
    }
    if (action === 'negative') {
      return withPendingClarification(
        preserveConversation(ConversationState.INITIAL, context, 'No hay problema 😊 Cuando quieras, contame qué necesitás y lo vemos juntos.'),
        null,
      );
    }

    const retried: PendingClarification = { ...pending, attempts: Math.min(3, pending.attempts + 1) };
    const retryLead = action === 'affirmative'
      ? 'Para no asumir, necesito que me digás cuál de estas opciones querés 😊'
      : retried.attempts >= 2
        ? 'Todavía no alcancé a entender qué necesitás, y prefiero preguntarte antes de hacer algo equivocado 😊'
        : 'No quiero adivinar lo que necesitás 😊';
    return withPendingClarification(
      preserveConversation(ConversationState.INITIAL, context, `${retryLead}\n\n${intentClarificationPrompt()}`),
      retried,
    );
  }

  // La aclaracion pendiente se atiende antes de interpretar un posible cambio
  // libre. Asi "2" o "pupusa de queso" conservan la cantidad y el pedido al
  // que pertenecen, en vez de caer como un mensaje inicial sin contexto.
  const clarificationResult = await resolvePendingClarification();
  if (clarificationResult) return clarificationResult;

  // Solo los estados sin otro borrador activo pueden editar el último pedido.
  // Si el cliente está a mitad de una reserva o de un pedido nuevo, ese flujo
  // conserva prioridad y puede usar SWITCH_CONFIRM como hasta ahora.
  const canEditExistingOrder =
    currentState === ConversationState.INITIAL
    || currentState === ConversationState.ORDER_PLACED
    || currentState === ConversationState.RESERVATION_PLACED;
  if (latestOrder && canEditExistingOrder && asksOrderUpdate) {
    return collectExistingOrderUpdate();
  }

  switch (currentState) {
    case ConversationState.INITIAL: {
      // Atajo numerico a la lista de opciones que se le muestra en el saludo
      // (threeOptionsList). Solo dispara si el mensaje es EXCLUSIVAMENTE el
      // numero (nada de "quiero 3 hamburguesas", eso sigue como cantidad de
      // producto mas abajo). Deterministico, sin IA: la lista invita a
      // responder con un numero y tiene que funcionar de verdad.
      const optionMatch = message.trim().match(/^([1-4])[.)]?$/);
      if (optionMatch) {
        const option = optionMatch[1];
        if (option === '1') {
          return {
            newState: ConversationState.TAKING_ORDER,
            responseMessage: `${menuMessage(context)}\n\nCuando elijas, escribime la cantidad y lo preparamos juntos 😊`,
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...menuSideEffects(context)],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        if (option === '2') {
          // El "2" es el atajo de reserva, no una cantidad de personas. No
          // se debe re-interpretar ese mismo texto como dato del borrador.
          const result = buildReservationStep({}, context);
          return {
            ...result,
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
          };
        }
        if (option === '3') {
          return {
            newState: ConversationState.INITIAL,
            responseMessage: '¡Claro! 😊 Escribime tu pregunta y te digo lo que tenga confirmado del restaurante.',
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        // option === '4': el cliente pidió explícitamente ver el menú. Aunque
        // no haya link, la lista interactiva sigue siendo útil.
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: `${menuMessage(context)}\n\nCuando elijas, escribime la cantidad y lo preparamos juntos 😊`,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...menuSideEffects(context)],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // Preguntas de menú y FAQ conocidas no necesitan IA y tampoco deben
      // convertir una consulta puntual en un pedido o borrar una reserva.
      if (MENU_REQUEST_REGEX.test(normalizedMessage)) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: menuMessage(context),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...menuSideEffects(context)],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // Sin \b final a proposito: la raiz "reserv" tiene que cazar reservar,
      // reserva y reservacion. Cerrarla con \b solo cazaria la palabra exacta.
      const isReservation = /\b(reserv|apartar|mesa)/i.test(normalizedMessage);

      if (isReservation) {
        const result = await collectReservationInfo(ConversationState.INITIAL);
        return {
          ...result,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
        };
      }

      // Una intencion explicita de reserva gana sobre una palabra secundaria
      // como "hora": "quiero reservar, a que hora" debe abrir la reserva y
      // no quedarse en la respuesta generica de FAQ.
      if (FAQ_REQUEST_REGEX.test(normalizedMessage)) {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: faqMessage(message, context),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // Intento gratis: si el primer mensaje ya trae productos identificables,
      // saltar directo a confirmar sin mandar el menu completo ni gastar IA.
      // Se limpia un saludo al inicio antes de parsear -- "Hola quiero 3
      // horchatas" sin esto ensucia el primer segmento y el fuzzy match
      // puede perder ese item en silencio (ver GREETING_PREFIX_REGEX).
      // strict=true: si un segmento no matchea con confianza (ej: "quiero 3
      // horchatas" con ruido antes del numero baja el score), se descarta
      // TODO el resultado en vez de mostrar un pedido parcial como si fuera
      // completo -- mejor pasarle la posta a la IA (mas abajo) que perder un
      // item en silencio en el primer contacto.
      const unavailable = unavailableVariant(message, context.menuItems);
      if (unavailable) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: unavailable.responseMessage,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
          pendingClarification: pendingProductAlternative(unavailable, 'new_order', ConversationState.TAKING_ORDER, message),
        };
      }

      const parsedItems = parseOrderText(stripGreetingPrefix(message), context.menuItems, undefined, true);
      if (parsedItems) {
        const draft: OrderDraft = { items: parsedItems.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })) };
        const result = buildOrderConfirmStep(draft, context);
        return {
          ...result,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
        };
      }

      // Saludo puro detectado sin IA: mismo texto fijo que la rama smalltalk
      // de abajo, pero sin gastar una llamada a OpenAI para algo que un regex
      // ya resuelve con certeza.
      if (GREETING_REGEX.test(message.trim())) {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}`,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (THANKS_REGEX.test(normalizedMessage) && normalizedMessage.length < 45) {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: `¡Con gusto! 😊\n\n${threeOptionsList(context.menuLink)}`,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      const routed = await routeConversationIntent(message, context.restaurantName, context.menuLink, deadline);

      if (routed?.intent === 'reservation') {
        const result = await collectReservationInfo(ConversationState.INITIAL);
        return {
          ...result,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
        };
      }

      if (routed?.intent === 'smalltalk') {
        // Texto fijo siempre, nunca el reply_text de la IA: un saludo es el
        // primer contacto y tiene que verse igual de animado cada vez, sin
        // depender de que el modelo respete tono/emojis/las 3 opciones.
        return {
          newState: ConversationState.INITIAL,
          responseMessage: friendlySmalltalk(context),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (routed?.intent === 'faq') {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: faqMessage(message, context),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (routed?.intent === 'off_topic') {
        return {
          ...offTopicReply(context.restaurantName),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
        };
      }

      if (routed?.intent === 'unclear') {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: intentClarificationPrompt(),
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
          pendingClarification: {
            kind: 'intent',
            fromState: ConversationState.INITIAL,
            requestedMessage: message,
            attempts: 0,
          },
        };
      }

      // routed?.intent === 'order': el mensaje ya tiene pinta de pedido (asi lo
      // clasifico la IA) pero el regex rapido de arriba no reconocio los
      // productos con confianza -- tipicamente porque viene mezclado con un
      // saludo ("Hola quiero 3 horchatas, 3 pupusas"). Antes de resignarse al
      // mensaje generico, se intenta extraer con IA: si saca algo, se salta
      // directo al resumen de confirmacion en el mismo mensaje.
      if (routed?.intent === 'order') {
        const result = await collectOrderInfo(ConversationState.INITIAL);
        if (result.pendingOrder && result.pendingOrder.length > 0) {
          return {
            ...result,
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
          };
        }
      }

      // routed === null (IA no configurada o caida) o la extraccion de arriba
      // no encontro productos: comportamiento de siempre, mandar el menu y
      // pasar a TAKING_ORDER. Texto fijo, no generado por IA: cero costo y
      // cero superficie de manipulacion en el primer contacto.
      return {
        newState: ConversationState.TAKING_ORDER,
        responseMessage: `${WELCOME_GREETING(context.restaurantName)}\n\n${menuMessage(context)}\n\n${threeOptionsList(context.menuLink)}\n\nSi querés pedir, escribime la cantidad y el producto; yo te ayudo a armarlo 😊`,
        sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...menuSideEffects(context)],
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      };
    }

    // Valor viejo del enum, ya no se transiciona aca desde INITIAL (ver arriba)
    // pero una conversacion que haya quedado en este estado antes del deploy
    // se recupera con gracia tratandola como TAKING_ORDER.
    case ConversationState.MENU_SENT:
    case ConversationState.TAKING_ORDER: {
      return collectOrderInfo(ConversationState.TAKING_ORDER);
    }

    case ConversationState.CONFIRMING: {
      const explicitlyChangesFlow = /\b(cambiar|pausar|hacer lo nuevo|mejor eso|otra cosa|quiero reservar|quiero pedir)\b/.test(normalizedMessage);
      const explicitlyKeepsFlow = /\b(seguir|continuar|terminar|lo que estabamos|mi pedido|mi reserva)\b/.test(normalizedMessage);
      const isConfirmation = (isAffirmativeReply(normalizedMessage) || explicitlyKeepsFlow) && !explicitlyChangesFlow;
      const isRejection = isNegativeReply(normalizedMessage) || explicitlyChangesFlow;

      if (isConfirmation && context.pendingOrder && context.pendingOrder.length > 0) {
        // Re-validar contra el menu fresco antes de confirmar a ciegas: si
        // algo cambio (precio, disponibilidad) desde que se mostro el
        // resumen, no se crea la orden con datos viejos.
        if (pendingOrderDrifted(context.pendingOrder, context.menuItems)) {
          const draft: OrderDraft = {
            items: context.pendingOrder.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })),
            notes: context.orderDraft?.notes,
          };
          return buildOrderConfirmStep(draft, context);
        }

        return {
          newState: ConversationState.ORDER_PLACED,
          responseMessage: `¡Listo, pedido confirmado! 🎉\nNúmero de orden: ${ORDER_ID_PLACEHOLDER}\nTe avisamos por acá cuando esté listo. Mientras siga pendiente, todavía podés agregar, quitar, cambiar cantidades o dejar una nota 😊 Cuando pase a preparación, ya no podré modificarlo. ¡Gracias por elegirnos!`,
          sideEffects: [
            {
              type: 'CREATE_ORDER',
              phoneNumber: context.conversation.phone_number,
              items: context.pendingOrder.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })),
              notes: context.orderDraft?.notes,
            },
          ],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (isRejection) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: 'Perfecto, no lo confirmo todavía 😊 Podés quitar, cambiar o agregar productos y armamos otro resumen.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // Ni "si" ni "no": puede ser una edicion libre ("quita la coca", "mejor
      // que sean 3"). Se intenta fusionar con IA y se vuelve a mostrar el
      // resumen antes de repetir la pregunta a secas.
      return collectOrderInfo(ConversationState.CONFIRMING);
    }

    case ConversationState.ORDER_PLACED: {
      if (THANKS_REGEX.test(normalizedMessage) && normalizedMessage.length < 45 && !/\b(pedido|reserva|menu|menu)\b/.test(normalizedMessage)) {
        if (isTrackableOrder(latestOrder)) {
          return {
            newState: ConversationState.ORDER_PLACED,
            responseMessage: '¡Con mucho gusto! 😊 Tu pedido sigue en seguimiento. Si necesitás agregar algo o saber cómo va, escribime por acá.',
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        return {
          newState: ConversationState.INITIAL,
          responseMessage: '¡Con mucho gusto! 😊 Si querés hacer otro pedido o reservar una mesa, escribime y seguimos.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }
      const result = await processMessage(ConversationState.INITIAL, message, {
        ...context,
        conversation: { ...context.conversation, state: ConversationState.INITIAL },
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      });

      // Un pedido pendiente/en preparacion mantiene disponible el seguimiento
      // aunque el mensaje haya sido solo un saludo, una pregunta de menu u
      // otra interaccion breve que naturalmente terminaria en INITIAL.
      const isInformationalFollowUp =
        MENU_REQUEST_REGEX.test(normalizedMessage)
        || FAQ_REQUEST_REGEX.test(normalizedMessage)
        || GREETING_REGEX.test(message.trim())
        || (THANKS_REGEX.test(normalizedMessage) && normalizedMessage.length < 45);
      if (
        isTrackableOrder(latestOrder)
        && (result.newState === ConversationState.INITIAL || (result.newState === ConversationState.TAKING_ORDER && isInformationalFollowUp))
      ) {
        return { ...result, newState: ConversationState.ORDER_PLACED };
      }
      return result;
    }

    case ConversationState.RESERVATION_DATE:
    case ConversationState.RESERVATION_PARTY:
    case ConversationState.RESERVATION_NAME: {
      return collectReservationInfo(currentState);
    }

    case ConversationState.RESERVATION_CONFIRM: {
      if (EXIT_REGEX.test(normalizedMessage)) {
        return exitToInitial();
      }

      const isConfirmation = isAffirmativeReply(normalizedMessage);
      const isRejection = isNegativeReply(normalizedMessage);

      const draft = context.reservationDraft;

      if (isConfirmation && draft?.reserved_at && draft?.party_size && draft?.customer_name) {
        // El borrador se queda rancio si el cliente tarda en confirmar. Mandarlo
        // asi al service haria saltar su validacion de fecha futura, y como el
        // webhook corre en fire-and-forget esa excepcion se traga: ni se guarda
        // la conversacion ni se responde, y el cliente queda atrapado en este
        // estado repitiendo "si" sin recibir nada.
        const dateStatus = reservationDateStatus(draft.reserved_at, context.now);
        if (dateStatus !== 'ok') {
          const cleanedDraft = { ...draft };
          delete cleanedDraft.reserved_at;
          return {
            newState: ConversationState.RESERVATION_DATE,
            responseMessage: reservationDateError(dateStatus),
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: cleanedDraft,
            orderDraft: null,
            pendingSwitch: null,
          };
        }

        return {
          newState: ConversationState.RESERVATION_PLACED,
          responseMessage: `¡Reserva confirmada! 🎉\nNúmero de reserva: ${RESERVATION_ID_PLACEHOLDER}\nTe esperamos con mucho gusto. Si necesitás cambiar algo, escribinos con tiempo 😊`,
          sideEffects: [
            { type: 'CREATE_RESERVATION', phoneNumber: context.conversation.phone_number, draft },
          ],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (isRejection) {
        return {
          newState: ConversationState.RESERVATION_DATE,
          responseMessage: 'Perfecto, la ajustamos 😊 Empecemos por la fecha: ¿qué día y a qué hora te gustaría venir?',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // Ni "si" ni "no": puede ser una correccion de ultimo momento ("cambia a
      // las 9", "mejor que sean 6"). Se intenta fusionar con IA y se vuelve a
      // mostrar el resumen antes de repetir la pregunta a secas.
      return collectReservationInfo(ConversationState.RESERVATION_CONFIRM);
    }

    case ConversationState.RESERVATION_PLACED: {
      if (THANKS_REGEX.test(normalizedMessage) && normalizedMessage.length < 45 && !/\b(pedido|reserva|menu|menu)\b/.test(normalizedMessage)) {
        return {
          newState: ConversationState.INITIAL,
          responseMessage: '¡Con mucho gusto! 😊 Si querés hacer un pedido o reservar otra mesa, escribime cuando quieras.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }
      return processMessage(ConversationState.INITIAL, message, {
        ...context,
        conversation: { ...context.conversation, state: ConversationState.INITIAL },
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      });
    }

    case ConversationState.SWITCH_CONFIRM: {
      const pending = context.pendingSwitch;

      if (!pending) {
        // Estado inconsistente (no deberia pasar): tratar como INITIAL.
        return processMessage(ConversationState.INITIAL, message, { ...context, conversation: { ...context.conversation, state: ConversationState.INITIAL } });
      }

      const explicitlyChangesFlow = /\b(cambiar|pausar|hacer lo nuevo|mejor eso|otra cosa|quiero reservar|quiero pedir)\b/.test(normalizedMessage);
      const explicitlyKeepsFlow = /\b(seguir|continuar|terminar|lo que estabamos|mi pedido|mi reserva)\b/.test(normalizedMessage);
      const isConfirmation = (isAffirmativeReply(normalizedMessage) || explicitlyKeepsFlow) && !explicitlyChangesFlow;
      const isRejection = isNegativeReply(normalizedMessage) || explicitlyChangesFlow;

      if (isConfirmation) {
        // El cliente prefiere seguir con lo que tenia en curso: se descarta la
        // pausa y se repite la pregunta del campo que estaba pendiente, con el
        // draft intacto (nunca se toco).
        if (pending.kind === 'reservation') {
          return {
            newState: pending.fromState,
            responseMessage: fieldPromptFor(pending.fromState),
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: context.reservationDraft,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        return {
          newState: pending.fromState,
          responseMessage: 'Dale, seguimos con tu pedido 😊 ¿Querés agregar algo más o ya lo confirmamos?',
          sideEffects: [],
          pendingOrder: context.pendingOrder,
          reservationDraft: null,
          orderDraft: context.orderDraft,
          pendingSwitch: null,
        };
      }

      if (isRejection) {
        // El cliente confirma que quiere cambiar de tema: se descarta el draft
        // en curso y se reprocesa el mensaje original desde cero, como si
        // llegara recien ahora.
        const freshContext: ConversationContext = {
          ...context,
          reservationDraft: null,
          orderDraft: null,
          pendingOrder: null,
          pendingSwitch: null,
          conversation: { ...context.conversation, state: ConversationState.INITIAL },
        };
        return processMessage(ConversationState.INITIAL, pending.originalMessage, freshContext);
      }

      // Ni "si" ni "no": repetir la pregunta de confirmacion sin tocar nada.
      return {
        newState: ConversationState.SWITCH_CONFIRM,
        responseMessage: switchConfirmPrompt(pending),
        sideEffects: [],
        pendingOrder: context.pendingOrder,
        reservationDraft: context.reservationDraft,
        orderDraft: context.orderDraft,
        pendingSwitch: pending,
      };
    }

    default: {
      return {
        newState: ConversationState.INITIAL,
        responseMessage: `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}`,
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      };
    }
  }
}
