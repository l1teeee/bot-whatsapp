import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import crypto from 'crypto';
import { env } from './config/env';
import { checkDbConnection } from './config/db';
import { corsPlugin } from './plugins/cors.plugin';
import { sanitizePlugin } from './plugins/sanitize.plugin';
import { requestLoggerPlugin } from './plugins/request-logger.plugin';
import { errorHandlerPlugin } from './plugins/error-handler.plugin';
import { authPlugin } from './plugins/auth.plugin';
import { webhooksRoutes } from './modules/webhooks/webhooks.routes';
import { menuRoutes } from './modules/menu/menu.routes';
import { ordersRoutes } from './modules/orders/orders.routes';
import { reservationsRoutes } from './modules/reservations/reservations.routes';
import { authRoutes } from './modules/auth/auth.routes';
import { tenantsRoutes } from './modules/tenants/tenants.routes';
import { googleRoutes } from './modules/integrations/google/google.routes';
import { apiError } from './shared/types/api-response';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody: string;
  }
}

const PRIVACY_POLICY_HTML = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><title>Politica de Privacidad</title></head>
<body>
<h1>Politica de Privacidad</h1>
<p>Este servicio procesa mensajes de WhatsApp unicamente para gestionar pedidos
de restaurante: nombre, numero de telefono y contenido del pedido.</p>
<p>Los datos se almacenan de forma segura y no se comparten con terceros,
excepto lo necesario para operar el servicio de mensajeria de WhatsApp Business API.</p>
<p>Para solicitar la eliminacion de tus datos, contacta a: alejandro23.am29@gmail.com</p>
</body>
</html>`;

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
  app.register(cookie);
  app.register(sanitizePlugin);
  app.register(requestLoggerPlugin);
  app.register(authPlugin);

  app.register(webhooksRoutes);

  // Cada grupo se registra en su propio scope para que su rate limit no se
  // comparta con el resto: el del login es mucho mas estricto que el del panel.
  app.register(authRoutes);
  app.register(tenantsRoutes);

  app.register(async (scopedApp) => {
    await scopedApp.register(rateLimit, { max: 120, timeWindow: '1 minute' });
    await scopedApp.register(menuRoutes);
    await scopedApp.register(ordersRoutes);
    await scopedApp.register(reservationsRoutes);
    await scopedApp.register(googleRoutes);
  });

  app.get('/privacy', async (_request, reply) => {
    reply.type('text/html');
    return PRIVACY_POLICY_HTML;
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
