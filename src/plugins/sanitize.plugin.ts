import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.trim().replace(/\0/g, '');
  }

  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }

  if (value !== null && typeof value === 'object') {
    const sanitized: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      sanitized[key] = sanitizeValue(val);
    }
    return sanitized;
  }

  return value;
}

async function sanitizePluginImpl(fastify: FastifyInstance): Promise<void> {
  fastify.addHook('preValidation', async (request) => {
    if (request.body && typeof request.body === 'object') {
      request.body = sanitizeValue(request.body);
    }
  });
}

export const sanitizePlugin = fp(sanitizePluginImpl, { name: 'sanitize-plugin' });
