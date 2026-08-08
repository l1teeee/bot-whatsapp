import { findTenantById } from '../../tenants/tenants.repository';
import { isGoogleConfigured } from '../../../config/env';
import { insertEvent, patchEvent, deleteEvent } from './google.calendar';
import type { GoogleEvent } from './google.types';
import type { Reservation, ReservationStatus } from '../../reservations/reservations.types';
import type { Tenant } from '../../tenants/tenants.types';

const RESERVATION_DURATION_MINUTES = 90;

export async function getGoogleStatus(tenantId: number): Promise<{
  configured: boolean;
  connected: boolean;
  calendar_id: string;
  connected_at: Date | null;
}> {
  // `configured` habla del servidor, no del restaurante: son las credenciales de
  // la app de Google que viven en env. Sin esto el panel ofreceria el boton de
  // conectar y el backend respondera 409 al pulsarlo.
  const configured = isGoogleConfigured();
  const tenant = await findTenantById(tenantId);

  if (!tenant) {
    return { configured, connected: false, calendar_id: 'primary', connected_at: null };
  }

  return {
    configured,
    connected: !!tenant.google_refresh_token,
    calendar_id: tenant.google_calendar_id || 'primary',
    connected_at: tenant.google_connected_at || null,
  };
}

export function buildReservationEvent(reservation: Reservation, tenant: Tenant): GoogleEvent {
  const startDate = new Date(reservation.reserved_at);
  const endDate = new Date(startDate.getTime() + RESERVATION_DURATION_MINUTES * 60 * 1000);

  return {
    summary: `Reserva: ${reservation.customer_name} (${reservation.party_size}p)`,
    description: [
      reservation.phone_number ? `Telefono: ${reservation.phone_number}` : null,
      reservation.notes ? `Notas: ${reservation.notes}` : null,
      `Reserva #${reservation.id}`,
    ]
      .filter(Boolean)
      .join('\n'),
    start: {
      dateTime: startDate.toISOString(),
      timeZone: tenant.timezone,
    },
    end: {
      dateTime: endDate.toISOString(),
      timeZone: tenant.timezone,
    },
  };
}

export function shouldCreateEvent(oldStatus: ReservationStatus | null, newStatus: ReservationStatus): boolean {
  return oldStatus !== 'confirmed' && newStatus === 'confirmed';
}

export function shouldUpdateEvent(
  oldStatus: ReservationStatus | null,
  newStatus: ReservationStatus,
  fieldsChanged: boolean
): boolean {
  if (oldStatus !== 'confirmed' || newStatus !== 'confirmed') {
    return false;
  }
  return fieldsChanged;
}

export function shouldDeleteEvent(
  oldStatus: ReservationStatus | null,
  newStatus: ReservationStatus
): boolean {
  if (oldStatus !== 'confirmed') {
    return false;
  }
  return newStatus === 'cancelled' || newStatus === 'no_show';
}

export async function syncReservationOnStatusChange(
  reservation: Reservation,
  oldStatus: ReservationStatus
): Promise<string | null> {
  const tenant = await findTenantById(reservation.tenant_id);
  if (!tenant?.google_refresh_token) {
    return null;
  }

  // Ya viene descifrado: mapRow de tenants.repository lo hace al leer, igual que
  // con el access token de WhatsApp. Descifrarlo otra vez aqui lanzaba, y como
  // estas llamadas van fire-and-forget el error se tragaba y no se sincronizaba
  // nunca nada sin que se notase.
  const refreshToken = tenant.google_refresh_token;
  const calendarId = tenant.google_calendar_id || 'primary';

  if (shouldCreateEvent(oldStatus, reservation.status)) {
    const event = buildReservationEvent(reservation, tenant);
    const eventId = await insertEvent(refreshToken, calendarId, event, tenant.id);
    return eventId;
  }

  if (shouldDeleteEvent(oldStatus, reservation.status)) {
    if (reservation.google_event_id) {
      await deleteEvent(refreshToken, calendarId, reservation.google_event_id, tenant.id);
    }
  }

  return null;
}

export async function syncReservationOnUpdate(
  reservation: Reservation,
  changedFields: ('reserved_at' | 'party_size' | 'customer_name')[]
): Promise<void> {
  // La decision se delega en shouldUpdateEvent para que la regla viva en un solo
  // sitio y sea la misma que cubren los tests, en vez de repetirla aqui inline.
  if (!reservation.google_event_id) {
    return;
  }
  if (!shouldUpdateEvent(reservation.status, reservation.status, changedFields.length > 0)) {
    return;
  }

  const tenant = await findTenantById(reservation.tenant_id);
  if (!tenant?.google_refresh_token) {
    return;
  }

  // Ya viene descifrado: mapRow de tenants.repository lo hace al leer, igual que
  // con el access token de WhatsApp. Descifrarlo otra vez aqui lanzaba, y como
  // estas llamadas van fire-and-forget el error se tragaba y no se sincronizaba
  // nunca nada sin que se notase.
  const refreshToken = tenant.google_refresh_token;
  const calendarId = tenant.google_calendar_id || 'primary';
  const event = buildReservationEvent(reservation, tenant);

  await patchEvent(refreshToken, calendarId, reservation.google_event_id, event, tenant.id);
}

export async function syncReservationOnDelete(reservation: Reservation): Promise<void> {
  if (reservation.status !== 'confirmed' || !reservation.google_event_id) {
    return;
  }

  const tenant = await findTenantById(reservation.tenant_id);
  if (!tenant?.google_refresh_token) {
    return;
  }

  // Ya viene descifrado: mapRow de tenants.repository lo hace al leer, igual que
  // con el access token de WhatsApp. Descifrarlo otra vez aqui lanzaba, y como
  // estas llamadas van fire-and-forget el error se tragaba y no se sincronizaba
  // nunca nada sin que se notase.
  const refreshToken = tenant.google_refresh_token;
  const calendarId = tenant.google_calendar_id || 'primary';

  await deleteEvent(refreshToken, calendarId, reservation.google_event_id, tenant.id);
}
