import axios from 'axios';
import { AppError } from '../../../shared/errors/app-error';
import { refreshAccessToken, cacheAccessToken, getCachedAccessToken } from './google.oauth';
import type { GoogleEvent, GoogleEventResponse } from './google.types';

const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

async function getValidAccessToken(refreshToken: string, tenantId: number): Promise<string> {
  const cached = getCachedAccessToken(tenantId);
  if (cached) return cached;

  // Google los emite con una hora de vida. Se cachean 55 minutos para que uno no
  // caduque a mitad de una peticion: el 401 resultante caeria en el catch del
  // fire-and-forget y seria practicamente imposible de diagnosticar.
  const newAccessToken = await refreshAccessToken(refreshToken);
  cacheAccessToken(tenantId, newAccessToken, 3300);
  return newAccessToken;
}

export async function insertEvent(
  refreshToken: string,
  calendarId: string,
  event: GoogleEvent,
  tenantId: number
): Promise<string> {
  const accessToken = await getValidAccessToken(refreshToken, tenantId);

  try {
    const response = await axios.post<GoogleEventResponse>(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`,
      event,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );

    return response.data.id;
  } catch (error) {
    throw AppError.internal(
      `Failed to insert Google Calendar event: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function patchEvent(
  refreshToken: string,
  calendarId: string,
  eventId: string,
  event: Partial<GoogleEvent>,
  tenantId: number
): Promise<void> {
  const accessToken = await getValidAccessToken(refreshToken, tenantId);

  try {
    await axios.patch(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      event,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
      }
    );
  } catch (error) {
    throw AppError.internal(
      `Failed to patch Google Calendar event: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export async function deleteEvent(
  refreshToken: string,
  calendarId: string,
  eventId: string,
  tenantId: number
): Promise<void> {
  const accessToken = await getValidAccessToken(refreshToken, tenantId);

  try {
    await axios.delete(
      `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
  } catch (error) {
    throw AppError.internal(
      `Failed to delete Google Calendar event: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
