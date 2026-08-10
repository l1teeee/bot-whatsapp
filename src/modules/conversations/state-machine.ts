import { parseOrderText, resolveOrderDraft, pendingOrderDrifted, findMenuItemByName, type ParsedItem, SPANISH_NUMBER_WORDS } from '../../shared/utils/order-parser';
import { parseReservationDateTime, formatReservationDateTime } from '../../shared/utils/reservation-parser';
import { extractReservationInfo } from '../integrations/openai/reservation-extractor';
import { extractOrderInfo } from '../integrations/openai/order-extractor';
import { routeConversationIntent } from '../integrations/openai/intent-router';
import { ConversationState, type ConversationContext, type OrderDraft, type PendingSwitch, type ReservationDraft, type StateMachineResult } from './conversations.types';
import type { MenuItem } from '../menu/menu.types';

export const ORDER_ID_PLACEHOLDER = '{{ORDER_ID}}';
export const RESERVATION_ID_PLACEHOLDER = '{{RESERVATION_ID}}';

const CONFIRMATION_REGEX = /^(si|s[ií]|ok|confirmo|dale)$/i;
const REJECTION_REGEX = /^(no|cancelar|cancela)$/i;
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

// Saludo fijo, no generado por IA: mismo motivo que el resto del primer
// contacto, cero costo y cero superficie de manipulacion. El nombre viene
// siempre de tenants.name (context.restaurantName), nunca hardcodeado. Pocos
// emojis a proposito (2), no un cartel: animado sin saturar el chat.
const WELCOME_GREETING = (restaurantName: string): string => `Hola! 👋 Bienvenido a ${restaurantName}! 🎉 Que gusto tenerte por aqui.`;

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
  const menuOption = menuLink ? `4) Ver el menu 📋: ${menuLink}` : '';
  return [
    'Puedo ayudarte con:',
    '1) Hacer un pedido 🍽️',
    '2) Reservar una mesa 📅',
    '3) Responder preguntas sobre el restaurante ❓',
    menuOption,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildOrderSummary(items: ParsedItem[]): string {
  const lines = items.map((entry) => `- ${entry.quantity}x ${entry.menuItem.name}`);
  const total = items.reduce((sum, entry) => sum + entry.quantity * entry.menuItem.price, 0);
  return `${lines.join('\n')}\n\nTotal: $${total.toFixed(2)}`;
}

function exitToInitial(): StateMachineResult {
  return {
    newState: ConversationState.INITIAL,
    responseMessage: 'Sin problema, vuelve cuando quieras.',
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
  };
}

function offTopicReply(restaurantName: string): StateMachineResult {
  return {
    newState: ConversationState.INITIAL,
    responseMessage: `Solo puedo ayudarte con pedidos y reservas de ${restaurantName}.`,
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
  };
}

// Igual que offTopicReply pero sin resetear nada: la usa el chequeo global de
// blacklist, que corre en cualquier estado. Que alguien intente manipular el
// tono a mitad de un pedido no debe borrarle el pedido en curso.
function offTopicReplyPreserving(restaurantName: string, currentState: ConversationState, context: ConversationContext): StateMachineResult {
  return {
    newState: currentState,
    responseMessage: `Solo puedo ayudarte con pedidos y reservas de ${restaurantName}.`,
    sideEffects: [],
    pendingOrder: context.pendingOrder,
    reservationDraft: context.reservationDraft,
    orderDraft: context.orderDraft,
    pendingSwitch: context.pendingSwitch,
  };
}

// Deteccion barata (sin IA) de que el mensaje probablemente sea otra cosa
// distinta al campo que se esta pidiendo ahora mismo. Deliberadamente
// conservadora: solo dispara con senales explicitas (palabra "menu", raiz de
// reserva, o productos identificables), nunca por descarte generico -- asi
// "mañana a las 8" nunca se confunde con otra intencion.
type OtherIntent = { kind: 'reservation' } | { kind: 'order'; parsedItems: ParsedItem[] } | { kind: 'menu' };

function detectOtherIntent(message: string, menuItems: MenuItem[]): OtherIntent | null {
  // Sin \b final a proposito, misma razon que isReservation mas abajo: la
  // raiz "reserv" tiene que cazar reservar/reserva/reservacion.
  if (/\b(reserv|apartar)/i.test(message)) {
    return { kind: 'reservation' };
  }
  if (/\bmenu\b/i.test(message)) {
    return { kind: 'menu' };
  }
  const parsedItems = parseOrderText(message, menuItems);
  if (parsedItems) {
    return { kind: 'order', parsedItems };
  }
  return null;
}

function switchConfirmPrompt(pending: PendingSwitch): string {
  const otherLabel = pending.kind === 'reservation' ? 'tu reserva' : 'tu pedido';
  return `Estas a mitad de ${otherLabel} en curso. Queres seguir con eso o preferis hacer otra cosa? Responde "si" para seguir o "no" para cambiar.`;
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
  };
}

