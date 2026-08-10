import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { processMessage, unrecognizedFallback } from '../../src/modules/conversations/state-machine';
import { ConversationState, type Conversation, type ConversationContext } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';

const now = new Date('2025-08-15T14:30:00Z');

const menuItems: MenuItem[] = [
  {
    id: 1,
    tenant_id: 1,
    name: 'Hamburguesa Clasica',
    description: null,
    price: 8.5,
    category: 'comida',
    available: true,
    created_at: now,
  },
];

const baseConversation: Conversation = {
  id: 1,
  tenant_id: 1,
  phone_number: '+50370000000',
  state: ConversationState.TAKING_ORDER,
  last_message: null,
  reservation_draft: null,
  order_draft: null,
  pending_switch: null,
  pending_clarification: null,
  unrecognized_streak: 0,
  nudge_sent_at: null,
  created_at: now,
  updated_at: now,
};

function contextWith(overrides: Partial<ConversationContext> = {}): ConversationContext {
  return {
    conversation: baseConversation,
    menuItems,
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    restaurantName: 'Restaurante Prueba',
    menuLink: 'https://menu.example.com',
    tenantTimeZone: 'UTC',
    staffNotificationAvailable: true,
    now,
    ...overrides,
  };
}

describe('unrecognizedFallback', () => {
  // En el primer intento no se agrega texto extra: el mensaje del campo
  // (ej "No logre identificar el producto... escribime la cantidad y el
  // nombre") ya dice que se espera, y duplicarlo hacia que el cliente
  // recibiera la misma instruccion dos veces en un solo mensaje.
  it('streak 1: no agrega texto extra al mensaje del campo, sin avisar al equipo', () => {
    const result = unrecognizedFallback(1, contextWith());

    expect(result.notifyStaff).toBe(false);
    expect(result.message).toBe('');
  });

  it('streak 2: mensaje mas explicito con las opciones numeradas del menu, sin avisar al equipo', () => {
    const result = unrecognizedFallback(2, contextWith());

    expect(result.notifyStaff).toBe(false);
    expect(result.message).toContain('1) Hacer un pedido');
    expect(result.message).toContain('2) Reservar una mesa');
    expect(result.message).toContain('https://menu.example.com');
  });

  it('streak 3: avisa que le pasa el mensaje a una persona del equipo y notifyStaff es true', () => {
    const result = unrecognizedFallback(3, contextWith({ staffNotificationAvailable: true }));

    expect(result.notifyStaff).toBe(true);
    expect(result.message).toMatch(/equipo/i);
  });

  it('streak 3 con staffNotificationAvailable=false: notifyStaff false y el texto no promete el aviso', () => {
    const result = unrecognizedFallback(3, contextWith({ staffNotificationAvailable: false }));

    expect(result.notifyStaff).toBe(false);
    expect(result.message).not.toMatch(/le paso tu mensaje|le dejo tu mensaje|aviso al equipo/i);
    expect(result.message).toMatch(/restaurante/i);
  });

  it('el texto cambia entre streak 1, 2 y 3', () => {
    const context = contextWith();
    const first = unrecognizedFallback(1, context).message;
    const second = unrecognizedFallback(2, context).message;
    const third = unrecognizedFallback(3, context).message;

    expect(first).not.toBe(second);
    expect(second).not.toBe(third);
    expect(first).not.toBe(third);
  });
});

describe('processMessage: escalada por mensajes no entendidos seguidos', () => {
  it('tres mensajes seguidos que no se entienden en TAKING_ORDER escalan hasta avisar al equipo', async () => {
    const context1 = contextWith({ conversation: { ...baseConversation, unrecognized_streak: 0 }, unrecognizedStreak: 0 });
    const result1 = await processMessage(ConversationState.TAKING_ORDER, 'asdkjasdlk zxcvzxcv', context1);
    expect(result1.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result1.unrecognizedStreak).toBe(1);
    expect(result1.sideEffects.some((effect) => effect.type === 'NOTIFY_STAFF')).toBe(false);

    const context2 = contextWith({
      conversation: { ...baseConversation, unrecognized_streak: result1.unrecognizedStreak },
      unrecognizedStreak: result1.unrecognizedStreak,
    });
    const result2 = await processMessage(ConversationState.TAKING_ORDER, 'qwertyuiop lkjhgfds', context2);
    expect(result2.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result2.unrecognizedStreak).toBe(2);
    expect(result2.sideEffects.some((effect) => effect.type === 'NOTIFY_STAFF')).toBe(false);

    const context3 = contextWith({
      conversation: { ...baseConversation, unrecognized_streak: result2.unrecognizedStreak },
      unrecognizedStreak: result2.unrecognizedStreak,
    });
    const result3 = await processMessage(ConversationState.TAKING_ORDER, 'mnbvcxz poiuytrewq', context3);
    expect(result3.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result3.unrecognizedStreak).toBe(3);
    const notifyEffect = result3.sideEffects.find((effect) => effect.type === 'NOTIFY_STAFF');
    expect(notifyEffect).toBeDefined();
    if (notifyEffect?.type === 'NOTIFY_STAFF') {
      expect(notifyEffect.customerPhone).toBe(baseConversation.phone_number);
      expect(notifyEffect.message).toBe('mnbvcxz poiuytrewq');
    }
  });

  it('un mensaje no entendido no borra el orderDraft que ya existia', async () => {
    const existingDraft = { items: [{ menu_item_id: 1, quantity: 2 }], notes: 'sin cebolla' };
    const context = contextWith({
      orderDraft: existingDraft,
      pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
    });

    const result = await processMessage(ConversationState.TAKING_ORDER, 'asdkjasdlk zxcvzxcv', context);

    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.orderDraft).toEqual(existingDraft);
    expect(result.pendingOrder).toEqual([{ menuItem: menuItems[0]!, quantity: 2 }]);
  });

  it('un mensaje no entendido en CONFIRMING agrega la escalada sin perder la pregunta de confirmacion', async () => {
    const context = contextWith({
      conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
      orderDraft: { items: [{ menu_item_id: 1, quantity: 1 }] },
      pendingOrder: [{ menuItem: menuItems[0]!, quantity: 1 }],
    });

    const result = await processMessage(ConversationState.CONFIRMING, 'zxcvbnm asdfgh', context);

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.responseMessage).toMatch(/confirm/i);
    expect(result.orderDraft).toEqual({ items: [{ menu_item_id: 1, quantity: 1 }] });
    expect(result.unrecognizedStreak).toBe(1);
  });
});
