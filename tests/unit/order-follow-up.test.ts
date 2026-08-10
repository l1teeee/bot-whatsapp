import './test-env-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractOrderInfo } from '../../src/modules/integrations/openai/order-extractor';
import { ConversationState, type Conversation, type ConversationContext } from '../../src/modules/conversations/conversations.types';
import { processMessage } from '../../src/modules/conversations/state-machine';
import type { MenuItem } from '../../src/modules/menu/menu.types';
import type { Order } from '../../src/modules/orders/orders.types';

vi.mock('../../src/modules/integrations/openai/order-extractor', () => ({
  extractOrderInfo: vi.fn(),
}));

const mockedOrderExtraction = vi.mocked(extractOrderInfo);
const now = new Date('2026-08-10T18:00:00.000Z');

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
  {
    id: 2,
    tenant_id: 1,
    name: 'Coca Cola',
    description: null,
    price: 2,
    category: 'bebida',
    available: true,
    created_at: now,
  },
  {
    id: 3,
    tenant_id: 1,
    name: 'Horchata',
    description: null,
    price: 2.5,
    category: 'bebida',
    available: true,
    created_at: now,
  },
  {
    id: 4,
    tenant_id: 1,
    name: 'Pupusa',
    description: null,
    price: 1.5,
    category: 'comida',
    available: true,
    created_at: now,
  },
  {
    id: 5,
    tenant_id: 1,
    name: 'Pupusa de Queso',
    description: null,
    price: 1.75,
    category: 'comida',
    available: true,
    created_at: now,
  },
  {
    id: 6,
    tenant_id: 1,
    name: 'Pupusa de Frijol',
    description: null,
    price: 1.5,
    category: 'comida',
    available: true,
    created_at: now,
  },
];

const baseConversation: Conversation = {
  id: 10,
  tenant_id: 1,
  phone_number: '+50370000000',
  state: ConversationState.ORDER_PLACED,
  last_message: null,
  reservation_draft: null,
  order_draft: null,
  pending_switch: null,
  nudge_sent_at: null,
  created_at: now,
  updated_at: now,
};

function pendingOrder(status: Order['status'] = 'pending'): Order {
  return {
    id: 42,
    tenant_id: 1,
    phone_number: baseConversation.phone_number,
    items: [{ menu_item_id: 1, name: 'Hamburguesa Clasica', quantity: 2, unit_price: 8.5 }],
    total: 17,
    status,
    notes: null,
    position: 0,
    created_at: now,
    updated_at: now,
  };
}

function contextWith(order: Order, state = ConversationState.ORDER_PLACED): ConversationContext {
  return {
    conversation: { ...baseConversation, state },
    menuItems,
    pendingOrder: null,
    reservationDraft: null,
    orderDraft: null,
    pendingSwitch: null,
    restaurantName: 'Restaurante Prueba',
    menuLink: null,
    tenantTimeZone: 'America/El_Salvador',
    latestOrder: order,
    now,
  };
}

beforeEach(() => {
  mockedOrderExtraction.mockReset();
  mockedOrderExtraction.mockResolvedValue(null);
});

