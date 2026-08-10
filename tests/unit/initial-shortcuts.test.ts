import './test-env-setup';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processMessage } from '../../src/modules/conversations/state-machine';
import { ConversationState, type ConversationContext, type Conversation } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';
import { routeConversationIntent } from '../../src/modules/integrations/openai/intent-router';
import { extractOrderInfo } from '../../src/modules/integrations/openai/order-extractor';

vi.mock('../../src/modules/integrations/openai/intent-router', () => ({
  routeConversationIntent: vi.fn(),
}));
vi.mock('../../src/modules/integrations/openai/order-extractor', () => ({
  extractOrderInfo: vi.fn(),
}));

const mockedRoute = vi.mocked(routeConversationIntent);
const mockedExtract = vi.mocked(extractOrderInfo);

const now = new Date('2025-08-15T14:30:00Z');
const timeZone = 'America/Mexico_City';

const menuItems: MenuItem[] = [
  { id: 1, tenant_id: 1, name: 'Horchata', description: null, price: 1.5, category: 'bebida', available: true, created_at: now },
  { id: 2, tenant_id: 1, name: 'Pupusa', description: null, price: 1, category: 'comida', available: true, created_at: now },
  { id: 3, tenant_id: 1, name: 'Pupusa de Queso', description: null, price: 1.25, category: 'comida', available: true, created_at: now },
  { id: 4, tenant_id: 1, name: 'Pupusa de Frijol', description: null, price: 1.25, category: 'comida', available: true, created_at: now },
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
    restaurantName: 'Test Restaurant',
    menuLink: 'https://menu.example.com',
    tenantTimeZone: timeZone,
    now,
    ...overrides,
  };
}

beforeEach(() => {
  mockedRoute.mockReset();
  mockedExtract.mockReset();
});

describe('Atajos numericos de la lista de opciones (INITIAL)', () => {
  it('"1" arranca el flujo de pedido mandando el menu', async () => {
    const result = await processMessage(ConversationState.INITIAL, '1', contextWith());
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.sideEffects.some((s) => s.type === 'SEND_MENU')).toBe(true);
    expect(mockedRoute).not.toHaveBeenCalled();
  });

  it('"2" arranca el flujo de reserva', async () => {
    const result = await processMessage(ConversationState.INITIAL, '2', contextWith());
    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(mockedRoute).not.toHaveBeenCalled();
  });

  it('"3" responde pidiendo la pregunta, sin repetir el saludo', async () => {
    const result = await processMessage(ConversationState.INITIAL, '3', contextWith());
    expect(result.newState).toBe(ConversationState.INITIAL);
    expect(result.responseMessage).not.toContain('Bienvenido');
    expect(mockedRoute).not.toHaveBeenCalled();
  });

  it('"4" manda el link del menu directo', async () => {
    const result = await processMessage(ConversationState.INITIAL, '4', contextWith());
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.responseMessage).toContain('https://menu.example.com');
  });

  it('"quiero 3 hamburguesas" NO se trata como atajo (no es solo el numero)', async () => {
    mockedRoute.mockResolvedValueOnce(null);
    const result = await processMessage(ConversationState.INITIAL, 'quiero 3 hamburguesas', contextWith());
    // No matchea productos del menu de este test, cae al mensaje generico de pedido.
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
  });
});

