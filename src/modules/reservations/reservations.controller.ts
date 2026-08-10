import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { apiSuccess } from '../../shared/types/api-response';
import { AppError } from '../../shared/errors/app-error';
import { actorOf } from '../../plugins/auth.plugin';
import { sendTextMessage } from '../whatsapp/whatsapp.client';
import { findTenantById } from '../tenants/tenants.repository';
import { listReservations, getReservationWithLogs, createReservation, updateReservation, updateReservationStatus, removeReservation } from './reservations.service';
import type { ReservationStatus } from './reservations.types';

const RESERVATION_STATUS_MESSAGES: Record<ReservationStatus, string> = {
  pending: 'recibimos tu solicitud y el equipo la está revisando. 😊',
  confirmed: '¡tu reserva quedó confirmada! Te esperamos con mucho gusto. 🎉',
  seated: '¡ya registramos tu llegada! Disfrutá mucho tu visita. 🍽️',
  completed: '¡gracias por visitarnos! Esperamos verte nuevamente pronto. 😊',
  cancelled: 'tu reserva fue cancelada. Si fue un error, escribinos y lo revisamos juntos.',
  no_show: 'registramos que la reserva no se utilizó. Si querés, podemos ayudarte a elegir otra fecha.',
};

function buildReservationStatusMessage(reservationId: number, status: ReservationStatus): string {
  return `¡Actualización de tu reserva #${reservationId}! ${RESERVATION_STATUS_MESSAGES[status]}`;
}

const listQuerySchema = z.object({
  status: z.enum(['pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show']).optional(),
  phone_number: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const getByIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const createBodySchema = z.object({
  phone_number: z.string().optional(),
  customer_name: z.string().min(2).max(80),
  party_size: z.number().int().min(1).max(20),
  reserved_at: z.string().datetime(),
  notes: z.string().optional(),
});

const patchParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const patchBodySchema = z.object({
  customer_name: z.string().min(2).max(80).optional(),
  party_size: z.number().int().min(1).max(20).optional(),
  reserved_at: z.string().datetime().optional(),
  notes: z.string().nullable().optional(),
});

const patchStatusBodySchema = z.object({
  status: z.enum(['confirmed', 'seated', 'completed', 'cancelled', 'no_show']),
  notes: z.string().optional(),
});

const deleteParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export async function list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const parsed = listQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.message);
  }

  const { reservations, total } = await listReservations(actor.tenantId, parsed.data);

  reply.send(
    apiSuccess({
      reservations,
      total,
      limit: parsed.data.limit ?? 20,
      offset: parsed.data.offset ?? 0,
    })
  );
}

export async function getById(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const parsed = getByIdParamsSchema.safeParse(request.params);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.message);
  }

  const reservation = await getReservationWithLogs(actor.tenantId, parsed.data.id);
  if (!reservation) {
    throw AppError.notFound(`Reservation with id ${parsed.data.id} not found`);
  }

  reply.send(apiSuccess(reservation));
}

export async function create(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const parsed = createBodySchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.message);
  }

  const reservation = await createReservation(actor.tenantId, {
    phone_number: parsed.data.phone_number,
    customer_name: parsed.data.customer_name,
    party_size: parsed.data.party_size,
    reserved_at: new Date(parsed.data.reserved_at),
    source: 'dashboard',
    notes: parsed.data.notes,
  });

  reply.code(201).send(apiSuccess(reservation));
}

export async function patch(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = patchParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  const bodyResult = patchBodySchema.safeParse(request.body);
  if (!bodyResult.success) {
    throw AppError.validation(bodyResult.error.message);
  }

  const updateInput = {
    customer_name: bodyResult.data.customer_name,
    party_size: bodyResult.data.party_size,
    reserved_at: bodyResult.data.reserved_at ? new Date(bodyResult.data.reserved_at) : undefined,
    notes: bodyResult.data.notes,
  };

  const reservation = await updateReservation(actor.tenantId, paramsResult.data.id, updateInput);

  reply.send(apiSuccess(reservation));
}

export async function patchStatus(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = patchParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  const bodyResult = patchStatusBodySchema.safeParse(request.body);
  if (!bodyResult.success) {
    throw AppError.validation(bodyResult.error.message);
  }

  const reservation = await updateReservationStatus(actor.tenantId, paramsResult.data.id, bodyResult.data);

  const tenant = await findTenantById(actor.tenantId);
  if (reservation.phone_number && tenant?.whatsapp_phone_number_id && tenant?.whatsapp_access_token) {
    sendTextMessage(
      {
        phoneNumberId: tenant.whatsapp_phone_number_id,
        accessToken: tenant.whatsapp_access_token,
      },
      reservation.phone_number,
      buildReservationStatusMessage(reservation.id, reservation.status)
    ).catch((err) => request.log.error(err));
  }

  reply.send(apiSuccess(reservation));
}

export async function remove(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = deleteParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  await removeReservation(actor.tenantId, paramsResult.data.id);

  reply.send(apiSuccess({ id: paramsResult.data.id, deleted: true }));
}
