import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { processMessage } from '../../src/modules/conversations/state-machine';
import { ConversationState, type ConversationContext, type Conversation } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';

const testDate = new Date('2025-08-15T14:30:00Z');
const now = testDate;
const timeZone = 'America/Mexico_City';

const menuItems: MenuItem[] = [
  {
    id: 1,
    tenant_id: 1,
    name: 'Hamburguesa Clasica',
    description: null,
    price: 8.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
];

const baseConversation: Conversation = {
  id: 1,
  tenant_id: 1,
  phone_number: '+5215555555555',
  state: ConversationState.INITIAL,
  last_message: null,
  reservation_draft: null,
  order_draft: null,
  pending_switch: null,
  created_at: testDate,
  updated_at: testDate,
};

function contextWith(overrides: Partial<ConversationContext> = {}): ConversationContext {
  return {
    conversation: baseConversation,
    menuItems,
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    restaurantName: 'Test Restaurant',
    menuLink: 'https://menu.example.com',
    tenantTimeZone: timeZone,
    now,
    ...overrides,
  };
}

describe('Switch de flujo a mitad de reserva o pedido', () => {
  it('pausa con SWITCH_CONFIRM si a mitad de RESERVATION_DATE el mensaje pide el menu', async () => {
    const result = await processMessage(
      ConversationState.RESERVATION_DATE,
      'quiero el menu',
      contextWith({ reservationDraft: {} }),
    );
    expect(result.newState).toBe(ConversationState.SWITCH_CONFIRM);
    expect(result.pendingSwitch).toEqual({
      kind: 'reservation',
      fromState: ConversationState.RESERVATION_DATE,
      originalMessage: 'quiero el menu',
    });
    // El draft de reserva se conserva intacto mientras se espera confirmacion.
    expect(result.reservationDraft).toEqual({});
  });

  it('si confirma seguir ("si"), retoma la pregunta pendiente y conserva el draft', async () => {
    const pendingSwitch = {
      kind: 'reservation' as const,
      fromState: ConversationState.RESERVATION_PARTY,
      originalMessage: 'quiero el menu',
    };
    const result = await processMessage(
      ConversationState.SWITCH_CONFIRM,
      'si',
      contextWith({ reservationDraft: { reserved_at: '2025-08-20T20:00:00.000Z' }, pendingSwitch }),
    );
    expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
    expect(result.reservationDraft).toEqual({ reserved_at: '2025-08-20T20:00:00.000Z' });
    expect(result.pendingSwitch).toBeNull();
  });

  it('si confirma el cambio ("no"), descarta el draft y reprocesa el mensaje original desde INITIAL', async () => {
    const pendingSwitch = {
      kind: 'reservation' as const,
      fromState: ConversationState.RESERVATION_DATE,
      originalMessage: 'quiero el menu',
    };
    const result = await processMessage(
      ConversationState.SWITCH_CONFIRM,
      'no',
      contextWith({ reservationDraft: { party_size: 4 }, pendingSwitch }),
    );
    // "quiero el menu" reprocesado desde INITIAL cae al saludo con link de menu.
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.responseMessage).toContain('https://menu.example.com');
    expect(result.reservationDraft).toBeNull();
    expect(result.pendingSwitch).toBeNull();
  });

  it('pausa con SWITCH_CONFIRM si a mitad de un pedido (TAKING_ORDER) el mensaje pide reservar', async () => {
    const result = await processMessage(
      ConversationState.TAKING_ORDER,
      'mejor quiero reservar una mesa',
      contextWith({ orderDraft: { items: [{ menu_item_id: 1, quantity: 1 }] } }),
    );
    expect(result.newState).toBe(ConversationState.SWITCH_CONFIRM);
    expect(result.pendingSwitch?.kind).toBe('order');
    expect(result.orderDraft).toEqual({ items: [{ menu_item_id: 1, quantity: 1 }] });
  });

  it('mensaje ambiguo en SWITCH_CONFIRM repite la pregunta sin tocar el draft', async () => {
    const pendingSwitch = {
      kind: 'reservation' as const,
      fromState: ConversationState.RESERVATION_DATE,
      originalMessage: 'quiero el menu',
    };
    const result = await processMessage(
      ConversationState.SWITCH_CONFIRM,
      'no se',
      contextWith({ reservationDraft: {}, pendingSwitch }),
    );
    expect(result.newState).toBe(ConversationState.SWITCH_CONFIRM);
    expect(result.pendingSwitch).toEqual(pendingSwitch);
  });
});
