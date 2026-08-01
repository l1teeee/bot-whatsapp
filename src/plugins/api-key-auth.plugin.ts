import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import crypto from 'crypto';
import { env } from '../config/env';
import { apiError } from '../shared/types/api-response';

declare module 'fastify' {
  interface FastifyInstance {
    requireApiKey: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

function isValidApiKey(providedKey: string): boolean {
  const providedBuffer = Buffer.from(providedKey);
  const expectedBuffer = Buffer.from(env.ADMIN_API_KEY);

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

async function apiKeyAuthPluginImpl(fastify: FastifyInstance): Promise<void> {
  fastify.decorate('requireApiKey', async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const providedKey = request.headers['x-api-key'];

    if (typeof providedKey !== 'string' || !isValidApiKey(providedKey)) {
      reply.code(401).send(apiError('UNAUTHORIZED', 'Invalid or missing API key'));
      return;
    }
  });
}

export const apiKeyAuthPlugin = fp(apiKeyAuthPluginImpl, { name: 'api-key-auth-plugin' });
