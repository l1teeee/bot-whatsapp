import type { FastifyRequest, FastifyReply } from 'fastify';
import { apiSuccess } from '../../shared/types/api-response';
import { AppError } from '../../shared/errors/app-error';
import { actorOf } from '../../plugins/auth.plugin';
import { updateTenantSchema } from './tenants.types';
import { findTenantById, updateTenantById } from './tenants.repository';

/** El access token de WhatsApp nunca vuelve al cliente, solo si esta configurado. */
function present(tenant: {
  id: number;
  name: string;
  slug: string;
  menu_link: string | null;
  whatsapp_phone_number_id: string | null;
  whatsapp_access_token: string | null;
}) {
  return {
    id: tenant.id,
    name: tenant.name,
    slug: tenant.slug,
    menu_link: tenant.menu_link,
    whatsapp_phone_number_id: tenant.whatsapp_phone_number_id,
    whatsapp_token_configured: tenant.whatsapp_access_token !== null,
  };
}

export async function getSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const tenant = await findTenantById(actorOf(request).tenantId);

  if (!tenant) {
    throw AppError.notFound('Restaurante no encontrado');
  }

  reply.send(apiSuccess(present(tenant)));
}

export async function patchSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = updateTenantSchema.safeParse(request.body);

  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues[0]?.message ?? 'Datos invalidos');
  }

  const updated = await updateTenantById(actorOf(request).tenantId, parsed.data);

  if (!updated) {
    throw AppError.notFound('Restaurante no encontrado');
  }

  reply.send(apiSuccess(present(updated)));
}
