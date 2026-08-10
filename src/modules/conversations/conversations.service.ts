import { resolveOrderDraft } from '../../shared/utils/order-parser';
import { normalizePhoneNumber } from '../../shared/utils/phone-validator';
import { upsertUser } from '../users/users.repository';
import { getAvailableMenuItems } from '../menu/menu.service';
import { createOrder, getLatestOrderByPhoneNumber, updatePendingOrder, type PendingOrderUpdateResult } from '../orders/orders.service';
import type { Order } from '../orders/orders.types';
import { createReservation } from '../reservations/reservations.service';
import { sendTextMessage, sendListMessage } from '../whatsapp/whatsapp.client';
import type { Tenant } from '../tenants/tenants.types';
import { findConversationByPhoneNumber, upsertConversation } from './conversations.repository';
import {
  ORDER_ID_PLACEHOLDER,
  RESERVATION_ID_PLACEHOLDER,
  orderModificationBlockedMessage,
  orderUpdateUnavailableMessage,
  processMessage,
} from './state-machine';
import { ConversationState, type Conversation, type ConversationContext, type SideEffect } from './conversations.types';

// Meta puede entregar varios mensajes seguidos antes de que termine el turno
// anterior. Una cola por tenant+telefono evita que dos lecturas concurrentes
// pisen el mismo draft en este proceso (la restriccion unica de la base cubre
// la escritura, pero no el orden de los estados).
const conversationQueues = new Map<string, Promise<void>>();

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
    pending_clarification: null,
    unrecognized_streak: 0,
    nudge_sent_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

type MenuSideEffect = Extract<SideEffect, { type: 'SEND_MENU' }>;

