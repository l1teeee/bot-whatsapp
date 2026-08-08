import type { FastifyInstance } from 'fastify';
import { status, connect, callback, disconnect } from './google.controller';

export async function googleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/integrations/google/status', { preHandler: [app.requireAuth] }, status);

  app.get(
    '/api/integrations/google/connect',
    { preHandler: [app.requireAuth, app.requireRole('owner')] },
    connect
  );

  app.get('/api/integrations/google/callback', callback);

  app.delete(
    '/api/integrations/google',
    { preHandler: [app.requireAuth, app.requireRole('owner')] },
    disconnect
  );
}
