import './test-env-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractOrderInfo } from '../../src/modules/integrations/openai/order-extractor';
import { extractReservationInfo } from '../../src/modules/integrations/openai/reservation-extractor';
import { ConversationState, type Conversation, type ConversationContext } from '../../src/modules/conversations/conversations.types';
import { processMessage } from '../../src/modules/conversations/state-machine';
import type { MenuItem } from '../../src/modules/menu/menu.types';

vi.mock('../../src/modules/integrations/openai/order-extractor', () => ({
  extractOrderInfo: vi.fn(),
}));

vi.mock('../../src/modules/integrations/openai/reservation-extractor', () => ({
  extractReservationInfo: vi.fn(),
}));

const mockedOrderExtraction = vi.mocked(extractOrderInfo);
const mockedReservationExtraction = vi.mocked(extractReservationInfo);

const now = new Date('2025-08-15T14:30:00Z');
const timeZone = 'UTC';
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
    restaurantName: 'Restaurante Prueba',
    menuLink: 'https://menu.example.com',
    tenantTimeZone: timeZone,
    now,
    ...overrides,
  };
}

beforeEach(() => {
  mockedOrderExtraction.mockReset();
  mockedReservationExtraction.mockReset();
  mockedOrderExtraction.mockResolvedValue(null);
  mockedReservationExtraction.mockResolvedValue(null);
});

describe('Escenarios conversacionales cruzados', () => {
  it('muestra el menu dentro de una reserva sin borrar el borrador ni cambiar de flujo', async () => {
    const reservationDraft = { reserved_at: '2025-08-20T20:00:00.000Z', party_size: 4 };

    const result = await processMessage(
      ConversationState.RESERVATION_PARTY,
      'quiero ver el menu',
      contextWith({ reservationDraft }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
    expect(result.reservationDraft).toEqual(reservationDraft);
    expect(result.pendingSwitch).toBeNull();
    expect(result.sideEffects.some((effect) => effect.type === 'SEND_MENU')).toBe(true);
    expect(mockedReservationExtraction).not.toHaveBeenCalled();
  });

  it('aprovecha fecha, personas y nombre en una sola solicitud de reserva', async () => {
    const result = await processMessage(
      ConversationState.INITIAL,
      'quiero reservar manana a las 8 para 4 a nombre de Ana',
      contextWith(),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
    expect(result.reservationDraft).toMatchObject({
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 4,
      customer_name: 'Ana',
    });
    expect(mockedReservationExtraction).toHaveBeenCalledTimes(1);
  });

  it('prioriza una reserva explicita aunque el mensaje tambien pregunte por la hora', async () => {
    const result = await processMessage(
      ConversationState.INITIAL,
      'quiero reservar una mesa, a que hora?',
      contextWith(),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.responseMessage).toMatch(/d[ií]a.*hora/i);
  });

  it('acepta cantidades expresadas como frase natural en el paso de personas', async () => {
    const result = await processMessage(
      ConversationState.RESERVATION_PARTY,
      'somos cuatro',
      contextWith({ reservationDraft: { reserved_at: '2025-08-20T20:00:00.000Z' } }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_NAME);
    expect(result.reservationDraft?.party_size).toBe(4);
  });

  it('rechaza una reserva fuera de los 90 dias sin perder los otros datos', async () => {
    const tooFar = new Date(now.getTime() + 91 * 24 * 60 * 60 * 1000).toISOString();
    const result = await processMessage(
      ConversationState.RESERVATION_CONFIRM,
      'si',
      contextWith({
        reservationDraft: { reserved_at: tooFar, party_size: 4, customer_name: 'Ana' },
      }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.reservationDraft).toEqual({ party_size: 4, customer_name: 'Ana' });
    expect(result.responseMessage).toContain('90');
    expect(result.sideEffects).toHaveLength(0);
  });

  it('permite consultar el menu mientras se edita un pedido', async () => {
    const orderDraft = { items: [{ menu_item_id: 1, quantity: 2 }], notes: 'sin cebolla' };
    const pendingOrder = [{ menuItem: menuItems[0]!, quantity: 2 }];

    const result = await processMessage(
      ConversationState.TAKING_ORDER,
      'me podes mostrar la carta',
      contextWith({ orderDraft, pendingOrder }),
    );

    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    expect(result.orderDraft).toEqual(orderDraft);
    expect(result.pendingOrder).toEqual(pendingOrder);
    expect(result.sideEffects.some((effect) => effect.type === 'SEND_MENU')).toBe(true);
    expect(mockedOrderExtraction).not.toHaveBeenCalled();
  });

  it('acepta confirmaciones humanas con cortesia y crea el pedido una sola vez', async () => {
    const result = await processMessage(
      ConversationState.CONFIRMING,
      'si, por favor',
      contextWith({
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
        orderDraft: { items: [{ menu_item_id: 1, quantity: 2 }] },
      }),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.sideEffects.filter((effect) => effect.type === 'CREATE_ORDER')).toHaveLength(1);
  });

  it('interpreta "perfecto" como confirmacion cuando ya mostro el resumen', async () => {
    const result = await processMessage(
      ConversationState.CONFIRMING,
      'perfecto',
      contextWith({
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 1 }],
        orderDraft: { items: [{ menu_item_id: 1, quantity: 1 }] },
      }),
    );

    expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    expect(result.sideEffects.some((effect) => effect.type === 'CREATE_ORDER')).toBe(true);
  });

  it('permite iniciar una reserva nueva despues de haber colocado un pedido', async () => {
    const result = await processMessage(
      ConversationState.ORDER_PLACED,
      'quiero reservar',
      contextWith(),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.reservationDraft).toEqual({});
  });

  it('permite iniciar un pedido nuevo despues de haber confirmado una reserva', async () => {
    const result = await processMessage(
      ConversationState.RESERVATION_PLACED,
      '2 hamburguesas',
      contextWith(),
    );

    expect(result.newState).toBe(ConversationState.CONFIRMING);
    expect(result.orderDraft?.items).toEqual([{ menu_item_id: 1, quantity: 2 }]);
  });
});