describe('Saludo mezclado con pedido en el primer mensaje (INITIAL)', () => {
  it('"Hola quiero 3 horchatas, 3 pupusas" extrae los items via IA y confirma en el mismo mensaje', async () => {
    mockedRoute.mockResolvedValueOnce({ intent: 'order', reply_text: null });
    mockedExtract.mockResolvedValueOnce({
      add_or_update_items: [
        { menu_item_id: 1, name_hint: 'horchatas', quantity: 3 },
        { menu_item_id: 2, name_hint: 'pupusas', quantity: 3 },
      ],
      remove_items: [],
      notes: null,
      clear_all: false,
      switch_intent: null,
      off_flow_reply: null,
    });

    const result = await processMessage(ConversationState.INITIAL, 'Hola quiero 3 horchatas, 3 pupusas', contextWith());

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.orderDraft?.items).toEqual([
      { menu_item_id: 1, quantity: 3 },
      { menu_item_id: 2, quantity: 3 },
    ]);
    expect(result.responseMessage).toContain('3x Horchata');
    expect(result.responseMessage).toContain('3x Pupusa');
    expect(result.responseMessage).toMatch(/confirmas que est[aá] todo bien/i);
  });

  it('ofrece pupusas disponibles cuando se solicita una variante que no está en el menú', async () => {
    const result = await processMessage(ConversationState.INITIAL, 'quiero 2 pupusas de ayote', contextWith());

    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.responseMessage).toMatch(/actualmente no contamos con ayote/i);
    expect(result.responseMessage).toMatch(/Pupusa de Queso/);
    expect(result.responseMessage).toMatch(/cambiarla/i);
    expect(mockedRoute).not.toHaveBeenCalled();
    expect(mockedExtract).not.toHaveBeenCalled();
  });

  it('retoma una alternativa pendiente de un pedido nuevo y conserva la cantidad solicitada', async () => {
    const first = await processMessage(ConversationState.INITIAL, 'quiero 2 pupusas de ayote', contextWith());

    const afterYes = await processMessage(
      first.newState,
      'si',
      contextWith({ pendingClarification: first.pendingClarification ?? null }),
    );
    expect(afterYes.responseMessage).toMatch(/cu[aá]l prefer[ií]s/i);

    const chosen = await processMessage(
      afterYes.newState,
      '2',
      contextWith({ pendingClarification: afterYes.pendingClarification ?? null }),
    );

    expect(chosen.newState).toBe(ConversationState.CONFIRMING);
    expect(chosen.orderDraft?.items).toEqual([{ menu_item_id: 3, quantity: 2 }]);
    expect(chosen.pendingClarification).toBeNull();
  });

  it('si la IA no extrae nada de un mensaje "order", cae al mensaje generico con el menu', async () => {
    mockedRoute.mockResolvedValueOnce({ intent: 'order', reply_text: null });
    mockedExtract.mockResolvedValueOnce({
      add_or_update_items: [],
      remove_items: [],
      notes: null,
      clear_all: false,
      switch_intent: null,
      off_flow_reply: null,
    });

    const result = await processMessage(ConversationState.INITIAL, 'Hola queria preguntar algo', contextWith());

    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.responseMessage).toContain('Bienvenido');
  });

  it('guarda una aclaración de intención para que un "sí" no reinicie la conversación', async () => {
    mockedRoute.mockResolvedValueOnce({ intent: 'unclear', reply_text: null });

    const first = await processMessage(ConversationState.INITIAL, 'kiero aser algo', contextWith());

    expect(first.newState).toBe(ConversationState.INITIAL);
    expect(first.responseMessage).toMatch(/no quiero adivinar/i);
    expect(first.pendingClarification).toMatchObject({ kind: 'intent' });

    const afterYes = await processMessage(
      first.newState,
      'sí',
      contextWith({ pendingClarification: first.pendingClarification ?? null }),
    );

    expect(afterYes.newState).toBe(ConversationState.INITIAL);
    expect(afterYes.responseMessage).toMatch(/para no asumir/i);
    expect(afterYes.responseMessage).not.toContain('Bienvenido');
    expect(afterYes.pendingClarification).toMatchObject({ kind: 'intent' });

    const chooseOrder = await processMessage(
      afterYes.newState,
      '1',
      contextWith({ pendingClarification: afterYes.pendingClarification ?? null }),
    );

    expect(chooseOrder.newState).toBe(ConversationState.TAKING_ORDER);
    expect(chooseOrder.responseMessage).toMatch(/menú/i);
    expect(chooseOrder.pendingClarification).toBeNull();
  });
});
