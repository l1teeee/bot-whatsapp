import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

async function requestLoggerPluginImpl(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        reqId: request.id,
        method: request.method,
        route: request.routeOptions?.url ?? request.url,
        statusCode: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'request completed'
    );
  });
}

export const requestLoggerPlugin = fp(requestLoggerPluginImpl, { name: 'request-logger-plugin' });
