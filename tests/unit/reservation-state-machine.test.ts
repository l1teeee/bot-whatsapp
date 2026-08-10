import './test-env-setup';

import { describe, it, expect, beforeEach } from 'vitest';
import { processMessage, RESERVATION_ID_PLACEHOLDER } from '../../src/modules/conversations/state-machine';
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
  created_at: testDate,
  updated_at: testDate,
};

function contextWith(overrides: Partial<ConversationContext> = {}): ConversationContext {
  return {
    conversation: baseConversation,
    menuItems,
    pendingOrder: null,
    reservationDraft: null,
    restaurantName: 'Test Restaurant',
    menuLink: null,
    tenantTimeZone: timeZone,
    now,
    ...overrides,
  };
}

describe('Reservation State Machine: casos que no cubrian los tests originales', () => {
  // Los tests de intencion de abajo usan todos la palabra "mesa", asi que pasaban
  // aunque la raiz "reserv" no cazara nada.
  it.each([
    'quiero reservar',
    'hacer una reservacion',
    'reserva para 4',
    'quisiera reservar para el viernes',
  ])('detecta intencion de reserva sin la palabra mesa: %s', async (message) => {
    const result = await processMessage(ConversationState.INITIAL, message, contextWith());
    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
  });

  it('sigue mandando al flujo de pedido un mensaje normal', async () => {
    const result = await processMessage(ConversationState.INITIAL, 'Hola buenas', contextWith());
    expect(result.newState).toBe(ConversationState.TAKING_ORDER);
  });

  it('no crea la reserva si el borrador quedo con una fecha ya pasada', async () => {
    const draft = {
      reserved_at: '2025-08-15T02:00:00.000Z', // anterior a `now`
      party_size: 4,
      customer_name: 'Ana',
    };

    const result = await processMessage(
      ConversationState.RESERVATION_CONFIRM,
      'si',
      contextWith({ reservationDraft: draft }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.sideEffects).toHaveLength(0);
    expect(result.reservationDraft).toEqual({ party_size: 4, customer_name: 'Ana' });
  });

  it('crea la reserva cuando el borrador sigue siendo futuro', async () => {
    const draft = {
      reserved_at: '2025-08-16T02:00:00.000Z',
      party_size: 4,
      customer_name: 'Ana',
    };

    const result = await processMessage(
      ConversationState.RESERVATION_CONFIRM,
      'si',
      contextWith({ reservationDraft: draft }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_PLACED);
    expect(result.sideEffects).toHaveLength(1);
    expect(result.sideEffects[0]!.type).toBe('CREATE_RESERVATION');
  });
});

describe('Reservation State Machine', () => {
  describe('INITIAL state', () => {
    it('transitions to RESERVATION_DATE on reservation keyword', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        reservationDraft: null,
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };

      const result = await processMessage(ConversationState.INITIAL, 'quiero reservar una mesa', context);

      expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
      expect(result.responseMessage).toMatch(/d[ií]a/i);
      expect(result.responseMessage).toContain('hora');
      expect(result.reservationDraft).toEqual({});
    });

    it('detects "apartar" keyword', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        reservationDraft: null,
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };

      const result = await processMessage(ConversationState.INITIAL, 'quiero apartar una mesa', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    });

    it('detects "mesa" keyword', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        reservationDraft: null,
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };

      const result = await processMessage(ConversationState.INITIAL, 'necesito una mesa', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    });

    it('transitions to TAKING_ORDER for non-reservation messages', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        reservationDraft: null,
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };

      // "Quiero pedir algo" no es saludo puro (GREETING_REGEX) ni trae
      // productos identificables, cae al comportamiento por defecto.
      const result = await processMessage(ConversationState.INITIAL, 'Quiero pedir algo', context);
      expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    });
  });

  describe('RESERVATION_DATE state', () => {
    let context: ConversationContext;

    beforeEach(() => {
      context = {
        conversation: { ...baseConversation, state: ConversationState.RESERVATION_DATE },
        menuItems,
        pendingOrder: null,
        reservationDraft: {},
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };
    });

    it('transitions to RESERVATION_PARTY on valid date', async () => {
      const result = await processMessage(ConversationState.RESERVATION_DATE, 'manana a las 20:00', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
      expect(result.reservationDraft?.reserved_at).toBeDefined();
    });

    it('stays in RESERVATION_DATE on invalid date', async () => {
      const result = await processMessage(ConversationState.RESERVATION_DATE, 'foo bar', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
      expect(result.responseMessage).toContain('No pude entender');
    });

    it('exits to INITIAL on cancel', async () => {
      const result = await processMessage(ConversationState.RESERVATION_DATE, 'cancelar', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
      expect(result.reservationDraft).toBeNull();
    });

    it('exits to INITIAL on salir', async () => {
      const result = await processMessage(ConversationState.RESERVATION_DATE, 'salir', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
    });
  });

  describe('RESERVATION_PARTY state', () => {
    let context: ConversationContext;

    beforeEach(() => {
      context = {
        conversation: { ...baseConversation, state: ConversationState.RESERVATION_PARTY },
        menuItems,
        pendingOrder: null,
        reservationDraft: { reserved_at: new Date('2025-08-16T20:00:00Z').toISOString() },
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };
    });

    it('transitions to RESERVATION_NAME on valid number', async () => {
      const result = await processMessage(ConversationState.RESERVATION_PARTY, '4', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_NAME);
      expect(result.reservationDraft?.party_size).toBe(4);
    });

    it('accepts word numbers', async () => {
      const result = await processMessage(ConversationState.RESERVATION_PARTY, 'cuatro', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_NAME);
      expect(result.reservationDraft?.party_size).toBe(4);
    });

    it('stays on invalid number', async () => {
      const result = await processMessage(ConversationState.RESERVATION_PARTY, 'invalid', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
    });

    it('rejects out-of-range numbers', async () => {
      const result = await processMessage(ConversationState.RESERVATION_PARTY, '25', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
    });

    it('exits to INITIAL on cancel', async () => {
      const result = await processMessage(ConversationState.RESERVATION_PARTY, 'cancelar', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
    });
  });

  describe('RESERVATION_NAME state', () => {
    let context: ConversationContext;

    beforeEach(() => {
      context = {
        conversation: { ...baseConversation, state: ConversationState.RESERVATION_NAME },
        menuItems,
        pendingOrder: null,
        reservationDraft: {
          reserved_at: new Date('2025-08-16T20:00:00Z').toISOString(),
          party_size: 4,
        },
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };
    });

    it('transitions to RESERVATION_CONFIRM on valid name', async () => {
      const result = await processMessage(ConversationState.RESERVATION_NAME, 'Juan Perez', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
      expect(result.reservationDraft?.customer_name).toBe('Juan Perez');
      expect(result.responseMessage).toContain('Resumen');
    });

    it('rejects too short name', async () => {
      const result = await processMessage(ConversationState.RESERVATION_NAME, 'J', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_NAME);
    });

    it('rejects too long name', async () => {
      const longName = 'a'.repeat(81);
      const result = await processMessage(ConversationState.RESERVATION_NAME, longName, context);
      expect(result.newState).toBe(ConversationState.RESERVATION_NAME);
    });

    it('exits to INITIAL on cancel', async () => {
      const result = await processMessage(ConversationState.RESERVATION_NAME, 'cancelar', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
    });
  });

  describe('RESERVATION_CONFIRM state', () => {
    let context: ConversationContext;

    beforeEach(() => {
      context = {
        conversation: { ...baseConversation, state: ConversationState.RESERVATION_CONFIRM },
        menuItems,
        pendingOrder: null,
        reservationDraft: {
          reserved_at: new Date('2025-08-16T20:00:00Z').toISOString(),
          party_size: 4,
          customer_name: 'Juan Perez',
        },
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };
    });

    it('creates reservation on confirmation', async () => {
      const result = await processMessage(ConversationState.RESERVATION_CONFIRM, 'si', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_PLACED);
      expect(result.sideEffects).toHaveLength(1);
      expect(result.sideEffects[0]!.type).toBe('CREATE_RESERVATION');
      expect(result.responseMessage).toContain(RESERVATION_ID_PLACEHOLDER);
      expect(result.reservationDraft).toBeNull();
    });

    it('returns to RESERVATION_DATE on rejection', async () => {
      const result = await processMessage(ConversationState.RESERVATION_CONFIRM, 'no', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
      expect(result.reservationDraft).toBeNull();
    });

    it('stays on invalid response', async () => {
      const result = await processMessage(ConversationState.RESERVATION_CONFIRM, 'maybe', context);
      expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
      expect(result.responseMessage).toContain('si');
    });

    it('exits to INITIAL on cancel', async () => {
      const result = await processMessage(ConversationState.RESERVATION_CONFIRM, 'cancelar', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
    });
  });

  describe('RESERVATION_PLACED state', () => {
    it('transitions to INITIAL on any message', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.RESERVATION_PLACED },
        menuItems,
        pendingOrder: null,
        reservationDraft: null,
        restaurantName: 'Test Restaurant',
        menuLink: null,
        tenantTimeZone: timeZone,
        now,
      };

      const result = await processMessage(ConversationState.RESERVATION_PLACED, 'Gracias', context);
      expect(result.newState).toBe(ConversationState.INITIAL);
    });
  });
});
