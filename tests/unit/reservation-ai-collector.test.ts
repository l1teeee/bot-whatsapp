import './test-env-setup';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processMessage } from '../../src/modules/conversations/state-machine';
import { ConversationState, type ConversationContext, type Conversation } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';
import { extractReservationInfo } from '../../src/modules/integrations/openai/reservation-extractor';

vi.mock('../../src/modules/integrations/openai/reservation-extractor', () => ({
  extractReservationInfo: vi.fn(),
}));

const mockedExtract = vi.mocked(extractReservationInfo);

const now = new Date('2025-08-15T14:30:00Z');
const timeZone = 'America/Mexico_City';
const menuItems: MenuItem[] = [];

const baseConversation: Conversation = {
  id: 1,
  tenant_id: 1,
  phone_number: '+5215555555555',
  state: ConversationState.INITIAL,
  last_message: null,
  reservation_draft: null,
  created_at: now,
  updated_at: now,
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

beforeEach(() => {
  mockedExtract.mockReset();
});

describe('Reservation collector con IA disponible', () => {
  it('extrae fecha, personas, nombre y nota de un solo mensaje y salta directo a confirmar', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 4,
      customer_name: 'Juan',
      special_requests: 'mesa en terraza',
    });

    const result = await processMessage(
      ConversationState.INITIAL,
      'quiero reservar manana 8pm para 4 a nombre de Juan, mesa en terraza porfa',
      contextWith(),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
    expect(result.responseMessage).toContain('Resumen');
    expect(result.responseMessage).toContain('Nota: mesa en terraza');
    expect(result.reservationDraft).toEqual({
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 4,
      customer_name: 'Juan',
      special_requests: 'mesa en terraza',
    });
  });

  it('conserva los campos ya conocidos si el mensaje nuevo no los menciona', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: null,
      party_size: null,
      customer_name: 'Ana',
      special_requests: null,
    });

    const draft = { reserved_at: '2025-08-16T20:00:00.000Z', party_size: 2 };

    const result = await processMessage(
      ConversationState.RESERVATION_NAME,
      'Ana',
      contextWith({ reservationDraft: draft }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
    expect(result.reservationDraft?.reserved_at).toBe(draft.reserved_at);
    expect(result.reservationDraft?.party_size).toBe(2);
    expect(result.reservationDraft?.customer_name).toBe('Ana');
  });

  it('acumula special_requests de turnos distintos en vez de pisar el anterior', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: null,
      party_size: null,
      customer_name: null,
      special_requests: 'cerca de la ventana',
    });

    const draft = {
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 2,
      customer_name: 'Ana',
      special_requests: 'sin gluten',
    };

    const result = await processMessage(
      ConversationState.RESERVATION_CONFIRM,
      'y si puede ser cerca de la ventana mejor',
      contextWith({ reservationDraft: draft }),
    );

    expect(result.reservationDraft?.special_requests).toBe('sin gluten; cerca de la ventana');
  });

  it('ignora una fecha extraida que ya paso y la sigue pidiendo', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: '2025-08-01T20:00:00.000Z', // anterior a `now`
      party_size: 4,
      customer_name: 'Juan',
      special_requests: null,
    });

    const result = await processMessage(
      ConversationState.RESERVATION_DATE,
      'el primero de agosto a las 8',
      contextWith({ reservationDraft: {} }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.reservationDraft?.reserved_at).toBeUndefined();
  });

  it('permite corregir un dato durante la confirmacion sin repetir todo el flujo', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: null,
      party_size: 6,
      customer_name: null,
      special_requests: null,
    });

    const draft = {
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 4,
      customer_name: 'Juan',
    };

    const result = await processMessage(
      ConversationState.RESERVATION_CONFIRM,
      'mejor que seamos 6',
      contextWith({ reservationDraft: draft }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_CONFIRM);
    expect(result.reservationDraft?.party_size).toBe(6);
    expect(result.responseMessage).toContain('Resumen');
  });

  it('arma el side effect CREATE_RESERVATION con special_requests listo para guardarse como notas', async () => {
    // "si" con borrador completo confirma directo sin pasar por el extractor.
    const draft = {
      reserved_at: '2025-08-16T20:00:00.000Z',
      party_size: 4,
      customer_name: 'Juan',
      special_requests: 'alergia a los mariscos',
    };

    const result = await processMessage(ConversationState.RESERVATION_CONFIRM, 'si', contextWith({ reservationDraft: draft }));

    expect(result.newState).toBe(ConversationState.RESERVATION_PLACED);
    const sideEffect = result.sideEffects[0]!;
    expect(sideEffect.type).toBe('CREATE_RESERVATION');
    if (sideEffect.type === 'CREATE_RESERVATION') {
      expect(sideEffect.draft.special_requests).toBe('alergia a los mariscos');
    }
  });
});

