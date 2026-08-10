import { parseOrderText } from '../../shared/utils/order-parser';
import { normalizePhoneNumber } from '../../shared/utils/phone-validator';
import { upsertUser } from '../users/users.repository';
import { getAvailableMenuItems } from '../menu/menu.service';
import { createOrder } from '../orders/orders.service';
import { createReservation } from '../reservations/reservations.service';
import type { OrderItem } from '../orders/orders.types';
import { sendTextMessage, sendListMessage } from '../whatsapp/whatsapp.client';
import type { Tenant } from '../tenants/tenants.types';
import { findConversationByPhoneNumber, upsertConversation } from './conversations.repository';
import { ORDER_ID_PLACEHOLDER, RESERVATION_ID_PLACEHOLDER, processMessage } from './state-machine';
import { ConversationState, type Conversation, type ConversationContext, type SideEffect } from './conversations.types';

function buildFallbackConversation(tenantId: number, phoneNumber: string): Conversation {
  return {
    id: 0,
    tenant_id: tenantId,
    phone_number: phoneNumber,
    state: ConversationState.INITIAL,
    last_message: null,
    reservation_draft: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

async function runSideEffects(tenant: Tenant, sideEffects: SideEffect[]): Promise<{ orderId: number | null; reservationId: number | null }> {
  let createdOrderId: number | null = null;
  let createdReservationId: number | null = null;

  for (const sideEffect of sideEffects) {
    switch (sideEffect.type) {
      case 'UPSERT_USER': {
        await upsertUser(tenant.id, { phone_number: sideEffect.phoneNumber, restaurant_name: tenant.name });
        break;
      }
      case 'SEND_TEXT': {
        if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
          await sendTextMessage(
            { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
            sideEffect.phoneNumber,
            sideEffect.message
          );
        }
        break;
      }
      case 'SEND_MENU': {
        if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
          await sendListMessage(
            { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
            sideEffect.phoneNumber,
            sideEffect.items
          );
        }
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
        const order = await createOrder(tenant.id, { phone_number: sideEffect.phoneNumber, items, total });
        createdOrderId = order.id;
        break;
      }
      case 'CREATE_RESERVATION': {
        const reservation = await createReservation(tenant.id, {
          phone_number: sideEffect.phoneNumber,
          customer_name: sideEffect.draft.customer_name || 'Guest',
          party_size: sideEffect.draft.party_size || 1,
          reserved_at: sideEffect.draft.reserved_at ? new Date(sideEffect.draft.reserved_at) : new Date(),
          source: 'whatsapp',
          notes: sideEffect.draft.special_requests,
        });
        createdReservationId = reservation.id;
        break;
      }
      default:
        break;
    }
  }

  return { orderId: createdOrderId, reservationId: createdReservationId };
}

export async function processIncomingMessage(
  tenant: Tenant,
  phoneNumber: string,
  messageType: string,
  messageContent: string,
): Promise<void> {
  if (messageType !== 'text' || !messageContent.trim()) {
    return;
  }

  const normalizedPhoneNumber = normalizePhoneNumber(phoneNumber);
  const now = new Date();

  const menuItems = await getAvailableMenuItems(tenant.id);
  const existingConversation = await findConversationByPhoneNumber(tenant.id, normalizedPhoneNumber);
  const conversation = existingConversation ?? buildFallbackConversation(tenant.id, normalizedPhoneNumber);

  const pendingOrder =
    conversation.state === ConversationState.CONFIRMING && conversation.last_message
      ? parseOrderText(conversation.last_message, menuItems)
      : null;

  const context: ConversationContext = {
    conversation,
    menuItems,
    pendingOrder,
    reservationDraft: conversation.reservation_draft,
    restaurantName: tenant.name,
    menuLink: tenant.menu_link,
    tenantTimeZone: tenant.timezone,
    now,
  };

  const result = await processMessage(conversation.state, messageContent, context);

  // users.phone_number es referenciada por FK desde conversations y orders:
  // el UPSERT_USER debe ejecutarse antes de escribir la conversation o la orden.
  const { orderId: createdOrderId, reservationId: createdReservationId } = await runSideEffects(tenant, result.sideEffects);

  await upsertConversation(tenant.id, {
    phone_number: normalizedPhoneNumber,
    state: result.newState,
    last_message: messageContent,
    reservation_draft: result.reservationDraft,
  });

  let responseMessage = result.responseMessage;
  if (createdOrderId) {
    responseMessage = responseMessage.replace(ORDER_ID_PLACEHOLDER, `#${createdOrderId}`);
  }
  if (createdReservationId) {
    responseMessage = responseMessage.replace(RESERVATION_ID_PLACEHOLDER, `#${createdReservationId}`);
  }

  if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
    await sendTextMessage(
      { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
      normalizedPhoneNumber,
      responseMessage
    );
  }
}
