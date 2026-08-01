import type { FastifyRequest, FastifyReply } from 'fastify';
import { env } from '../../config/env';
import { metaWebhookVerifyQuerySchema, metaWebhookPayloadSchema } from './webhooks.types';
import { isValidMetaSignature, extractIncomingMessage } from './webhooks.service';
import { processIncomingMessage } from '../conversations/conversations.service';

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
  if (extracted) {
    processIncomingMessage(extracted.phoneNumber, extracted.messageType, extracted.messageContent).catch((err) => {
      request.log.error(err);
    });
  }

  reply.code(200).send();
}
