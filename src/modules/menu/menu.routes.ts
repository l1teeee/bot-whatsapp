import type { FastifyInstance } from 'fastify';
import * as menuController from './menu.controller';

export async function menuRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/menu', menuController.listAvailable);
  fastify.post('/api/menu', menuController.create);
  fastify.patch('/api/menu/:id', menuController.updatePatch);
}
