import { parseOrderText, type ParsedItem } from '../../shared/utils/order-parser';
import { ConversationState, type ConversationContext, type StateMachineResult } from './conversations.types';

export const ORDER_ID_PLACEHOLDER = '{{ORDER_ID}}';

function buildOrderSummary(items: ParsedItem[]): string {
  const lines = items.map((entry) => `- ${entry.quantity}x ${entry.menuItem.name}`);
  const total = items.reduce((sum, entry) => sum + entry.quantity * entry.menuItem.price, 0);
  return `${lines.join('\n')}\n\nTotal: $${total.toFixed(2)}`;
}

export function processMessage(
  currentState: ConversationState,
  message: string,
  context: ConversationContext,
): StateMachineResult {
  const normalizedMessage = message.trim().toLowerCase();

  switch (currentState) {
    case ConversationState.INITIAL: {
      return {
        newState: ConversationState.MENU_SENT,
        responseMessage: `Hola, bienvenido a ${context.restaurantName}. Escribenos lo que necesites y te ayudamos con tu pedido.`,
        sideEffects: [{ type: 'UPSERT_USER', phoneNumber: context.conversation.phone_number }],
        pendingOrder: null,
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
        };
      }

      return {
        newState: ConversationState.CONFIRMING,
        responseMessage: `Este es tu pedido:\n\n${buildOrderSummary(parsedItems)}\n\nConfirmas? (si/no)`,
        sideEffects: [],
        pendingOrder: parsedItems,
      };
    }

    case ConversationState.CONFIRMING: {
      const isConfirmation = /^(si|s[ií]|ok|confirmo|dale)$/i.test(normalizedMessage);
      const isRejection = /^(no|cancelar|cancela)$/i.test(normalizedMessage);

      if (isConfirmation && context.pendingOrder && context.pendingOrder.length > 0) {
        return {
          newState: ConversationState.ORDER_PLACED,
          responseMessage: `Tu pedido fue confirmado. Numero de orden: ${ORDER_ID_PLACEHOLDER}. Te avisaremos cuando este listo.`,
          sideEffects: [
            { type: 'CREATE_ORDER', phoneNumber: context.conversation.phone_number, items: context.pendingOrder },
          ],
          pendingOrder: null,
        };
      }

      if (isRejection) {
        return {
          newState: ConversationState.TAKING_ORDER,
          responseMessage: 'Sin problema, decime que productos deseas pedir.',
          sideEffects: [],
          pendingOrder: null,
        };
      }

      return {
        newState: ConversationState.CONFIRMING,
        responseMessage: 'Por favor responde "si" para confirmar o "no" para modificar tu pedido.',
        sideEffects: [],
        pendingOrder: context.pendingOrder,
      };
    }

    case ConversationState.ORDER_PLACED: {
      return {
        newState: ConversationState.INITIAL,
        responseMessage: 'Deseas hacer un nuevo pedido? Escribenos cuando quieras.',
        sideEffects: [],
        pendingOrder: null,
      };
    }

    default: {
      return {
        newState: ConversationState.INITIAL,
        responseMessage: `Hola, bienvenido a ${context.restaurantName}.`,
        sideEffects: [],
        pendingOrder: null,
      };
    }
  }
}
