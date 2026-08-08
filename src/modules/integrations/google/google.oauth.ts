import jwt from 'jsonwebtoken';
import axios from 'axios';
import { env } from '../../../config/env';
import { AppError } from '../../../shared/errors/app-error';
import type { GoogleOAuthState, GoogleTokenResponse } from './google.types';

const GOOGLE_OAUTH_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const OAUTH_STATE_TTL_MINUTES = 10;

interface TokenCache {
  accessToken: string;
  expiresAt: Date;
}

const tokenCacheByTenant = new Map<number, TokenCache>();

export function generateOAuthState(tenantId: number): string {
  const state: GoogleOAuthState = {
    tenantId,
    purpose: 'google-oauth',
  };

  return jwt.sign(state, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: `${OAUTH_STATE_TTL_MINUTES}m`,
  });
}

export function buildConsentUrl(state: string): string {
  if (!env.GOOGLE_CLIENT_ID) {
    throw AppError.internal('Google Client ID is not configured');
  }

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: GOOGLE_CALENDAR_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function verifyOAuthState(token: string): GoogleOAuthState {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
    }) as GoogleOAuthState;

    if (!Number.isInteger(decoded.tenantId)) {
      throw AppError.unauthorized('Invalid state: missing or invalid tenantId');
    }

    if (decoded.purpose !== 'google-oauth') {
      throw AppError.unauthorized('Invalid state: wrong purpose');
    }

    return decoded;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw AppError.unauthorized('Invalid or expired state');
  }
}

export async function exchangeCodeForToken(code: string): Promise<GoogleTokenResponse> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw AppError.internal('Google Client ID or Secret is not configured');
  }

  try {
    const response = await axios.post<GoogleTokenResponse>(GOOGLE_OAUTH_ENDPOINT, {
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: env.GOOGLE_REDIRECT_URI,
    });

    return response.data;
  } catch (error) {
    throw AppError.internal(`Failed to exchange code for token: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function refreshAccessToken(refreshToken: string): Promise<string> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw AppError.internal('Google Client ID or Secret is not configured');
  }

  try {
    const response = await axios.post<GoogleTokenResponse>(GOOGLE_OAUTH_ENDPOINT, {
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    return response.data.access_token;
  } catch (error) {
    throw AppError.internal(`Failed to refresh access token: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function cacheAccessToken(tenantId: number, accessToken: string, expiresInSeconds: number): void {
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
  tokenCacheByTenant.set(tenantId, { accessToken, expiresAt });
}

export function getCachedAccessToken(tenantId: number): string | null {
  const cached = tokenCacheByTenant.get(tenantId);
  if (!cached) return null;

  if (cached.expiresAt.getTime() > Date.now()) {
    return cached.accessToken;
  }

  tokenCacheByTenant.delete(tenantId);
  return null;
}
