import { env } from '../../config/env';
import { findOldestTenant, updateTenantById } from './tenants.repository';

/**
 * La migracion 003 crea el tenant por defecto sin credenciales de WhatsApp,
 * porque una migracion SQL no puede leer variables de entorno. Este paso las
 * copia una sola vez: si el tenant ya tiene un phone_number_id, no toca nada
 * (a partir de ahi la fuente de verdad es la base, no el entorno).
 */
export async function bootstrapDefaultTenant(): Promise<void> {
  const tenant = await findOldestTenant();

  if (!tenant || tenant.whatsapp_phone_number_id !== null) {
    return;
  }

  await updateTenantById(tenant.id, {
    name: env.RESTAURANT_NAME,
    menu_link: env.MENU_LINK,
    whatsapp_phone_number_id: env.PHONE_NUMBER_ID,
    whatsapp_access_token: env.META_ACCESS_TOKEN,
  });

  console.log(`Default tenant #${tenant.id} configured from environment.`);
}
