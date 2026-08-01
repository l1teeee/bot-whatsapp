import type { FastifyInstance } from 'fastify';
import { list, getById, patchStatus } from './orders.controller';

export async function ordersRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/orders', { handler: list });
  fastify.get('/api/orders/:id', { handler: getById });
  fastify.patch('/api/orders/:id/status', { handler: patchStatus });
}