describe('Reservation collector cuando la IA no responde (extractReservationInfo devuelve null)', () => {
  it('cae al parser por regex de un solo campo', async () => {
    mockedExtract.mockResolvedValueOnce(null);

    const result = await processMessage(
      ConversationState.RESERVATION_DATE,
      'manana a las 20:00',
      contextWith({ reservationDraft: {} }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_PARTY);
    expect(result.reservationDraft?.reserved_at).toBeDefined();
  });
});

describe('Cambio de tema a mitad de reserva, con IA configurada y funcionando', () => {
  const menuItemsWithLink: MenuItem[] = [
    { id: 1, tenant_id: 1, name: 'Hamburguesa', description: null, price: 8, category: 'comida', available: true, created_at: now },
  ];

  // Reproduce el bug reportado: con OPENAI_API_KEY configurada,
  // extractReservationInfo NUNCA devuelve null para un mensaje real -- si no
  // aporta fecha/personas/nombre, igual responde un objeto con esos campos
  // en null. El chequeo de "otra intencion" (detectOtherIntent) viejo vivia
  // dentro de "if (extraction === null)", asi que jamas se alcanzaba y el
  // bot repetia la pregunta de fecha sin parar.
  it('"quiero ver el menu" a mitad de RESERVATION_DATE muestra el menu y conserva la reserva, sin usar la extraccion de la IA', async () => {
    mockedExtract.mockResolvedValueOnce({
      reserved_at: null,
      party_size: null,
      customer_name: null,
      special_requests: null,
    });

    const result = await processMessage(
      ConversationState.RESERVATION_DATE,
      'quiero ver el menu',
      contextWith({ reservationDraft: {}, menuItems: menuItemsWithLink, menuLink: 'https://menu.example.com' }),
    );

    expect(result.newState).toBe(ConversationState.RESERVATION_DATE);
    expect(result.pendingSwitch).toBeNull();
    expect(result.reservationDraft).toEqual({});
    expect(result.sideEffects.some((effect) => effect.type === 'SEND_MENU')).toBe(true);
    // No deberia haber llegado a llamar la IA: se detecta antes.
    expect(mockedExtract).not.toHaveBeenCalled();
  });

  it('"quiero salir de este flujo" sale directo a INITIAL sin llamar a la IA', async () => {
    const result = await processMessage(
      ConversationState.RESERVATION_PARTY,
      'quiero salir de este flujo',
      contextWith({ reservationDraft: { reserved_at: '2025-08-16T20:00:00.000Z' } }),
    );

    expect(result.newState).toBe(ConversationState.INITIAL);
    expect(result.reservationDraft).toBeNull();
    expect(mockedExtract).not.toHaveBeenCalled();
  });

  it('"ya no quiero reservar" tambien sale a INITIAL', async () => {
    const result = await processMessage(
      ConversationState.RESERVATION_NAME,
      'ya no quiero reservar',
      contextWith({ reservationDraft: { reserved_at: '2025-08-16T20:00:00.000Z', party_size: 4 } }),
    );

    expect(result.newState).toBe(ConversationState.INITIAL);
    expect(mockedExtract).not.toHaveBeenCalled();
  });
});
