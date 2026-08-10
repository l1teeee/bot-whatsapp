import crypto from 'crypto';
import type { MetaWebhookPayload, ExtractedIncomingMessage } from './webhooks.types';

export function isValidMetaSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (signatureHeader === undefined) {
    return false;
  }

  const [scheme, signature] = signatureHeader.split('=');
  if (scheme !== 'sha256' || !signature) {
    return false;
  }

  const hash = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const hashBuffer = Buffer.from(hash);
  const signatureBuffer = Buffer.from(signature);

  if (hashBuffer.length !== signatureBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(hashBuffer, signatureBuffer);
}

export function extractIncomingMessages(payload: MetaWebhookPayload): ExtractedIncomingMessage[] {
  const extracted: ExtractedIncomingMessage[] = [];

  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      const messages = change.value.messages;
      for (const message of messages ?? []) {
        extracted.push({
          phoneNumber: message.from,
          phoneNumberId: change.value.metadata?.phone_number_id ?? null,
          messageId: message.id,
          messageType: message.type,
          messageContent:
            message.text?.body ?? message.interactive?.list_reply?.title ?? message.interactive?.button_reply?.title ?? '',
          interactiveListItemId: message.interactive?.list_reply?.id ?? null,
        });
      }
    }
  }

  return extracted;
}

// Mantiene el contrato anterior para consumidores que solo necesitan el
// primer mensaje, pero el controller usa la variante plural para no perder
// mensajes cuando Meta agrupa varios en una sola entrega.
export function extractIncomingMessage(payload: MetaWebhookPayload): ExtractedIncomingMessage | null {
  return extractIncomingMessages(payload)[0] ?? null;
}