function fieldPromptFor(state: ConversationState): string {
  switch (state) {
    case ConversationState.RESERVATION_DATE:
      return 'Que dia y hora prefieres? (ej: "manana a las 8", "viernes 20/8 a las 20:30")';
    case ConversationState.RESERVATION_PARTY:
      return 'Cuantas personas seran? (1 a 20)';
    case ConversationState.RESERVATION_NAME:
    default:
      return 'A que nombre hacemos la reserva?';
  }
}

function nextMissingField(draft: ReservationDraft): ConversationState | null {
  if (!draft.reserved_at) return ConversationState.RESERVATION_DATE;
  if (!draft.party_size) return ConversationState.RESERVATION_PARTY;
  if (!draft.customer_name) return ConversationState.RESERVATION_NAME;
  return null;
}

// Punto unico donde se decide el siguiente paso una vez fusionados los campos
// (via IA o via el fallback por regex): si falta algo se repregunta ese campo
// solo, si no se arma el resumen. Asi ambas rutas de extraccion comparten el
// mismo criterio de "que falta" y el resumen queda igual sea cual sea el
// origen de los datos.
function buildReservationStep(draft: ReservationDraft, context: ConversationContext): StateMachineResult {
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
    };
  }

  const reservedDate = draft.reserved_at ? new Date(draft.reserved_at) : null;
  const formattedDate = reservedDate ? formatReservationDateTime(reservedDate, context.tenantTimeZone) : '';
  const notesLine = draft.special_requests ? `\n- Nota: ${draft.special_requests}` : '';

  return {
    newState: ConversationState.RESERVATION_CONFIRM,
    responseMessage: `Resumen:\n- Fecha: ${formattedDate}\n- Personas: ${draft.party_size}\n- Nombre: ${draft.customer_name}${notesLine}\n\nConfirmas? (si/no)`,
    sideEffects: [],
    pendingOrder: null,
    reservationDraft: draft,
    orderDraft: null,
    pendingSwitch: null,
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
          ? 'Ese producto ya no esta disponible. Que otra cosa te gustaria pedir?'
          : 'No pude identificar los productos de tu pedido. Por favor escribe cantidad y nombre del producto (ej: "2 hamburguesas, 1 coca cola").',
      sideEffects: [],
      pendingOrder: null,
      reservationDraft: null,
      orderDraft: null,
      pendingSwitch: null,
    };
  }

  const cleanedDraft: OrderDraft = {
    items: items.map((entry) => ({ menu_item_id: entry.menuItem.id, quantity: entry.quantity })),
    notes: draft.notes,
  };
  const notesLine = cleanedDraft.notes ? `\n\nNota: ${cleanedDraft.notes}` : '';
  const driftNote = droppedCount > 0 ? '\n\n(Uno o mas productos ya no estan disponibles, los saque del pedido.)' : '';

  return {
    newState: ConversationState.CONFIRMING,
    responseMessage: `Este es tu pedido:\n\n${buildOrderSummary(items)}${notesLine}${driftNote}\n\nConfirmas? (si/no)`,
    sideEffects: [],
    pendingOrder: items,
    reservationDraft: null,
    orderDraft: cleanedDraft,
    pendingSwitch: null,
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

export async function processMessage(
  currentState: ConversationState,
  message: string,
  context: ConversationContext,
): Promise<StateMachineResult> {
  const normalizedMessage = message.trim().toLowerCase();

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
    return {
      newState: currentState,
      responseMessage: 'Ya le avise a alguien del equipo, en un momento te contactan. Mientras tanto, en que mas te ayudo?',
      sideEffects: [
        { type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number },
        { type: 'NOTIFY_STAFF', customerPhone: context.conversation.phone_number, message },
      ],
      pendingOrder: context.pendingOrder,
      reservationDraft: context.reservationDraft,
      orderDraft: context.orderDraft,
      pendingSwitch: context.pendingSwitch,
    };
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
      if (other && other.kind !== 'reservation') {
        return pauseForSwitch('reservation', enteredFromState, message, context);
      }
    }

    const currentDraft: ReservationDraft = context.reservationDraft ?? {};
    const extraction = await extractReservationInfo(message, currentDraft, context.now, context.tenantTimeZone, context.restaurantName);

    if (extraction === null) {
      if (enteredFromState === ConversationState.RESERVATION_DATE) {
        const parsedDate = parseReservationDateTime(message, context.now, context.tenantTimeZone);
        if (!parsedDate) {
          return {
            newState: ConversationState.RESERVATION_DATE,
            responseMessage: 'No pude entender la fecha. Por favor intenta con: "manana a las 8", "viernes 20/8 a las 20:30", "hoy a las 14.30".',
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: currentDraft,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        return buildReservationStep({ ...currentDraft, reserved_at: parsedDate.toISOString() }, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_PARTY) {
        const trimmed = normalizedMessage.trim();
        const digit = parseInt(trimmed, 10);
        const wordMatch = Object.entries(SPANISH_NUMBER_WORDS).find(([word]) => normalizedMessage.startsWith(word));
        const partySize = !isNaN(digit) && digit >= 1 && digit <= 20 ? digit : wordMatch ? wordMatch[1] : null;

        if (partySize === null || partySize < 1 || partySize > 20) {
          return {
            newState: ConversationState.RESERVATION_PARTY,
            responseMessage: 'Por favor responde un numero entre 1 y 20. (ej: "4" o "cuatro")',
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: currentDraft,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        return buildReservationStep({ ...currentDraft, party_size: partySize }, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_NAME) {
        const name = message.trim();
        if (name.length < 2 || name.length > 80) {
          return {
            newState: ConversationState.RESERVATION_NAME,
            responseMessage: 'El nombre debe tener entre 2 y 80 caracteres. Por favor intenta de nuevo.',
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: currentDraft,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        return buildReservationStep({ ...currentDraft, customer_name: name }, context);
      }

      if (enteredFromState === ConversationState.RESERVATION_CONFIRM) {
        return {
          newState: ConversationState.RESERVATION_CONFIRM,
          responseMessage: 'Por favor responde "si" para confirmar o "no" para modificar tu reserva.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: currentDraft,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      // enteredFromState === INITIAL: sin IA no se intenta leer fecha/personas/
      // nombre del mensaje que disparo la reserva, igual que en el flujo original.
      return buildReservationStep(currentDraft, context);
    }

    const draft: ReservationDraft = { ...currentDraft };

    if (extraction.reserved_at) {
      const parsedDate = new Date(extraction.reserved_at);
      if (parsedDate > context.now) {
        draft.reserved_at = extraction.reserved_at;
      }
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
    const extraction = await extractOrderInfo(message, currentDraft, context.menuItems, context.restaurantName);

    if (extraction === null) {
      if (enteredFromState === ConversationState.CONFIRMING) {
        return {
          newState: ConversationState.CONFIRMING,
          responseMessage: 'Por favor responde "si" para confirmar o "no" para modificar tu pedido.',
          sideEffects: [],
          pendingOrder: context.pendingOrder,
          reservationDraft: null,
          orderDraft: currentDraft,
          pendingSwitch: null,
        };
      }

      // TAKING_ORDER (o MENU_SENT cayendo aca): antes de intentar el re-parseo
      // completo de siempre, ver si en realidad el cliente cambio de tema
      // (quiere reservar, pide el menu de nuevo) y pausar con confirmacion.
      const other = detectOtherIntent(message, context.menuItems);
      if (other?.kind === 'reservation') {
        return pauseForSwitch('order', enteredFromState, message, context);
      }

      const parsedItems = parseOrderText(message, context.menuItems);
      if (!parsedItems) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage:
            'No pude identificar los productos de tu pedido. Por favor escribe cantidad y nombre del producto (ej: "2 hamburguesas, 1 coca cola").',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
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
            ? 'Por favor responde "si" para confirmar o "no" para modificar tu pedido.'
            : 'Que te gustaria pedir?'),
        sideEffects: [],
        pendingOrder: context.pendingOrder,
        reservationDraft: null,
        orderDraft: currentDraft,
        pendingSwitch: null,
      };
    }

    let items = extraction.clear_all ? [] : [...currentDraft.items];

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
      if (existingIndex >= 0) {
        items[existingIndex] = { menu_item_id: resolvedId, quantity: add.quantity };
      } else {
        items.push({ menu_item_id: resolvedId, quantity: add.quantity });
      }
    }

    const notes = extraction.notes ? (currentDraft.notes ? `${currentDraft.notes}; ${extraction.notes}` : extraction.notes) : currentDraft.notes;

    return buildOrderConfirmStep({ items, notes }, context);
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
          const menuLinkLine = context.menuLink ? `\n\nPuedes ver el menu completo aqui: ${context.menuLink}` : '';
          return {
            newState: ConversationState.TAKING_ORDER,
            responseMessage: `Dale! Te comparto el menu.${menuLinkLine}\n\nContame que te gustaria pedir (ej: "2 hamburguesas, 1 coca cola").`,
            sideEffects: [
              { type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number },
              { type: 'SEND_MENU', phoneNumber: context.conversation.phone_number, items: context.menuItems },
            ],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        if (option === '2') {
          const result = await collectReservationInfo(ConversationState.INITIAL);
          return {
            ...result,
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
          };
        }
        if (option === '3') {
          return {
            newState: ConversationState.INITIAL,
            responseMessage: 'Contame que necesitas saber sobre el restaurante.',
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
        // option === '4': ver el menu. Sin link cargado no hay nada que
        // mostrar, se trata igual que la opcion 1 (arrancar pedido).
        if (context.menuLink) {
          return {
            newState: ConversationState.TAKING_ORDER,
            responseMessage: `Aca esta el menu: ${context.menuLink}\n\nContame que te gustaria pedir (ej: "2 hamburguesas, 1 coca cola").`,
            sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }
      }

      // Sin \b final a proposito: la raiz "reserv" tiene que cazar reservar,
      // reserva y reservacion. Cerrarla con \b solo cazaria la palabra exacta.
      const isReservation = /\b(reserv|apartar|mesa)/i.test(message);

      if (isReservation) {
        const result = await collectReservationInfo(ConversationState.INITIAL);
        return {
          ...result,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }, ...result.sideEffects],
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

      const routed = await routeConversationIntent(message, context.restaurantName, context.menuLink);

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
          responseMessage: `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}`,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
        };
      }

      if (routed?.intent === 'faq') {
        // Aca si se usa el reply_text de la IA: una pregunta puntual (horario,
        // metodos de pago) necesita datos reales, no el saludo generico.
        return {
          newState: ConversationState.INITIAL,
          responseMessage: routed.reply_text ?? `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}`,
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
          responseMessage: `${WELCOME_GREETING(context.restaurantName)}\n\n${threeOptionsList(context.menuLink)}\n\nContame que necesitas.`,
          sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
          pendingOrder: null,
          reservationDraft: null,
          orderDraft: null,
          pendingSwitch: null,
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
      const menuLinkLine = context.menuLink ? `\n\nPuedes ver el menu completo aqui: ${context.menuLink}` : '';
      return {
        newState: ConversationState.TAKING_ORDER,
        responseMessage: `${WELCOME_GREETING(context.restaurantName)}${menuLinkLine}\n\n${threeOptionsList(context.menuLink)}\n\nContame que te gustaria pedir (ej: "2 hamburguesas, 1 coca cola").`,
        sideEffects: [
          { type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number },
          { type: 'SEND_MENU', phoneNumber: context.conversation.phone_number, items: context.menuItems },
        ],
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
      const isConfirmation = CONFIRMATION_REGEX.test(normalizedMessage);
      const isRejection = REJECTION_REGEX.test(normalizedMessage);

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
          responseMessage: `Tu pedido fue confirmado. Numero de orden: ${ORDER_ID_PLACEHOLDER}. Te avisaremos cuando este listo.`,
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
          responseMessage: 'Sin problema, decime que productos deseas pedir.',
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
      return {
        newState: ConversationState.INITIAL,
        responseMessage: 'Deseas hacer un nuevo pedido? Escribenos cuando quieras.',
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      };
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

      const isConfirmation = CONFIRMATION_REGEX.test(normalizedMessage);
      const isRejection = REJECTION_REGEX.test(normalizedMessage);

      const draft = context.reservationDraft;

      if (isConfirmation && draft?.reserved_at && draft?.party_size && draft?.customer_name) {
        // El borrador se queda rancio si el cliente tarda en confirmar. Mandarlo
        // asi al service haria saltar su validacion de fecha futura, y como el
        // webhook corre en fire-and-forget esa excepcion se traga: ni se guarda
        // la conversacion ni se responde, y el cliente queda atrapado en este
        // estado repitiendo "si" sin recibir nada.
        if (new Date(draft.reserved_at) <= context.now) {
          return {
            newState: ConversationState.RESERVATION_DATE,
            responseMessage: 'Esa hora ya paso. Que dia y hora prefieres?',
            sideEffects: [],
            pendingOrder: null,
            reservationDraft: null,
            orderDraft: null,
            pendingSwitch: null,
          };
        }

        return {
          newState: ConversationState.RESERVATION_PLACED,
          responseMessage: `Tu reserva fue confirmada. Numero de reserva: ${RESERVATION_ID_PLACEHOLDER}. Te esperamos!`,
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
          responseMessage: 'Sin problema, empecemos de nuevo. Que dia y hora prefieres?',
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
      return {
        newState: ConversationState.INITIAL,
        responseMessage: 'Deseas hacer otra reserva o un pedido? Escribenos cuando quieras.',
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: null,
        orderDraft: null,
        pendingSwitch: null,
      };
    }

    case ConversationState.SWITCH_CONFIRM: {
      const pending = context.pendingSwitch;

      if (!pending) {
        // Estado inconsistente (no deberia pasar): tratar como INITIAL.
        return processMessage(ConversationState.INITIAL, message, { ...context, conversation: { ...context.conversation, state: ConversationState.INITIAL } });
      }

      const isConfirmation = CONFIRMATION_REGEX.test(normalizedMessage);
      const isRejection = REJECTION_REGEX.test(normalizedMessage);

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
          responseMessage: 'Dale, seguimos con tu pedido. Que mas te gustaria agregar o confirmas?',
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
