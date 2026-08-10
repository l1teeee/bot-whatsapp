import './test-env-setup';

import { describe, expect, it } from 'vitest';
import { extractIncomingMessages } from '../../src/modules/webhooks/webhooks.service';
import type { MetaWebhookPayload } from '../../src/modules/webhooks/webhooks.types';

describe('extractIncomingMessages', () => {
  it('conserva todos los mensajes de una entrega y lee respuestas interactivas', () => {
    const payload: MetaWebhookPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'entry-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: 'phone-id-1' },
                messages: [
                  {
                    from: '+50370000000',
                    id: 'wamid-text',
                    timestamp: '1720000000',
                    type: 'text',
                    text: { body: 'Hola' },
                  },
                  {
                    from: '+50370000000',
                    id: 'wamid-interactive',
                    timestamp: '1720000001',
                    type: 'interactive',
                    interactive: {
                      type: 'list_reply',
                      list_reply: { id: 'menu-1', title: '2 hamburguesas' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    expect(extractIncomingMessages(payload)).toEqual([
      {
        phoneNumber: '+50370000000',
        phoneNumberId: 'phone-id-1',
        messageId: 'wamid-text',
        messageType: 'text',
        messageContent: 'Hola',
        interactiveListItemId: null,
      },
      {
        phoneNumber: '+50370000000',
        phoneNumberId: 'phone-id-1',
        messageId: 'wamid-interactive',
        messageType: 'interactive',
        messageContent: '2 hamburguesas',
        interactiveListItemId: 'menu-1',
      },
    ]);
  });

  it('devuelve una lista vacia para entregas sin mensajes', () => {
    const payload: MetaWebhookPayload = {
      object: 'whatsapp_business_account',
      entry: [{ id: 'entry-1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages: [] } }] }],
    };

    expect(extractIncomingMessages(payload)).toEqual([]);
  });
});
