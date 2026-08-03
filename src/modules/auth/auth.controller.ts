import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env';
import { apiSuccess } from '../../shared/types/api-response';
import { AppError } from '../../shared/errors/app-error';
import { actorOf } from '../../plugins/auth.plugin';
import { findTenantById } from '../tenants/tenants.repository';
import {
  acceptInvitationSchema,
  changePasswordSchema,
  createInvitationSchema,
  loginSchema,
  registerSchema,
  type SessionContext,
} from './auth.types';
import {
  acceptInvitation,
  changePassword,
  getCurrentAccount,
  getRegistrationStatus as loadRegistrationStatus,
  inviteMember,
  listInvitations,
  listTeam,
  login,
  logout,
  refreshSession,
  register,
  revokeInvitation,
  setMemberStatus,
  toPublicAccount,
  type AuthResult,
} from './auth.service';

export const REFRESH_COOKIE = 'rt';

// El navegador nunca habla con Railway directamente: en dev via el proxy de
// Vite y en produccion via el rewrite de /api/* en vercel.json, la API queda
// en el mismo origen que el panel. Eso permite SameSite=Lax, que ademas corta
// el CSRF de raiz porque el refresh es un POST cross-site que no llevaria cookie.
// Path acotado: el token no se filtra a ninguna otra ruta de la API.
function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/api/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
  };
}

function sessionOf(request: FastifyRequest): SessionContext {
  return {
    userAgent: request.headers['user-agent'] ?? null,
    ip: request.ip ?? null,
  };
}

async function replyWithSession(reply: FastifyReply, result: AuthResult): Promise<void> {
  const tenant = await findTenantById(result.tenantId);

  reply.setCookie(REFRESH_COOKIE, result.refreshToken, refreshCookieOptions());
  reply.send(
    apiSuccess({
      account: result.account,
      tenant: tenant ? { id: tenant.id, name: tenant.name, menu_link: tenant.menu_link } : null,
      access_token: result.accessToken,
      expires_in: env.ACCESS_TOKEN_TTL_MINUTES * 60,
    })
  );
}

export async function getRegistrationStatus(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
  reply.send(apiSuccess(await loadRegistrationStatus()));
}

export async function postRegister(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  await replyWithSession(reply, await register(parsed.data, sessionOf(request)));
}

export async function postLogin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  await replyWithSession(reply, await login(parsed.data, sessionOf(request)));
}

export async function postRefresh(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const presented = request.cookies[REFRESH_COOKIE];

  if (!presented) {
    throw AppError.unauthorized('No hay sesion activa');
  }

  try {
    await replyWithSession(reply, await refreshSession(presented, sessionOf(request)));
  } catch (error) {
    // Si el refresh falla la cookie ya no sirve: se limpia para que el panel
    // no reintente en bucle en cada carga.
    reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    throw error;
  }
}

export async function postLogout(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await logout(request.cookies[REFRESH_COOKIE]);
  reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
  reply.send(apiSuccess({ logged_out: true }));
}

export async function getMe(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const account = await getCurrentAccount(actor.accountId);
  const tenant = await findTenantById(account.tenant_id);

  reply.send(
    apiSuccess({
      account: toPublicAccount(account),
      tenant: tenant
        ? {
            id: tenant.id,
            name: tenant.name,
            menu_link: tenant.menu_link,
            whatsapp_connected: tenant.whatsapp_phone_number_id !== null,
          }
        : null,
    })
  );
}

export async function postChangePassword(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = changePasswordSchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  await changePassword(actorOf(request).accountId, parsed.data);
  reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
  reply.send(apiSuccess({ changed: true }));
}

export async function getTeam(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);

  reply.send(
    apiSuccess({
      members: await listTeam(actor.tenantId),
      invitations: await listInvitations(actor.tenantId),
    })
  );
}

export async function postInvitation(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = createInvitationSchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  reply.send(apiSuccess(await inviteMember(actorOf(request), parsed.data)));
}

export async function postAcceptInvitation(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = acceptInvitationSchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  await replyWithSession(reply, await acceptInvitation(parsed.data, sessionOf(request)));
}

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

export async function deleteInvitationById(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = idParamsSchema.safeParse(request.params);
  if (!parsed.success) {
    throw AppError.validation('Id invalido');
  }

  await revokeInvitation(parsed.data.id, actorOf(request).tenantId);
  reply.send(apiSuccess({ id: parsed.data.id, revoked: true }));
}

const memberStatusBodySchema = z.object({ status: z.enum(['active', 'disabled']) });

export async function patchMemberStatus(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const params = idParamsSchema.safeParse(request.params);
  if (!params.success) {
    throw AppError.validation('Id invalido');
  }

  const body = memberStatusBodySchema.safeParse(request.body);
  if (!body.success) {
    throw AppError.validation('Estado invalido');
  }

  const updated = await setMemberStatus(actorOf(request), params.data.id, body.data.status);
  reply.send(apiSuccess(updated));
}
