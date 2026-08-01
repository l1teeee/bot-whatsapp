import type { FastifyInstance } from 'fastify';
import { verify, receive } from './webhooks.controller';

export async function webhooksRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/webhooks/meta', verify);
  fastify.post('/webhooks/meta', receive);
}
