import './test-env-setup';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processMessage } from '../../src/modules/conversations/state-machine';
import { ConversationState, type ConversationContext, type Conversation, type OrderDraft } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';
import { extractOrderInfo } from '../../src/modules/integrations/openai/order-extractor';

vi.mock('../../src/modules/integrations/openai/order-extractor', () => ({
  extractOrderInfo: vi.fn(),
}));

const mockedExtract = vi.mocked(extractOrderInfo);

const now = new Date('2025-08-15T14:30:00Z');
const timeZone = 'America/Mexico_City';

const menuItems: MenuItem[] = [
  { id: 1, tenant_id: 1, name: 'Hamburguesa Clasica', description: null, price: 8.5, category: 'comida', available: true, created_at: now },
  { id: 2, tenant_id: 1, name: 'Coca Cola', description: null, price: 2, category: 'bebida', available: true, created_at: now },
  { id: 3, tenant_id: 1, name: 'Papas Fritas', description: null, price: 3.5, category: 'comida', available: true, created_at: now },
];

const baseConversation: Conversation = {
  id: 1,
  tenant_id: 1,
  phone_number: '+5215555555555',
  state: ConversationState.TAKING_ORDER,
  last_message: null,
  reservation_draft: null,
  order_draft: null,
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
    restaurantName: 'Test Restaurant',
    menuLink: null,
    tenantTimeZone: timeZone,
    now,
    ...overrides,
  };
}

function noopExtraction(overrides: Partial<Awaited<ReturnType<typeof extractOrderInfo>>> = {}) {
  return {
    add_or_update_items: [],
    remove_items: [],
    notes: null,
    clear_all: false,
    switch_intent: null,
    off_flow_reply: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockedExtract.mockReset();
});

