import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import crypto from 'crypto';
import { env } from './config/env';
import { checkDbConnection } from './config/db';
import { corsPlugin } from './plugins/cors.plugin';
import { sanitizePlugin } from './plugins/sanitize.plugin';
import { requestLoggerPlugin } from './plugins/request-logger.plugin';
import { errorHandlerPlugin } from './plugins/error-handler.plugin';
import { apiKeyAuthPlugin } from './plugins/api-key-auth.plugin';
import { webhooksRoutes } from './modules/webhooks/webhooks.routes';
import { menuRoutes } from './modules/menu/menu.routes';
import { ordersRoutes } from './modules/orders/orders.routes';
import { apiError } from './shared/types/api-response';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody: string;
  }
}

export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'debug',
      transport: env.NODE_ENV === 'production' ? undefined : { target: 'pino-pretty' },
    },
    genReqId: () => crypto.randomUUID(),
  });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const rawBody = body as string;
    request.rawBody = rawBody;

    if (!rawBody || rawBody.length === 0) {
      done(null, {});
      return;
    }

    try {
      done(null, JSON.parse(rawBody));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  app.register(errorHandlerPlugin);
  app.register(corsPlugin);
  app.register(sanitizePlugin);
  app.register(requestLoggerPlugin);
  app.register(apiKeyAuthPlugin);

  app.register(webhooksRoutes);
  app.register(menuRoutes);

  app.register(async (scopedApp) => {
    await scopedApp.register(rateLimit, { max: 30, timeWindow: '1 minute' });
    await scopedApp.register(ordersRoutes);
  });

  app.get('/health', async (_request, reply) => {
    const dbConnected = await checkDbConnection();

    if (!dbConnected) {
      reply.code(503);
      return { status: 'error', timestamp: new Date().toISOString(), db: 'disconnected' };
    }

    return { status: 'ok', timestamp: new Date().toISOString(), db: 'connected' };
  });

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send(apiError('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
  });

  return app;
}
