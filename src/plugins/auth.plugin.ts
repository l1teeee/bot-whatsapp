import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import { apiError } from '../shared/types/api-response';
import { AppError } from '../shared/errors/app-error';
import { verifyAccessToken } from '../modules/auth/auth.service';
import type { AccountRole, AuthenticatedActor } from '../modules/auth/auth.types';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
  }

  interface FastifyInstance {
    requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (
      ...roles: AccountRole[]
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/**
 * Toda ruta del panel pasa por aqui. `request.actor.tenantId` sale del token
 * firmado, nunca de un parametro de la peticion: es lo que impide que una
 * cuenta pida datos de otro restaurante cambiando un id en la URL.
 */
async function authPluginImpl(fastify: FastifyInstance): Promise<void> {
  fastify.decorateRequest('actor', undefined);

  fastify.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const header = request.headers.authorization;

    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      reply.code(401).send(apiError('UNAUTHORIZED', 'Falta el token de acceso'));
      return;
    }

    try {
      request.actor = verifyAccessToken(header.slice('Bearer '.length).trim());
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Sesion invalida';
      reply.code(401).send(apiError('UNAUTHORIZED', message));
    }
  });

  fastify.decorate('requireRole', (...roles: AccountRole[]) => {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      if (!request.actor) {
        reply.code(401).send(apiError('UNAUTHORIZED', 'Falta el token de acceso'));
        return;
      }

      if (!roles.includes(request.actor.role)) {
        reply.code(403).send(apiError('FORBIDDEN', 'No tienes permisos para esta accion'));
      }
    };
  });
}

export const authPlugin = fp(authPluginImpl, { name: 'auth-plugin' });

/** Todas las rutas del panel corren detras de requireAuth, asi que esto no deberia fallar nunca. */
export function actorOf(request: FastifyRequest): AuthenticatedActor {
  if (!request.actor) {
    throw AppError.unauthorized('Sesion invalida');
  }

  return request.actor;
}
