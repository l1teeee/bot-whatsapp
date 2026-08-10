import { parseOrderText, type ParsedItem, SPANISH_NUMBER_WORDS } from '../../shared/utils/order-parser';
import { parseReservationDateTime, formatReservationDateTime } from '../../shared/utils/reservation-parser';
import { extractReservationInfo } from '../integrations/openai/reservation-extractor';
import { ConversationState, type ConversationContext, type ReservationDraft, type StateMachineResult } from './conversations.types';

export const ORDER_ID_PLACEHOLDER = '{{ORDER_ID}}';
export const RESERVATION_ID_PLACEHOLDER = '{{RESERVATION_ID}}';

const CONFIRMATION_REGEX = /^(si|s[ií]|ok|confirmo|dale)$/i;
const REJECTION_REGEX = /^(no|cancelar|cancela)$/i;
const EXIT_REGEX = /^(cancelar|salir)$/i;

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
  };
}

export async function processMessage(
  currentState: ConversationState,
  message: string,
  context: ConversationContext,
): Promise<StateMachineResult> {
  const normalizedMessage = message.trim().toLowerCase();

  async function collectReservationInfo(enteredFromState: ConversationState): Promise<StateMachineResult> {
    if (EXIT_REGEX.test(normalizedMessage)) {
      return exitToInitial();
    }

    const currentDraft: ReservationDraft = context.reservationDraft ?? {};
    const extraction = await extractReservationInfo(message, currentDraft, context.now, context.tenantTimeZone);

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

  switch (currentState) {
    case ConversationState.INITIAL: {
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

      return {
        newState: ConversationState.MENU_SENT,
        responseMessage: `Hola, bienvenido a ${context.restaurantName}. Escribenos lo que necesites y te ayudamos con tu pedido.`,
        sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
        pendingOrder: null,
        reservationDraft: null,
      };
    }

    case ConversationState.MENU_SENT: {
      const menuLinkText = context.menuLink
        ? `Puedes ver nuestro menu completo aqui: ${context.menuLink}\n\n`
        : '';
      return {
        newState: ConversationState.TAKING_ORDER,
        responseMessage: `${menuLinkText}Escribe los productos que deseas pedir (ej: "2 hamburguesas, 1 coca cola").`,
        sideEffects: [{ type: 'SEND_MENU', phoneNumber: context.conversation.phone_number, items: context.menuItems }],
        pendingOrder: null,
        reservationDraft: null,
      };
    }

    case ConversationState.TAKING_ORDER: {
      const parsedItems = parseOrderText(message, context.menuItems);

      if (!parsedItems) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage:
            'No pude identificar los productos de tu pedido. Por favor escribe cantidad y nombre del producto (ej: "2 hamburguesas, 1 coca cola").',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
        };
      }

      return {
        newState: ConversationState.CONFIRMING,
        responseMessage: `Este es tu pedido:\n\n${buildOrderSummary(parsedItems)}\n\nConfirmas? (si/no)`,
        sideEffects: [],
        pendingOrder: parsedItems,
        reservationDraft: null,
      };
    }

    case ConversationState.CONFIRMING: {
      const isConfirmation = CONFIRMATION_REGEX.test(normalizedMessage);
      const isRejection = REJECTION_REGEX.test(normalizedMessage);

      if (isConfirmation && context.pendingOrder && context.pendingOrder.length > 0) {
        return {
          newState: ConversationState.ORDER_PLACED,
          responseMessage: `Tu pedido fue confirmado. Numero de orden: ${ORDER_ID_PLACEHOLDER}. Te avisaremos cuando este listo.`,
          sideEffects: [
            { type: 'CREATE_ORDER', phoneNumber: context.conversation.phone_number, items: context.pendingOrder },
          ],
          pendingOrder: null,
          reservationDraft: null,
        };
      }

      if (isRejection) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: 'Sin problema, decime que productos deseas pedir.',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
        };
      }

      return {
        newState: ConversationState.CONFIRMING,
        responseMessage: 'Por favor responde "si" para confirmar o "no" para modificar tu pedido.',
        sideEffects: [],
        pendingOrder: context.pendingOrder,
        reservationDraft: null,
      };
    }

    case ConversationState.ORDER_PLACED: {
      return {
        newState: ConversationState.INITIAL,
        responseMessage: 'Deseas hacer un nuevo pedido? Escribenos cuando quieras.',
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: null,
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
        };
      }

      if (isRejection) {
        return {
          newState: ConversationState.RESERVATION_DATE,
          responseMessage: 'Sin problema, empecemos de nuevo. Que dia y hora prefieres?',
          sideEffects: [],
          pendingOrder: null,
          reservationDraft: null,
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
      };
    }

    default: {
      return {
        newState: ConversationState.INITIAL,
        responseMessage: `Hola, bienvenido a ${context.restaurantName}.`,
        sideEffects: [],
        pendingOrder: null,
        reservationDraft: null,
      };
    }
  }
}
