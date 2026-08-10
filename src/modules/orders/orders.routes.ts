import type { FastifyInstance } from 'fastify';
import {
  list,
  getById,
  patchStatus,
  patchPosition,
  remove,
  getBusinessDay,
  closeBusinessDayHandler,
} from './orders.controller';

export async function ordersRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/orders', { preHandler: fastify.requireAuth, handler: list });
  // Rutas estaticas de business-day registradas antes de /:id: find-my-way
  // prioriza rutas estaticas sobre parametricas independientemente del orden
  // de registro, pero se registran primero igual para que quede explicito.
  fastify.get('/api/orders/business-day', { preHandler: fastify.requireAuth, handler: getBusinessDay });
  fastify.post(
    '/api/orders/business-day/close',
    { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: closeBusinessDayHandler }
  );
  fastify.get('/api/orders/:id', { preHandler: fastify.requireAuth, handler: getById });
  fastify.patch('/api/orders/:id/status', { preHandler: fastify.requireAuth, handler: patchStatus });
  fastify.patch('/api/orders/:id/position', { preHandler: fastify.requireAuth, handler: patchPosition });
  fastify.delete('/api/orders/:id', { preHandler: [fastify.requireAuth, fastify.requireRole('owner')], handler: remove });
}
