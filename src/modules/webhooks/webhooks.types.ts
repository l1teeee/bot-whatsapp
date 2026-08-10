import { z } from 'zod';

export const metaWebhookVerifyQuerySchema = z.object({
  'hub.mode': z.string(),
  'hub.verify_token': z.string(),
  'hub.challenge': z.string(),
});

export type MetaWebhookVerifyQuery = z.infer<typeof metaWebhookVerifyQuerySchema>;

const metaMessageSchema = z.object({
  from: z.string(),
  id: z.string(),
  timestamp: z.string(),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  interactive: z
    .object({
      type: z.string(),
      list_reply: z.object({ id: z.string(), title: z.string() }).optional(),
      button_reply: z.object({ id: z.string(), title: z.string() }).optional(),
    })
    .optional(),
});

const metaChangeValueSchema = z.object({
  messaging_product: z.string(),
  metadata: z
    .object({
      display_phone_number: z.string().optional(),
      phone_number_id: z.string().optional(),
    })
    .optional(),
  contacts: z.array(z.object({ wa_id: z.string() })).optional(),
  messages: z.array(metaMessageSchema).optional(),
});

const metaChangeSchema = z.object({
  value: metaChangeValueSchema,
  field: z.string(),
});

const metaEntrySchema = z.object({
  id: z.string(),
  changes: z.array(metaChangeSchema),
});

export const metaWebhookPayloadSchema = z.object({
  object: z.string(),
  entry: z.array(metaEntrySchema),
});

export type MetaWebhookPayload = z.infer<typeof metaWebhookPayloadSchema>;
export type MetaMessage = z.infer<typeof metaMessageSchema>;

export interface ExtractedIncomingMessage {
  phoneNumber: string;
  phoneNumberId: string | null;
  messageId: string;
  messageType: string;
  messageContent: string;
  interactiveListItemId: string | null;
}
