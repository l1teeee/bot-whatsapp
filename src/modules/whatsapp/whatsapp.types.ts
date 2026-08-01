import type { MenuItem } from '../menu/menu.types';

export interface WhatsAppTextMessagePayload {
  messaging_product: 'whatsapp';
  to: string;
  type: 'text';
  text: { body: string };
}

export interface WhatsAppInteractiveListPayload {
  messaging_product: 'whatsapp';
  to: string;
  type: 'interactive';
  interactive: {
    type: 'list';
    body: { text: string };
    action: {
      button: string;
      sections: Array<{
        title: string;
        rows: Array<{ id: string; title: string; description?: string }>;
      }>;
    };
  };
}

export interface WhatsAppClient {
  sendTextMessage(phoneNumber: string, message: string): Promise<void>;
  sendListMessage(phoneNumber: string, items: MenuItem[]): Promise<void>;
}
