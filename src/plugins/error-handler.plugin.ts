import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { AppError } from '../shared/errors/app-error';
import { apiError } from '../shared/types/api-response';
import { env } from '../config/env';

async function errorHandlerPluginImpl(fastify: FastifyInstance): Promise<void> {
  fastify.setErrorHandler((error: Error, request, reply) => {
    if (error instanceof AppError) {
      request.log.error({ err: error, code: error.code }, error.message);
      reply.code(error.statusCode).send(apiError(error.code, error.message));
      return;
    }

    if (error.name === 'ZodError') {
      request.log.error({ err: error }, 'Validation error');
      reply.code(400).send(apiError('VALIDATION_ERROR', error.message));
      return;
    }

    // 23505 = unique_violation. Llega, por ejemplo, cuando dos altas con el
    // mismo email corren a la vez y una gana la constraint.
    if ((error as { code?: string }).code === '23505') {
      request.log.warn({ err: error }, 'Unique violation');
      reply.code(409).send(apiError('CONFLICT', 'El recurso ya existe'));
      return;
    }

    request.log.error({ err: error }, 'Unhandled error');
    const message = env.NODE_ENV === 'production' ? 'Internal server error' : error.message;
    reply.code((error as { statusCode?: number }).statusCode ?? 500).send(apiError('INTERNAL_ERROR', message));
  });
}

export const errorHandlerPlugin = fp(errorHandlerPluginImpl, { name: 'error-handler-plugin' });
