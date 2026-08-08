import { AppError } from '../../shared/errors/app-error';
import type { Reservation, ReservationWithLogs, CreateReservationInput, UpdateReservationInput, UpdateReservationStatusInput, ListReservationsQuery } from './reservations.types';
import { RESERVATION_STATUS_TRANSITIONS } from './reservations.types';
import {
  insertReservation,
  findReservationById,
  findReservationLogsByReservationId,
  findReservations,
  updateReservationById,
  updateReservationStatusById,
  insertReservationLog,
  deleteReservation,
  updateReservationGoogleEventId,
} from './reservations.repository';
import {
  syncReservationOnStatusChange,
  syncReservationOnUpdate,
  syncReservationOnDelete,
} from '../integrations/google/google.service';

export async function createReservation(tenantId: number, input: CreateReservationInput): Promise<Reservation> {
  const now = new Date();
  const ninetyDaysFromNow = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  if (input.reserved_at <= now) {
    throw AppError.validation('Reservation date must be in the future');
  }

  if (input.reserved_at > ninetyDaysFromNow) {
    throw AppError.validation('Reservation date must be within 90 days from now');
  }

  if (input.party_size < 1 || input.party_size > 20) {
    throw AppError.validation('Party size must be between 1 and 20');
  }

  if (input.customer_name.length < 2 || input.customer_name.length > 80) {
    throw AppError.validation('Customer name must be between 2 and 80 characters');
  }

  return insertReservation(tenantId, input);
}

export async function listReservations(tenantId: number, query: ListReservationsQuery): Promise<{ reservations: Reservation[]; total: number }> {
  return findReservations(tenantId, query);
}

export async function getReservationWithLogs(tenantId: number, id: number): Promise<ReservationWithLogs | null> {
  const reservation = await findReservationById(tenantId, id);
  if (!reservation) return null;

  const logs = await findReservationLogsByReservationId(tenantId, id);

  return {
    ...reservation,
    logs,
  };
}

export async function updateReservation(tenantId: number, id: number, input: UpdateReservationInput): Promise<Reservation> {
  const reservation = await findReservationById(tenantId, id);
  if (!reservation) {
    throw AppError.notFound(`Reservation with id ${id} not found`);
  }

  if (input.reserved_at !== undefined) {
    const now = new Date();
    const ninetyDaysFromNow = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

    if (input.reserved_at <= now) {
      throw AppError.validation('Reservation date must be in the future');
    }

    if (input.reserved_at > ninetyDaysFromNow) {
      throw AppError.validation('Reservation date must be within 90 days from now');
    }
  }

  if (input.party_size !== undefined && (input.party_size < 1 || input.party_size > 20)) {
    throw AppError.validation('Party size must be between 1 and 20');
  }

  if (input.customer_name !== undefined && (input.customer_name.length < 2 || input.customer_name.length > 80)) {
    throw AppError.validation('Customer name must be between 2 and 80 characters');
  }

  const updated = await updateReservationById(tenantId, id, input);
  if (!updated) {
    throw AppError.notFound(`Reservation with id ${id} not found`);
  }

  // fire-and-forget Google Calendar sync for field changes
  const changedFields: ('reserved_at' | 'party_size' | 'customer_name')[] = [];
  if (input.reserved_at !== undefined) changedFields.push('reserved_at');
  if (input.party_size !== undefined) changedFields.push('party_size');
  if (input.customer_name !== undefined) changedFields.push('customer_name');

  syncReservationOnUpdate(updated, changedFields).catch((err) => {
    console.error('Google Calendar sync error on update:', err);
  });

  return updated;
}

export async function updateReservationStatus(tenantId: number, id: number, input: UpdateReservationStatusInput): Promise<Reservation> {
  const reservation = await findReservationById(tenantId, id);
  if (!reservation) {
    throw AppError.notFound(`Reservation with id ${id} not found`);
  }

  const allowedTransitions = RESERVATION_STATUS_TRANSITIONS[reservation.status];
  if (!allowedTransitions.includes(input.status)) {
    throw AppError.invalidStateTransition(
      `Cannot transition reservation from ${reservation.status} to ${input.status}`
    );
  }

  const oldStatus = reservation.status;
  const updatedReservation = await updateReservationStatusById(tenantId, id, input.status, input.notes);
  if (!updatedReservation) {
    throw AppError.notFound(`Reservation with id ${id} not found`);
  }

  await insertReservationLog(tenantId, id, input.status, input.notes);

  // fire-and-forget Google Calendar sync
  syncReservationOnStatusChange(updatedReservation, oldStatus)
    .then(async (eventId) => {
      if (eventId) {
        await updateReservationGoogleEventId(tenantId, id, eventId);
      }
    })
    .catch((err) => {
      console.error('Google Calendar sync error on status change:', err);
    });

  return updatedReservation;
}

export async function removeReservation(tenantId: number, id: number): Promise<void> {
  const reservation = await findReservationById(tenantId, id);
  if (!reservation) {
    throw AppError.notFound(`Reservation with id ${id} not found`);
  }

  await deleteReservation(tenantId, id);

  // fire-and-forget Google Calendar sync for logical delete
  syncReservationOnDelete(reservation).catch((err) => {
    console.error('Google Calendar sync error on delete:', err);
  });
}