describe('Order collector con IA disponible', () => {
  it('extrae varios items de un solo mensaje y arma el resumen', async () => {
    mockedExtract.mockResolvedValueOnce(
      noopExtraction({
        add_or_update_items: [
          { menu_item_id: 1, name_hint: 'hamburguesas', quantity: 2 },
          { menu_item_id: 2, name_hint: 'coca', quantity: 1 },
        ],
      }),
    );

    const result = await processMessage(
      ConversationState.TAKING_ORDER,
      '2 hamburguesas y una coca',
      contextWith({ orderDraft: { items: [] } }),
    );

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.orderDraft?.items).toEqual([
      { menu_item_id: 1, quantity: 2 },
      { menu_item_id: 2, quantity: 1 },
    ]);
    expect(result.responseMessage).toContain('2x Hamburguesa Clasica');
    expect(result.responseMessage).toContain('1x Coca Cola');
  });

  it('conserva items ya agregados si el mensaje nuevo solo suma otro', async () => {
    mockedExtract.mockResolvedValueOnce(
      noopExtraction({ add_or_update_items: [{ menu_item_id: 3, name_hint: 'papas', quantity: 1 }] }),
    );

    const draft: OrderDraft = { items: [{ menu_item_id: 1, quantity: 2 }] };

    const result = await processMessage(ConversationState.TAKING_ORDER, 'y agregale unas papas', contextWith({ orderDraft: draft }));

    expect(result.orderDraft?.items).toEqual([
      { menu_item_id: 1, quantity: 2 },
      { menu_item_id: 3, quantity: 1 },
    ]);
  });

  it('acumula notas de turnos distintos en vez de pisar la anterior', async () => {
    mockedExtract.mockResolvedValueOnce(noopExtraction({ notes: 'para llevar' }));

    const draft: OrderDraft = { items: [{ menu_item_id: 1, quantity: 1 }], notes: 'sin cebolla' };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'ah, y que sea para llevar',
      contextWith({ orderDraft: draft, pendingOrder: [{ menuItem: menuItems[0]!, quantity: 1 }] }),
    );

    expect(result.orderDraft?.notes).toBe('sin cebolla; para llevar');
  });

  it('quita un item con remove_items', async () => {
    mockedExtract.mockResolvedValueOnce(noopExtraction({ remove_items: [{ menu_item_id: 2, name_hint: 'coca' }] }));

    const draft: OrderDraft = {
      items: [
        { menu_item_id: 1, quantity: 2 },
        { menu_item_id: 2, quantity: 1 },
      ],
    };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'mejor sin la coca',
      contextWith({
        orderDraft: draft,
        pendingOrder: [
          { menuItem: menuItems[0]!, quantity: 2 },
          { menuItem: menuItems[1]!, quantity: 1 },
        ],
      }),
    );

    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 1, quantity: 2 }]);
  });

  it('clear_all reinicia el pedido completo', async () => {
    mockedExtract.mockResolvedValueOnce(
      noopExtraction({ add_or_update_items: [{ menu_item_id: 3, name_hint: 'papas', quantity: 1 }], clear_all: true }),
    );

    const draft: OrderDraft = {
      items: [
        { menu_item_id: 1, quantity: 2 },
        { menu_item_id: 2, quantity: 1 },
      ],
    };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'mejor cancela todo, solo quiero papas',
      contextWith({
        orderDraft: draft,
        pendingOrder: [
          { menuItem: menuItems[0]!, quantity: 2 },
          { menuItem: menuItems[1]!, quantity: 1 },
        ],
      }),
    );

    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 3, quantity: 1 }]);
    expect(result.orderDraft?.notes).toBeUndefined();
  });

  it('permite editar en la confirmacion sin repetir el flujo completo', async () => {
    mockedExtract.mockResolvedValueOnce(
      noopExtraction({ add_or_update_items: [{ menu_item_id: 1, name_hint: 'hamburguesas', quantity: 3 }] }),
    );

    const draft: OrderDraft = { items: [{ menu_item_id: 1, quantity: 2 }] };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'mejor que sean 3',
      contextWith({ orderDraft: draft, pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }] }),
    );

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 1, quantity: 3 }]);
  });

  it('un menu_item_id inventado por la IA se ignora -- nunca crea un item fantasma', async () => {
    mockedExtract.mockResolvedValueOnce(
      noopExtraction({ add_or_update_items: [{ menu_item_id: 999, name_hint: 'xyz cosa rarisima', quantity: 1 }] }),
    );

    const result = await processMessage(
      ConversationState.TAKING_ORDER,
      'quiero una xyz cosa rarisima',
      contextWith({ orderDraft: { items: [] } }),
    );

    expect(result.orderDraft).toBeNull();
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
  });

  it('si un item deja de estar disponible entre el resumen y la confirmacion, no confirma a ciegas', async () => {
    // getAvailableMenuItems ya no la devolveria: simula eso quitandola del
    // array, no marcandola available:false (asi es como llega en produccion).
    const menuWithoutHamburguesa: MenuItem[] = [menuItems[1]!, menuItems[2]!];

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'si',
      contextWith({
        menuItems: menuWithoutHamburguesa,
        orderDraft: { items: [{ menu_item_id: 1, quantity: 2 }] },
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      }),
    );

    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.responseMessage).toContain('disponible');
  });

  it('si solo un item del pedido se cae, re-arma el resumen con los que quedan', async () => {
    const menuWithoutHamburguesa: MenuItem[] = [menuItems[1]!, menuItems[2]!];

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'si',
      contextWith({
        menuItems: menuWithoutHamburguesa,
        orderDraft: {
          items: [
            { menu_item_id: 1, quantity: 2 },
            { menu_item_id: 2, quantity: 1 },
          ],
        },
        pendingOrder: [
          { menuItem: menuItems[0]!, quantity: 2 },
          { menuItem: menuItems[1]!, quantity: 1 },
        ],
      }),
    );

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.responseMessage).toContain('Coca Cola');
    expect(result.responseMessage).not.toContain('Hamburguesa');
    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 2, quantity: 1 }]);
  });

  it('arma el side effect CREATE_ORDER con items y notas listos para orders.service', async () => {
    const draft: OrderDraft = { items: [{ menu_item_id: 1, quantity: 2 }], notes: 'sin cebolla' };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'si',
      contextWith({ orderDraft: draft, pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }] }),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    const sideEffect = result.sideEffects[0]!;
    expect(sideEffect.type).toBe('CREATE_ORDER');
    if (sideEffect.type === 'CREATE_ORDER') {
      expect(sideEffect.items).toEqual([{ menu_item_id: 1, quantity: 2 }]);
      expect(sideEffect.notes).toBe('sin cebolla');
    }
  });
});

describe('Order collector cuando la IA no responde (extractOrderInfo devuelve null)', () => {
  it('en TAKING_ORDER cae al parser por regex de siempre', async () => {
    mockedExtract.mockResolvedValueOnce(null);

    const result = await processMessage(ConversationState.TAKING_ORDER, '2 hamburguesas', contextWith({ orderDraft: null }));

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 1, quantity: 2 }]);
  });

  it('en CONFIRMING no interpreta ediciones, solo repite la pregunta', async () => {
    mockedExtract.mockResolvedValueOnce(null);

    const draft: OrderDraft = { items: [{ menu_item_id: 1, quantity: 2 }] };

    const result = await processMessage(
      ConversationState.CONFIRMING,
      'mejor que sean 3',
      contextWith({ orderDraft: draft, pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }] }),
    );

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.responseMessage).toContain('si');
    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 1, quantity: 2 }]);
  });
});
