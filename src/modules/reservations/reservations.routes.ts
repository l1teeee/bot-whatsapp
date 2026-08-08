import type { FastifyInstance } from 'fastify';
import { list, getById, create, patch, patchStatus, remove } from './reservations.controller';

export async function reservationsRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/reservations', { preHandler: fastify.requireAuth, handler: list });
  fastify.get('/api/reservations/:id', { preHandler: fastify.requireAuth, handler: getById });
  fastify.post('/api/reservations', { preHandler: fastify.requireAuth, handler: create });
  fastify.patch('/api/reservations/:id', { preHandler: fastify.requireAuth, handler: patch });
  fastify.patch('/api/reservations/:id/status', { preHandler: fastify.requireAuth, handler: patchStatus });
  fastify.delete('/api/reservations/:id', { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: remove });
}
