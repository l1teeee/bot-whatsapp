import { findTenantById } from '../tenants/tenants.repository';
import { sendTextMessage } from '../whatsapp/whatsapp.client';
import {
  findConversationsNeedingAutoClose,
  findConversationsNeedingNudge,
  markNudgeSent,
  resetConversationToInitial,
} from './conversations.repository';
import type { Conversation } from './conversations.types';

// Cuanto tiempo sin mensajes del cliente antes de preguntar "seguis ahi?", y
// cuanto mas despues de ese aviso antes de cerrar el flujo solo. Antes eran
// 2 y 5 minutos: a los 2 minutos el nudge le llegaba al cliente mientras
// todavia estaba escribiendo (pensando el pedido, buscando el nombre de un
// plato), y se veia como un mensaje repetido o duplicado del bot. 6 y 15 dan
// margen real antes de asumir que se fue sin cortar el seguimiento por mucho
// tiempo.
const NUDGE_AFTER_MINUTES = 6;
const AUTO_CLOSE_AFTER_NUDGE_MINUTES = 15;

const NUDGE_MESSAGE = '¿Seguís por ahí? 😊 Si necesitás más tiempo, no hay problema. Cuando quieras, continuamos desde donde quedamos.';

// Cuantas conversaciones se procesan en paralelo por tick. Un for-of secuencial
// tardaria segundos por conversacion (query de tenant + request HTTP a Meta con
// reintentos) y con muchas conversaciones activas a la vez el tick de 30s se
// atrasaria. Un lote moderado evita eso sin mandar 100 requests simultaneos a
// la API de Meta ni saturar el pool de la base (max 10 conexiones, compartido
// con el resto del backend).
const CONCURRENCY = 10;

async function processInBatches<T>(items: T[], handler: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    await Promise.all(batch.map(handler));
  }
}

async function sendNudge(conversation: Conversation): Promise<void> {
  const tenant = await findTenantById(conversation.tenant_id);
  if (tenant?.whatsapp_phone_number_id && tenant.whatsapp_access_token) {
    await sendTextMessage(
      { phoneNumberId: tenant.whatsapp_phone_number_id, accessToken: tenant.whatsapp_access_token },
      conversation.phone_number,
      NUDGE_MESSAGE,
    );
  }
  await markNudgeSent(conversation.id);
}

// Corre periodicamente desde server.ts. Nunca lanza: un tenant sin
// credenciales de WhatsApp configuradas simplemente no manda nada para esa
// conversacion (mismo patron que runSideEffects en conversations.service.ts).
// Un fallo en una conversacion individual (ej: Meta caido para ese tenant) no
// debe frenar el resto del lote -- se aisla por conversacion, no por tick.
export async function runInactivityCheck(): Promise<void> {
  try {
    const toNudge = await findConversationsNeedingNudge(NUDGE_AFTER_MINUTES);
    await processInBatches(toNudge, async (conversation) => {
      try {
        await sendNudge(conversation);
      } catch (err) {
        console.error(`Inactivity nudge failed for conversation ${conversation.id}:`, err instanceof Error ? err.message : err);
      }
    });

    const toClose = await findConversationsNeedingAutoClose(AUTO_CLOSE_AFTER_NUDGE_MINUTES);
    await processInBatches(toClose, async (conversation) => {
      try {
        await resetConversationToInitial(conversation.id);
      } catch (err) {
        console.error(`Auto-close failed for conversation ${conversation.id}:`, err instanceof Error ? err.message : err);
      }
    });
  } catch (err) {
    console.error('Inactivity check failed:', err instanceof Error ? err.message : err);
  }
}
