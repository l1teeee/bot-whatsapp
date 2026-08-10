import type { FastifyRequest, FastifyReply } from 'fastify';
import { env } from '../../config/env';
import { metaWebhookVerifyQuerySchema, metaWebhookPayloadSchema } from './webhooks.types';
import { isValidMetaSignature, extractIncomingMessage } from './webhooks.service';
import { tryClaimMessage, countRecentMessages } from './webhooks.repository';
import { processIncomingMessage } from '../conversations/conversations.service';
import { findTenantByPhoneNumberId } from '../tenants/tenants.repository';

// Cada mensaje puede disparar 1-2 llamadas pagas a OpenAI ahora. Sin esto, un
// flood (reintentos de Meta o un cliente insistente) no tenia limite de costo.
const THROTTLE_MAX_MESSAGES = 10;
const THROTTLE_WINDOW_MS = 60_000;

export async function verify(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const parsed = metaWebhookVerifyQuerySchema.safeParse(request.query);

  if (!parsed.success || parsed.data['hub.mode'] !== 'subscribe' || parsed.data['hub.verify_token'] !== env.VERIFY_TOKEN) {
    reply.code(403).send('Forbidden');
    return;
  }

  reply.type('text/plain').code(200).send(parsed.data['hub.challenge']);
}

export async function receive(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const signatureHeader = request.headers['x-hub-signature-256'] as string | undefined;

  if (!isValidMetaSignature(request.rawBody, signatureHeader, env.META_APP_SECRET)) {
    reply.code(403).send();
    return;
  }

  const parsed = metaWebhookPayloadSchema.safeParse(request.body);

  if (!parsed.success) {
    request.log.warn({ error: parsed.error }, 'Invalid webhook payload');
    reply.code(200).send();
    return;
  }

  const extracted = extractIncomingMessage(parsed.data);
  if (extracted && extracted.phoneNumberId) {
    const tenant = await findTenantByPhoneNumberId(extracted.phoneNumberId);
    if (tenant) {
      // Idempotencia primero: un reintento de Meta del mismo message_id no
      // debe volver a disparar el pipeline, que ahora puede costar plata.
      const isNewMessage = await tryClaimMessage(tenant.id, extracted.phoneNumber, extracted.messageId);
      if (isNewMessage) {
        const recentCount = await countRecentMessages(tenant.id, extracted.phoneNumber, THROTTLE_WINDOW_MS);
        if (recentCount <= THROTTLE_MAX_MESSAGES) {
          processIncomingMessage(tenant, extracted.phoneNumber, extracted.messageType, extracted.messageContent).catch((err) => {
            request.log.error(err);
          });
        } else {
          request.log.warn({ phoneNumber: extracted.phoneNumber }, 'Webhook message throttled');
        }
      }
    } else {
      request.log.warn({ phoneNumberId: extracted.phoneNumberId }, 'Tenant not found for phone_number_id');
    }
  } else if (extracted) {
    request.log.warn({ extracted }, 'Missing phoneNumberId in webhook message');
  }

  reply.code(200).send();
}
