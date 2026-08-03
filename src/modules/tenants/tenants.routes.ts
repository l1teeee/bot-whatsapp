import type { FastifyInstance } from 'fastify';
import { getSettings, patchSettings } from './tenants.controller';

export async function tenantsRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/api/settings', { preHandler: fastify.requireAuth, handler: getSettings });

  fastify.patch('/api/settings', {
    preHandler: [fastify.requireAuth, fastify.requireRole('owner')],
    handler: patchSettings,
  });
}