describe('seguimiento y cambios despues de crear un pedido', () => {
  it('agrega productos a un pedido pendiente y conserva los productos anteriores', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'quiero agregar 1 coca cola',
      contextWith(pendingOrder()),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    const update = result.sideEffects.find((effect) => effect.type === 'UPDATE_ORDER');
    expect(update).toMatchObject({ type: 'UPDATE_ORDER', orderId: 42 });
    if (update?.type === 'UPDATE_ORDER') {
      expect(update.items).toEqual([
        { menu_item_id: 1, name: 'Hamburguesa Clasica', quantity: 2, unit_price: 8.5 },
        { menu_item_id: 2, name: 'Coca Cola', quantity: 1, unit_price: 2 },
      ]);
    }
  });

  it('explica que un pedido confirmado pendiente todavía admite modificaciones', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'quiero hacer un cambio a mi pedido',
      contextWith(pendingOrder()),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.sideEffects.some((effect) => effect.type === 'UPDATE_ORDER')).toBe(false);
    expect(result.responseMessage).toMatch(/sigue pendiente/i);
    expect(result.responseMessage).toMatch(/realizar modificaciones/i);
  });

  it('ofrece alternativas cuando la variante solicitada no está disponible', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'agrega 2 pupusas de ayote',
      contextWith(pendingOrder()),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.sideEffects.some((effect) => effect.type === 'UPDATE_ORDER')).toBe(false);
    expect(result.responseMessage).toMatch(/actualmente no contamos con ayote/i);
    expect(result.responseMessage).toMatch(/pupusa de queso|pupusa de frijol/i);
    expect(result.responseMessage).toMatch(/cambiarla/i);
  });

  it.each(['agrega 2 pupusas', 'coloque 2 pupusas'])('corrige una cantidad menor devuelta por IA usando el numero explicito del mensaje: %s', async (message) => {
    mockedOrderExtraction.mockResolvedValueOnce({
      add_or_update_items: [{ menu_item_id: 4, name_hint: 'pupusas', quantity: 1 }],
      remove_items: [],
      notes: null,
      clear_all: false,
      switch_intent: null,
      off_flow_reply: null,
    });

    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      message,
      contextWith(pendingOrder()),
    );

    const update = result.sideEffects.find((effect) => effect.type === 'UPDATE_ORDER');
    expect(update?.type).toBe('UPDATE_ORDER');
    if (update?.type === 'UPDATE_ORDER') {
      expect(update.items.find((item) => item.menu_item_id === 4)?.quantity).toBe(2);
    }
  });

  it('acepta una nota natural sin confundirla con un producto nuevo', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'que la horchata sea de morro',
      contextWith(pendingOrder()),
    );

    const update = result.sideEffects.find((effect) => effect.type === 'UPDATE_ORDER');
    expect(update?.type).toBe('UPDATE_ORDER');
    if (update?.type === 'UPDATE_ORDER') {
      expect(update.items).toHaveLength(1);
      expect(update.notes).toContain('horchata sea de morro');
    }
  });

  it('permite una frase corta de producto como agregado mientras sigue pendiente', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'una horchata',
      contextWith(pendingOrder()),
    );

    const update = result.sideEffects.find((effect) => effect.type === 'UPDATE_ORDER');
    expect(update?.type).toBe('UPDATE_ORDER');
    if (update?.type === 'UPDATE_ORDER') {
      expect(update.items.at(-1)).toMatchObject({ menu_item_id: 3, quantity: 1 });
    }
  });

  it('combina un producto nuevo con una indicacion especial', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'agrega una horchata de morro',
      contextWith(pendingOrder()),
    );

    const update = result.sideEffects.find((effect) => effect.type === 'UPDATE_ORDER');
    expect(update?.type).toBe('UPDATE_ORDER');
    if (update?.type === 'UPDATE_ORDER') {
      expect(update.items).toHaveLength(2);
      expect(update.notes).toContain('horchata de morro');
    }
  });

  it('rechaza cualquier cambio cuando el pedido ya esta en preparacion', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'agrega una coca cola y deja una nota',
      contextWith(pendingOrder('processing')),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.sideEffects.some((effect) => effect.type === 'UPDATE_ORDER')).toBe(false);
    expect(result.responseMessage).toMatch(/preparaci[oó]n|preparacion/i);
  });

  it.each(['processing', 'completed', 'cancelled'] as const)('bloquea un cambio generico en estado %s', async (status) => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'quiero hacer un cambio a mi pedido',
      contextWith(pendingOrder(status)),
    );

    expect(result.sideEffects.some((effect) => effect.type === 'UPDATE_ORDER')).toBe(false);
    expect(result.responseMessage).toMatch(/no puedo (cambiar|modificar)/i);
  });

  it('responde el estado del pedido pendiente', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'como va mi pedido',
      contextWith(pendingOrder()),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.responseMessage).toMatch(/pendiente/i);
    expect(result.sideEffects).toHaveLength(0);
  });

  it('responde el estado en preparacion y no intenta editar', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'como va mi pedido',
      contextWith(pendingOrder('processing')),
    );

    expect(result.responseMessage).toMatch(/preparaci[oó]n|preparacion/i);
    expect(result.responseMessage).toMatch(/no puedo cambiar|no puedo modificar/i);
  });

  it('termina el seguimiento conversacional cuando el pedido ya fue completado', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'como va mi pedido',
      contextWith(pendingOrder('completed')),
    );

    expect(result.newState).toBe(ConversationState.INITIAL);
    expect(result.responseMessage).toMatch(/completado|listo/i);
  });

  it('mantiene ORDER_PLACED despues de un agradecimiento mientras el pedido sigue abierto', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'gracias',
      contextWith(pendingOrder()),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
  });
});
