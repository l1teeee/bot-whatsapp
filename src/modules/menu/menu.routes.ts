import type { FastifyInstance } from 'fastify';
import * as menuController from './menu.controller';

export async function menuRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/menu', { preHandler: fastify.requireAuth, handler: menuController.listAvailable });
  fastify.post('/api/menu', { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: menuController.create });
  fastify.patch('/api/menu/:id', { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: menuController.updatePatch });
}
