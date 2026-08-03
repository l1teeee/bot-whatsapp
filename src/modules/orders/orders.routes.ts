import type { FastifyInstance } from 'fastify';
import { list, getById, patchStatus, patchPosition, remove } from './orders.controller';

export async function ordersRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/orders', { preHandler: fastify.requireAuth, handler: list });
  fastify.get('/api/orders/:id', { preHandler: fastify.requireAuth, handler: getById });
  fastify.patch('/api/orders/:id/status', { preHandler: fastify.requireAuth, handler: patchStatus });
  fastify.patch('/api/orders/:id/position', { preHandler: fastify.requireAuth, handler: patchPosition });
  fastify.delete('/api/orders/:id', { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: remove });
}
