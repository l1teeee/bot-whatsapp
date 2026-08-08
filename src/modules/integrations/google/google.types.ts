import { z } from 'zod';

export interface GoogleOAuthState {
  tenantId: number;
  purpose: 'google-oauth';
}

export interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

export interface GoogleEvent {
  summary: string;
  description?: string;
  start: {
    dateTime: string;
    timeZone: string;
  };
  end: {
    dateTime: string;
    timeZone: string;
  };
}

export interface GoogleEventResponse extends GoogleEvent {
  id: string;
  htmlLink: string;
}

export interface GoogleCalendarStatus {
  configured: boolean;
  connected: boolean;
  calendar_id: string;
  connected_at: Date | null;
}

export const googleDisconnectSchema = z.object({});
export type GoogleDisconnectInput = z.infer<typeof googleDisconnectSchema>;
