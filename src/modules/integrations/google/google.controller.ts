import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { env } from '../../../config/env';
import { apiSuccess } from '../../../shared/types/api-response';
import { AppError } from '../../../shared/errors/app-error';
import { actorOf } from '../../../plugins/auth.plugin';
import { generateOAuthState, buildConsentUrl, verifyOAuthState, exchangeCodeForToken } from './google.oauth';
import { getGoogleStatus } from './google.service';
import { saveGoogleRefreshToken, clearGoogleRefreshToken } from '../../tenants/tenants.repository';

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export async function status(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  const googleStatus = await getGoogleStatus(actor.tenantId);

  reply.send(apiSuccess(googleStatus));
}

export async function connect(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw AppError.integrationNotConfigured('Google Calendar integration is not configured on this server');
  }

  const actor = actorOf(request);
  const state = generateOAuthState(actor.tenantId);
  const url = buildConsentUrl(state);

  reply.send(apiSuccess({ url }));
}

export async function callback(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = callbackQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    reply.redirect(`${env.APP_URL}/settings?google=error&reason=invalid_request`);
    return;
  }

  const { code, state, error } = parsed.data;

  if (error) {
    reply.redirect(`${env.APP_URL}/settings?google=error&reason=${encodeURIComponent(error)}`);
    return;
  }

  if (!code || !state) {
    reply.redirect(`${env.APP_URL}/settings?google=error&reason=missing_code_or_state`);
    return;
  }

  let oauthState;
  try {
    oauthState = verifyOAuthState(state);
  } catch (error) {
    reply.redirect(`${env.APP_URL}/settings?google=error&reason=invalid_state`);
    return;
  }

  try {
    const tokenResponse = await exchangeCodeForToken(code);

    // Guardar cadena vacia dejaria al tenant marcado como conectado con un token
    // inservible. Se pide prompt=consent justo para que Google siempre devuelva
    // refresh_token, asi que si falta es que algo va mal y hay que reintentar.
    if (!tokenResponse.refresh_token) {
      reply.redirect(`${env.APP_URL}/settings?google=error&reason=no_refresh_token`);
      return;
    }

    await saveGoogleRefreshToken(oauthState.tenantId, tokenResponse.refresh_token);

    reply.redirect(`${env.APP_URL}/settings?google=connected`);
  } catch (error) {
    reply.redirect(`${env.APP_URL}/settings?google=error&reason=token_exchange_failed`);
  }
}

export async function disconnect(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const actor = actorOf(request);
  await clearGoogleRefreshToken(actor.tenantId);

  reply.send(apiSuccess({ disconnected: true }));
}
