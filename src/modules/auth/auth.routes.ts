import type { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  deleteInvitationById,
  getMe,
  getRegistrationStatus,
  getTeam,
  patchMemberStatus,
  postAcceptInvitation,
  postChangePassword,
  postInvitation,
  postLogin,
  postLogout,
  postRefresh,
  postRegister,
} from './auth.controller';

export async function authRoutes(fastify: FastifyInstance): Promise<void> {
  // Limites agresivos en lo que no requiere sesion: es la unica superficie
  // donde un atacante puede probar credenciales o quemar invitaciones.
  await fastify.register(rateLimit, { max: 60, timeWindow: '1 minute' });

  fastify.get('/api/auth/registration-status', getRegistrationStatus);

  fastify.post('/api/auth/register', {
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    handler: postRegister,
  });

  fastify.post('/api/auth/login', {
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    handler: postLogin,
  });

  fastify.post('/api/auth/accept-invitation', {
    config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    handler: postAcceptInvitation,
  });

  fastify.post('/api/auth/refresh', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    handler: postRefresh,
  });

  fastify.post('/api/auth/logout', postLogout);

  fastify.get('/api/auth/me', { preHandler: fastify.requireAuth, handler: getMe });

  fastify.post('/api/auth/change-password', {
    preHandler: fastify.requireAuth,
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
    handler: postChangePassword,
  });

  fastify.get('/api/team', {
    preHandler: [fastify.requireAuth, fastify.requireRole('owner')],
    handler: getTeam,
  });

  fastify.post('/api/team/invitations', {
    preHandler: [fastify.requireAuth, fastify.requireRole('owner')],
    handler: postInvitation,
  });

  fastify.delete('/api/team/invitations/:id', {
    preHandler: [fastify.requireAuth, fastify.requireRole('owner')],
    handler: deleteInvitationById,
  });

  fastify.patch('/api/team/members/:id/status', {
    preHandler: [fastify.requireAuth, fastify.requireRole('owner')],
    handler: patchMemberStatus,
  });
}
