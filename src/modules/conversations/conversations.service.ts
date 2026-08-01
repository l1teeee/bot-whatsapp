import { env } from '../../config/env';
import { parseOrderText } from '../../shared/utils/order-parser';
import { normalizePhoneNumber } from '../../shared/utils/phone-validator';
import { upsertUser } from '../users/users.repository';
import { getAvailableMenuItems } from '../menu/menu.service';
import { createOrder } from '../orders/orders.service';
import type { OrderItem } from '../orders/orders.types';
import { sendTextMessage, sendListMessage } from '../whatsapp/whatsapp.client';
import { findConversationByPhoneNumber, upsertConversation } from './conversations.repository';
import { ORDER_ID_PLACEHOLDER, processMessage } from './state-machine';
import { ConversationState, type Conversation, type ConversationContext, type SideEffect } from './conversations.types';

function buildFallbackConversation(phoneNumber: string): Conversation {
  return {
    id: 0,
    phone_number: phoneNumber,
    state: ConversationState.INITIAL,
    last_message: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

async function runSideEffects(sideEffects: SideEffect[]): Promise<number | null> {
  let createdOrderId: number | null = null;

  for (const sideEffect of sideEffects) {
    switch (sideEffect.type) {
      case 'UPSERT_USER': {
        await upsertUser({ phone_number: sideEffect.phoneNumber, restaurant_name: env.RESTAURANT_NAME });
        break;
      }
      case 'SEND_TEXT': {
        await sendTextMessage(sideEffect.phoneNumber, sideEffect.message);
        break;
      }
      case 'SEND_MENU': {
        await sendListMessage(sideEffect.phoneNumber, sideEffect.items);
        break;
      }
      case 'CREATE_ORDER': {
        const items: OrderItem[] = sideEffect.items.map((entry) => ({
          menu_item_id: entry.menuItem.id,
          name: entry.menuItem.name,
          quantity: entry.quantity,
          unit_price: entry.menuItem.price,
        }));
        const total = items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);
        const order = await createOrder({ phone_number: sideEffect.phoneNumber, items, total });
        createdOrderId = order.id;
        break;
      }
      default:
        break;
    }
  }

  return createdOrderId;
}

export async function processIncomingMessage(
  phoneNumber: string,
  messageType: string,
  messageContent: string,
): Promise<void> {
  if (messageType !== 'text' || !messageContent.trim()) {
    return;
  }

  const normalizedPhoneNumber = normalizePhoneNumber(phoneNumber);

  const menuItems = await getAvailableMenuItems();
  const existingConversation = await findConversationByPhoneNumber(normalizedPhoneNumber);
  const conversation = existingConversation ?? buildFallbackConversation(normalizedPhoneNumber);

  const pendingOrder =
    conversation.state === ConversationState.CONFIRMING && conversation.last_message
      ? parseOrderText(conversation.last_message, menuItems)
      : null;

  const context: ConversationContext = { conversation, menuItems, pendingOrder };

  const result = processMessage(conversation.state, messageContent, context);

  // users.phone_number es referenciada por FK desde conversations y orders:
  // el UPSERT_USER debe ejecutarse antes de escribir la conversation o la orden.
  const createdOrderId = await runSideEffects(result.sideEffects);

  await upsertConversation({
    phone_number: normalizedPhoneNumber,
    state: result.newState,
    last_message: messageContent,
  });

  const responseMessage = createdOrderId
    ? result.responseMessage.replace(ORDER_ID_PLACEHOLDER, `#${createdOrderId}`)
    : result.responseMessage;

  await sendTextMessage(normalizedPhoneNumber, responseMessage);
}
