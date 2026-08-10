import { z } from 'zod';

export interface Tenant {
  id: number;
  name: string;
  slug: string;
  menu_link: string | null;
  /** phone_number_id de WhatsApp Business. Es la llave de routing del webhook. */
  whatsapp_phone_number_id: string | null;
  /** Ya descifrado. En la base vive cifrado con AES-256-GCM. */
  whatsapp_access_token: string | null;
  timezone: string;
  /** Numero de WhatsApp del staff a avisar cuando un cliente pide hablar con una persona. */
  notification_phone_number: string | null;
  /** Ya descifrado. En la base vive cifrado con AES-256-GCM. Nunca se expone por API. */
  google_refresh_token: string | null;
  google_calendar_id: string;
  google_connected_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateTenantInput {
  name: string;
  slug: string;
  menu_link?: string | null;
  whatsapp_phone_number_id?: string | null;
  whatsapp_access_token?: string | null;
}

export const updateTenantSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  menu_link: z.string().url().nullable().optional(),
  whatsapp_phone_number_id: z.string().min(1).max(64).nullable().optional(),
  whatsapp_access_token: z.string().min(1).nullable().optional(),
  timezone: z.string().refine(
    (tz) => Intl.supportedValuesOf('timeZone').includes(tz),
    { message: 'Invalid timezone' }
  ).optional(),
  notification_phone_number: z.string().min(1).max(32).nullable().optional(),
});

export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;
