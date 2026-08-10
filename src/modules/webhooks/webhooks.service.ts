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

export function extractIncomingMessage(payload: MetaWebhookPayload): ExtractedIncomingMessage | null {
  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      const messages = change.value.messages;
      if (messages && messages.length > 0) {
        const message = messages[0];
        return {
          phoneNumber: message.from,
          phoneNumberId: change.value.metadata?.phone_number_id ?? null,
          messageId: message.id,
          messageType: message.type,
          messageContent:
            message.text?.body ?? message.interactive?.list_reply?.title ?? message.interactive?.button_reply?.title ?? '',
        };
      }
    }
  }

  return null;
}
