import { findTenantById } from '../tenants/tenants.repository';
import { sendTextMessage } from '../whatsapp/whatsapp.client';
import {
  findConversationsNeedingAutoClose,
  findConversationsNeedingNudge,
  markNudgeSent,
  resetConversationToInitial,
} from './conversations.repository';

// Cuanto tiempo sin mensajes del cliente antes de preguntar "seguis ahi?", y
// cuanto mas despues de ese aviso antes de cerrar el flujo solo. Numeros
// bajos a proposito: un cliente a mitad de un pedido o reserva no deberia
// quedar esperando mucho antes de que el bot vuelva a hablarle.
const NUDGE_AFTER_MINUTES = 2;
const AUTO_CLOSE_AFTER_NUDGE_MINUTES = 5;

const NUDGE_MESSAGE = 'Seguis ahi? Si necesitas mas tiempo no hay problema, cuando quieras continuar seguimos donde quedamos.';

// Corre periodicamente desde server.ts. Nunca lanza: un tenant sin
// credenciales de WhatsApp configuradas simplemente no manda nada para esa
// conversacion (mismo patron que runSideEffects en conversations.service.ts).
export async function runInactivityCheck(): Promise<void> {
  try {
    const toNudge = await findConversationsNeedingNudge(NUDGE_AFTER_MINUTES);
    for (const conversation of toNudge) {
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

    const toClose = await findConversationsNeedingAutoClose(AUTO_CLOSE_AFTER_NUDGE_MINUTES);
    for (const conversation of toClose) {
      await resetConversationToInitial(conversation.id);
    }
  } catch (err) {
    console.error('Inactivity check failed:', err instanceof Error ? err.message : err);
  }
}
