import type { FastifyRequest, FastifyReply } from 'fastify';
import { env } from '../../config/env';
import { metaWebhookVerifyQuerySchema, metaWebhookPayloadSchema } from './webhooks.types';
import { isValidMetaSignature, extractIncomingMessages } from './webhooks.service';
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

  const extractedMessages = extractIncomingMessages(parsed.data);
  const tenantCache = new Map<string, Awaited<ReturnType<typeof findTenantByPhoneNumberId>> | null>();
  const work: Array<{
    tenant: NonNullable<Awaited<ReturnType<typeof findTenantByPhoneNumberId>>>;
    phoneNumber: string;
    messageType: string;
    messageContent: string;
    interactiveListItemId: string | null;
  }> = [];

  for (const extracted of extractedMessages) {
    if (!extracted.phoneNumberId) {
      request.log.warn({ extracted }, 'Missing phoneNumberId in webhook message');
      continue;
    }

    let tenant = tenantCache.get(extracted.phoneNumberId);
    if (tenant === undefined) {
      tenant = await findTenantByPhoneNumberId(extracted.phoneNumberId);
      tenantCache.set(extracted.phoneNumberId, tenant);
    }

    if (!tenant) {
      request.log.warn({ phoneNumberId: extracted.phoneNumberId }, 'Tenant not found for phone_number_id');
      continue;
    }

    // Idempotencia primero: un reintento de Meta del mismo message_id no
    // debe volver a disparar el pipeline, que ahora puede costar plata.
    const isNewMessage = await tryClaimMessage(tenant.id, extracted.phoneNumber, extracted.messageId);
    if (!isNewMessage) continue;

    const recentCount = await countRecentMessages(tenant.id, extracted.phoneNumber, THROTTLE_WINDOW_MS);
    if (recentCount <= THROTTLE_MAX_MESSAGES) {
      work.push({
        tenant,
        phoneNumber: extracted.phoneNumber,
        messageType: extracted.messageType,
        messageContent: extracted.messageContent,
        interactiveListItemId: extracted.interactiveListItemId,
      });
    } else {
      request.log.warn({ phoneNumber: extracted.phoneNumber }, 'Webhook message throttled');
    }
  }

  // La respuesta 200 a Meta no espera a la IA ni a Graph API. La cola por
  // telefono dentro de conversations.service conserva el orden de los turnos.
  for (const item of work) {
    processIncomingMessage(item.tenant, item.phoneNumber, item.messageType, item.messageContent, item.interactiveListItemId).catch((err) => {
      request.log.error(err);
    });
  }

  reply.code(200).send();
}
