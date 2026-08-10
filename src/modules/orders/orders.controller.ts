import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { apiSuccess } from '../../shared/types/api-response';
import { AppError } from '../../shared/errors/app-error';
import { actorOf } from '../../plugins/auth.plugin';
import { sendTextMessage } from '../whatsapp/whatsapp.client';
import { findTenantById } from '../tenants/tenants.repository';
import { closeOrderTrackingConversation } from '../conversations/conversations.repository';
import {
  listOrders,
  getOrderWithLogs,
  updateOrderStatus,
  setOrderPosition,
  removeOrder,
  getCurrentBusinessDay,
  closeBusinessDay,
} from './orders.service';
import type { OrderStatus } from './orders.types';

const ORDER_STATUS_MESSAGES: Record<OrderStatus, string> = {
  pending: 'recibimos tu pedido y el equipo lo está revisando. 😊',
  processing: '¡ya está en preparación! 🍽️',
  completed: '¡buenas noticias! Tu pedido ya está listo. 🎉',
  cancelled: 'tu pedido fue cancelado. Si fue un error, escribinos y lo revisamos juntos.',
};

function buildOrderStatusMessage(orderId: number, status: OrderStatus): string {
  return `¡Actualización de tu pedido #${orderId}! ${ORDER_STATUS_MESSAGES[status]}`;
}

const listQuerySchema = z.object({
  status: z.enum(['pending', 'processing', 'completed', 'cancelled']).optional(),
  phone_number: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const getByIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const patchStatusParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const patchStatusBodySchema = z.object({
  status: z.enum(['processing', 'completed', 'cancelled']),
  notes: z.string().optional(),
});

const patchPositionParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const patchPositionBodySchema = z.object({
  position: z.coerce.number().int().min(0),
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

  const { orders, total } = await listOrders(actor.tenantId, parsed.data);

  reply.send(
    apiSuccess({
      orders,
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

  const order = await getOrderWithLogs(actor.tenantId, parsed.data.id);
  if (!order) {
    throw AppError.notFound(`Order with id ${parsed.data.id} not found`);
  }

  reply.send(apiSuccess(order));
}

export async function patchStatus(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = patchStatusParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  const bodyResult = patchStatusBodySchema.safeParse(request.body);
  if (!bodyResult.success) {
    throw AppError.validation(bodyResult.error.message);
  }

  const order = await updateOrderStatus(actor.tenantId, paramsResult.data.id, bodyResult.data);

  if (order.status === 'completed' || order.status === 'cancelled') {
    await closeOrderTrackingConversation(actor.tenantId, order.phone_number).catch((error) => {
      request.log.error(error, 'Could not close WhatsApp order tracking conversation');
    });
  }

  const tenant = await findTenantById(actor.tenantId);
  if (tenant?.whatsapp_phone_number_id && tenant?.whatsapp_access_token) {
    sendTextMessage(
      {
        phoneNumberId: tenant.whatsapp_phone_number_id,
        accessToken: tenant.whatsapp_access_token,
      },
      order.phone_number,
      buildOrderStatusMessage(order.id, order.status)
    ).catch((err) => request.log.error(err));
  }

  reply.send(apiSuccess(order));
}

export async function patchPosition(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = patchPositionParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  const bodyResult = patchPositionBodySchema.safeParse(request.body);
  if (!bodyResult.success) {
    throw AppError.validation(bodyResult.error.message);
  }

  const order = await setOrderPosition(actor.tenantId, paramsResult.data.id, bodyResult.data.position);

  reply.send(apiSuccess(order));
}

export async function remove(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const paramsResult = deleteParamsSchema.safeParse(request.params);
  if (!paramsResult.success) {
    throw AppError.validation(paramsResult.error.message);
  }

  await removeOrder(actor.tenantId, paramsResult.data.id);

  reply.send(apiSuccess({ id: paramsResult.data.id, deleted: true }));
}

export async function getBusinessDay(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const summary = await getCurrentBusinessDay(actor.tenantId);
  reply.send(apiSuccess(summary));
}

// La respuesta se aplana a la misma forma que GET /business-day mas un
// already_closed: el panel consume un solo tipo BusinessDay para los dos
// endpoints. Devolver el { kind, summary } crudo del servicio obligaria al
// cliente a desanidar y dejaria el contador y el badge vacios.
export async function closeBusinessDayHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const result = await closeBusinessDay(actor.tenantId, actor.accountId);
  reply.send(apiSuccess({ ...result.summary, already_closed: result.kind === 'already_closed' }));
}
