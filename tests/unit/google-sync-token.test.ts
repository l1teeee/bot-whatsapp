import './test-env-setup';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Reservation } from '../../src/modules/reservations/reservations.types';
import type { Tenant } from '../../src/modules/tenants/tenants.types';

vi.mock('../../src/modules/integrations/google/google.calendar', () => ({
  insertEvent: vi.fn(),
  patchEvent: vi.fn(),
  deleteEvent: vi.fn(),
}));

vi.mock('../../src/modules/tenants/tenants.repository', () => ({
  findTenantById: vi.fn(),
}));

import { insertEvent, deleteEvent } from '../../src/modules/integrations/google/google.calendar';
import { findTenantById } from '../../src/modules/tenants/tenants.repository';
import { syncReservationOnStatusChange } from '../../src/modules/integrations/google/google.service';

// mapRow de tenants.repository ya descifra el refresh token al leerlo de la base,
// igual que hace con el de WhatsApp. Una version anterior lo volvia a descifrar
// aqui: como estas llamadas van fire-and-forget, la excepcion se tragaba y no se
// sincronizaba nada nunca sin que se notase. Este test fija el contrato.
const PLAINTEXT_TOKEN = 'este-token-ya-viene-descifrado';

const tenant = {
  id: 42,
  name: 'Test Restaurant',
  slug: 'test',
  menu_link: null,
  whatsapp_phone_number_id: null,
  whatsapp_access_token: null,
  timezone: 'America/El_Salvador',
  google_refresh_token: PLAINTEXT_TOKEN,
  google_calendar_id: 'primary',
  google_connected_at: new Date('2026-08-08T00:00:00Z'),
  created_at: new Date(),
  updated_at: new Date(),
} as Tenant;

const reservation = {
  id: 7,
  tenant_id: 42,
  phone_number: '+50355555555',
  customer_name: 'Ana',
  party_size: 4,
  reserved_at: new Date('2026-08-16T02:00:00Z'),
  status: 'confirmed',
  notes: null,
  source: 'whatsapp',
  google_event_id: null,
  created_at: new Date(),
  updated_at: new Date(),
} as Reservation;

const mockedFindTenant = vi.mocked(findTenantById);
const mockedInsert = vi.mocked(insertEvent);
const mockedDelete = vi.mocked(deleteEvent);

describe('sincronizacion con Google: uso del refresh token', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedFindTenant.mockResolvedValue(tenant);
    mockedInsert.mockResolvedValue('evt_abc123');
  });

  it('pasa el refresh token tal cual, sin volver a descifrarlo', async () => {
    const eventId = await syncReservationOnStatusChange(reservation, 'pending');

    expect(mockedInsert).toHaveBeenCalledTimes(1);
    expect(mockedInsert.mock.calls[0]![0]).toBe(PLAINTEXT_TOKEN);
    expect(eventId).toBe('evt_abc123');
  });

  it('usa el mismo token al borrar el evento', async () => {
    await syncReservationOnStatusChange(
      { ...reservation, status: 'cancelled', google_event_id: 'evt_abc123' },
      'confirmed',
    );

    expect(mockedDelete).toHaveBeenCalledTimes(1);
    expect(mockedDelete.mock.calls[0]![0]).toBe(PLAINTEXT_TOKEN);
  });

  it('no llama a Google si el restaurante no ha conectado su calendario', async () => {
    mockedFindTenant.mockResolvedValue({ ...tenant, google_refresh_token: null });

    const eventId = await syncReservationOnStatusChange(reservation, 'pending');

    expect(mockedInsert).not.toHaveBeenCalled();
    expect(eventId).toBeNull();
  });

  it('usa la zona horaria del restaurante en el evento', async () => {
    await syncReservationOnStatusChange(reservation, 'pending');

    const event = mockedInsert.mock.calls[0]![2];
    expect(event.start.timeZone).toBe('America/El_Salvador');
    expect(event.end.timeZone).toBe('America/El_Salvador');
  });
});