async function runSideEffects(
  tenant: Tenant,
  sideEffects: SideEffect[],
): Promise<{
  orderId: number | null;
  reservationId: number | null;
  menuEffects: MenuSideEffect[];
  orderUpdate: PendingOrderUpdateResult | null;
}> {
  let createdOrderId: number | null = null;
  let createdReservationId: number | null = null;
  const menuEffects: MenuSideEffect[] = [];
  let orderUpdate: PendingOrderUpdateResult | null = null;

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
        // Se envia despues del texto principal para que "te muestro el menu"
        // llegue antes que la lista interactiva, no al reves.
        menuEffects.push(sideEffect);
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
      case 'UPDATE_ORDER': {
        orderUpdate = await updatePendingOrder(tenant.id, sideEffect.orderId, sideEffect.items, sideEffect.notes);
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

  return { orderId: createdOrderId, reservationId: createdReservationId, menuEffects, orderUpdate };
}

async function sendMenuEffects(tenant: Tenant, menuEffects: MenuSideEffect[]): Promise<void> {
  if (!tenant.whatsapp_phone_number_id || !tenant.whatsapp_access_token) return;

  for (const sideEffect of menuEffects) {
    await sendListMessage(
      { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
      sideEffect.phoneNumber,
      sideEffect.items,
    );
  }
}

function resolveInteractiveContent(
  messageType: string,
  messageContent: string,
  interactiveListItemId: string | null | undefined,
  menuItems: Awaited<ReturnType<typeof getAvailableMenuItems>>,
): string {
  if (messageType !== 'interactive' || !interactiveListItemId) return messageContent;

  // Las filas de WhatsApp tienen un limite de longitud para el titulo. El id
  // es la fuente de verdad y permite recuperar el nombre completo aunque el
  // titulo mostrado al cliente haya quedado truncado.
  const selectedItem = menuItems.find((item) => item.id.toString() === interactiveListItemId);
  return selectedItem ? `1 ${selectedItem.name}` : messageContent;
}

async function processIncomingMessageNow(
  tenant: Tenant,
  phoneNumber: string,
  messageType: string,
  messageContent: string,
  interactiveListItemId?: string | null,
): Promise<void> {
  const normalizedPhoneNumber = normalizePhoneNumber(phoneNumber);
  const hasSupportedContent =
    (messageType === 'text' || messageType === 'interactive')
    && (messageContent.trim().length > 0 || Boolean(interactiveListItemId));

  if (!hasSupportedContent) {
    if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
      await sendTextMessage(
        { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
        normalizedPhoneNumber,
        'Puedo ayudarte por este chat 😊 Escribime tu pedido, preguntame por el menú o decime si querés reservar una mesa.'
      );
    }
    return;
  }

  const now = new Date();
  let menuItems: Awaited<ReturnType<typeof getAvailableMenuItems>>;
  let conversation: Conversation;
  let latestOrder: Order | null;
  try {
    const [loadedMenuItems, existingConversation, loadedLatestOrder] = await Promise.all([
      getAvailableMenuItems(tenant.id),
      findConversationByPhoneNumber(tenant.id, normalizedPhoneNumber),
      getLatestOrderByPhoneNumber(tenant.id, normalizedPhoneNumber),
    ]);
    menuItems = loadedMenuItems;
    conversation = existingConversation ?? buildFallbackConversation(tenant.id, normalizedPhoneNumber);
    latestOrder = loadedLatestOrder;
  } catch (error) {
    console.error('Incoming WhatsApp preflight failed:', error instanceof Error ? error.message : error);
    if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
      await sendTextMessage(
        { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
        normalizedPhoneNumber,
        'Ahora mismo estoy teniendo un problema para consultar la información del restaurante 😕 Probá de nuevo en un momento y con gusto te atiendo.'
      );
    }
    return;
  }

  const effectiveMessageContent = resolveInteractiveContent(messageType, messageContent, interactiveListItemId, menuItems);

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
    pendingClarification: conversation.pending_clarification ?? null,
    unrecognizedStreak: conversation.unrecognized_streak ?? 0,
    restaurantName: tenant.name,
    menuLink: tenant.menu_link,
    tenantTimeZone: tenant.timezone,
    latestOrder,
    staffNotificationAvailable: Boolean(tenant.notification_phone_number && tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token),
    now,
  };

  try {
    const result = await processMessage(conversation.state, effectiveMessageContent, context);

    // users.phone_number es referenciada por FK desde conversations y orders:
    // el UPSERT_USER debe ejecutarse antes de escribir la conversation o la orden.
    const {
      orderId: createdOrderId,
      reservationId: createdReservationId,
      menuEffects,
      orderUpdate,
    } = await runSideEffects(tenant, result.sideEffects);

    const persistedState =
      latestOrder && (latestOrder.status === 'pending' || latestOrder.status === 'processing') && result.newState === ConversationState.INITIAL
        ? ConversationState.ORDER_PLACED
        : result.newState;

    await upsertConversation(tenant.id, {
      phone_number: normalizedPhoneNumber,
      state: persistedState,
      last_message: effectiveMessageContent,
      reservation_draft: result.reservationDraft,
      order_draft: result.orderDraft,
      pending_switch: result.pendingSwitch,
      pending_clarification: result.pendingClarification ?? null,
      unrecognized_streak: result.unrecognizedStreak ?? 0,
    });

    let responseMessage = result.responseMessage;
    if (createdOrderId) {
      responseMessage = responseMessage.replace(ORDER_ID_PLACEHOLDER, `#${createdOrderId}`);
    }
    if (createdReservationId) {
      responseMessage = responseMessage.replace(RESERVATION_ID_PLACEHOLDER, `#${createdReservationId}`);
    }

    if (orderUpdate && orderUpdate.kind !== 'updated') {
      if (orderUpdate.kind === 'blocked') {
        responseMessage = orderModificationBlockedMessage(orderUpdate.order);
      } else if (orderUpdate.kind === 'unavailable') {
        responseMessage = orderUpdateUnavailableMessage(orderUpdate.itemNames);
      } else if (orderUpdate.kind === 'not_found') {
        responseMessage = 'No pude encontrar ese pedido para actualizarlo 😕 No quiero confirmar un cambio a medias. Si querés, escribime de nuevo y lo revisamos juntos.';
      } else {
        responseMessage = 'No pude guardar ese cambio todavía 😕 Tu pedido no se modificó. Probá de nuevo en un momento y lo revisamos juntos.';
      }
    }

    if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
      await sendTextMessage(
        { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
        normalizedPhoneNumber,
        responseMessage
      );
    }

    await sendMenuEffects(tenant, menuEffects);
  } catch (error) {
    // Un fallo de base, Meta o una validacion de ultima milla no debe dejar al
    // cliente hablando solo. El mensaje evita prometer que se creo algo y le
    // pide una accion segura para reintentar sin inventar un numero.
    console.error('Incoming WhatsApp message processing failed:', error instanceof Error ? error.message : error);
    if (tenant.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
      await sendTextMessage(
        { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
        normalizedPhoneNumber,
        'Uy, tuve un problema al procesar ese mensaje 😕 No quiero confirmar algo a medias. Escribime de nuevo en un momento y lo revisamos juntos.'
      );
    }
  }
}

export function processIncomingMessage(
  tenant: Tenant,
  phoneNumber: string,
  messageType: string,
  messageContent: string,
  interactiveListItemId?: string | null,
): Promise<void> {
  const key = `${tenant.id}:${normalizePhoneNumber(phoneNumber)}`;
  const previous = conversationQueues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => processIncomingMessageNow(tenant, phoneNumber, messageType, messageContent, interactiveListItemId));

  conversationQueues.set(key, next);
  void next.finally(() => {
    if (conversationQueues.get(key) === next) {
      conversationQueues.delete(key);
    }
  }).catch(() => undefined);

  return next;
}
