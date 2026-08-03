import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import cors from '@fastify/cors';
import { env } from '../config/env';

async function corsPluginImpl(fastify: FastifyInstance): Promise<void> {
  await fastify.register(cors, {
    origin: env.CORS_ORIGINS_LIST,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    // El refresh token viaja en cookie httpOnly desde otro dominio.
    credentials: true,
  });
}

export const corsPlugin = fp(corsPluginImpl, { name: 'cors-plugin' });
