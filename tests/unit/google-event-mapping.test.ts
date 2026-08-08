import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { buildReservationEvent } from '../../src/modules/integrations/google/google.service';
import type { Reservation } from '../../src/modules/reservations/reservations.types';
import type { Tenant } from '../../src/modules/tenants/tenants.types';

const baseDate = new Date('2025-08-16T20:00:00Z');

const reservation: Reservation = {
  id: 123,
  tenant_id: 42,
  phone_number: '+5215555555555',
  customer_name: 'Juan Perez',
  party_size: 4,
  reserved_at: baseDate,
  status: 'confirmed',
  notes: 'Alergico al mariscos',
  source: 'whatsapp',
  created_at: new Date(),
  updated_at: new Date(),
};

const tenant: Tenant = {
  id: 42,
  name: 'Mi Restaurante',
  slug: 'mi-restaurante',
  menu_link: null,
  whatsapp_phone_number_id: null,
  whatsapp_access_token: null,
  timezone: 'America/Mexico_City',
  google_refresh_token: null,
  google_calendar_id: 'primary',
  google_connected_at: null,
  created_at: new Date(),
  updated_at: new Date(),
};

describe('Google Event Mapping', () => {
  describe('buildReservationEvent', () => {
    it('arma el summary con nombre y cantidad de personas', () => {
      const event = buildReservationEvent(reservation, tenant);

      expect(event.summary).toBe('Reserva: Juan Perez (4p)');
    });

    it('incluye telefono, notas e ID en la descripcion', () => {
      const event = buildReservationEvent(reservation, tenant);

      expect(event.description).toContain('Telefono: +5215555555555');
      expect(event.description).toContain('Notas: Alergico al mariscos');
      expect(event.description).toContain('Reserva #123');
    });

    it('omite el telefono si no existe', () => {
      const withoutPhone = { ...reservation, phone_number: null };
      const event = buildReservationEvent(withoutPhone, tenant);

      expect(event.description).not.toContain('Telefono:');
      expect(event.description).toContain('Reserva #123');
    });

    it('omite las notas si son nulas', () => {
      const withoutNotes = { ...reservation, notes: null };
      const event = buildReservationEvent(withoutNotes, tenant);

      expect(event.description).not.toContain('Notas:');
      expect(event.description).toContain('Telefono:');
      expect(event.description).toContain('Reserva #123');
    });

    it('calcula la hora de fin 90 minutos despues de la hora de inicio', () => {
      const event = buildReservationEvent(reservation, tenant);

      const startTime = new Date(event.start.dateTime).getTime();
      const endTime = new Date(event.end.dateTime).getTime();
      const diffMinutes = (endTime - startTime) / (60 * 1000);

      expect(diffMinutes).toBe(90);
    });

    it('respeta el timeZone del tenant', () => {
      const event = buildReservationEvent(reservation, tenant);

      expect(event.start.timeZone).toBe('America/Mexico_City');
      expect(event.end.timeZone).toBe('America/Mexico_City');
    });

    it('usa otro timezone si el tenant lo especifica', () => {
      const tenantUTC = { ...tenant, timezone: 'Etc/UTC' };
      const event = buildReservationEvent(reservation, tenantUTC);

      expect(event.start.timeZone).toBe('Etc/UTC');
      expect(event.end.timeZone).toBe('Etc/UTC');
    });

    it('preserva los datetimes en ISO cuando se mapean', () => {
      const event = buildReservationEvent(reservation, tenant);

      expect(event.start.dateTime).toBe(baseDate.toISOString());
      const expectedEnd = new Date(baseDate.getTime() + 90 * 60 * 1000).toISOString();
      expect(event.end.dateTime).toBe(expectedEnd);
    });
  });
});
