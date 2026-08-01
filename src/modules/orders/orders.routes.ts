import type { FastifyInstance } from 'fastify';
import { list, getById, patchStatus, patchPosition, remove } from './orders.controller';

export async function ordersRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/orders', { preHandler: fastify.requireApiKey, handler: list });
  fastify.get('/api/orders/:id', { preHandler: fastify.requireApiKey, handler: getById });
  fastify.patch('/api/orders/:id/status', { preHandler: fastify.requireApiKey, handler: patchStatus });
  fastify.patch('/api/orders/:id/position', { preHandler: fastify.requireApiKey, handler: patchPosition });
  fastify.delete('/api/orders/:id', { preHandler: fastify.requireApiKey, handler: remove });
}
