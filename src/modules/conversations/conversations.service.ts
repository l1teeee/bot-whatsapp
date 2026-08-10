import { resolveOrderDraft } from '../../shared/utils/order-parser';
import { normalizePhoneNumber } from '../../shared/utils/phone-validator';
import { upsertUser } from '../users/users.repository';
import { getAvailableMenuItems } from '../menu/menu.service';
import { createOrder } from '../orders/orders.service';
import { createReservation } from '../reservations/reservations.service';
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
    order_draft: null,
    pending_switch: null,
    nudge_sent_at: null,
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
        // createOrder resuelve nombre/precio/total contra menu_items en vivo,
        // nunca confia en datos precomputados de la capa de conversacion.
        const order = await createOrder(tenant.id, {
          phone_number: sideEffect.phoneNumber,
          items: sideEffect.items,
          notes: sideEffect.notes,
        });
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
      case 'NOTIFY_STAFF': {
        // Opcional: sin notification_phone_number configurado, no hace nada
        // (mismo patron que Google Calendar/OpenAI).
        if (tenant.notification_phone_number && tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
          await sendTextMessage(
            { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
            tenant.notification_phone_number,
            `Aviso: un cliente pidio hablar con alguien del equipo.\n\nTelefono: ${sideEffect.customerPhone}\nMensaje: "${sideEffect.message}"\n\nRespondele directo por WhatsApp.`
          );
        }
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

  // Resuelto contra el menu fresco de este turno, no re-parseado de texto
  // crudo: un item que cambio de precio o disponibilidad desde el ultimo
  // turno se detecta aca en vez de arrastrarse en silencio.
  const pendingOrder = conversation.order_draft
    ? resolveOrderDraft(conversation.order_draft.items, menuItems).items
    : null;

  const context: ConversationContext = {
    conversation,
    menuItems,
    pendingOrder,
    reservationDraft: conversation.reservation_draft,
    orderDraft: conversation.order_draft,
    pendingSwitch: conversation.pending_switch,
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
    order_draft: result.orderDraft,
    pending_switch: result.pendingSwitch,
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
