import axios from 'axios';
import type { WhatsAppTextMessagePayload, WhatsAppInteractiveListPayload } from './whatsapp.types';
import type { MenuItem } from '../menu/menu.types';

export interface WhatsAppCredentials {
  phoneNumberId: string;
  accessToken: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendTextMessage(
  creds: WhatsAppCredentials,
  phoneNumber: string,
  message: string,
): Promise<void> {
  const baseUrl = `https://graph.facebook.com/v18.0/${creds.phoneNumberId}/messages`;
  const headers = {
    Authorization: `Bearer ${creds.accessToken}`,
    'Content-Type': 'application/json',
  };

  const payload: WhatsAppTextMessagePayload = {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'text',
    text: { body: message },
  };

  const delays = [500, 1000, 2000];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await axios.post(baseUrl, payload, { headers });
      return;
    } catch (err) {
      if (attempt === 2) {
        const errorMsg = axios.isAxiosError(err)
          ? `${err.response?.status} ${err.response?.statusText}: ${JSON.stringify(err.response?.data)}`
          : err instanceof Error
            ? err.message
            : 'Unknown error';
        console.error(`Failed to send WhatsApp text message to ${phoneNumber}: ${errorMsg}`);
        return;
      }
      await sleep(delays[attempt]);
    }
  }
}

export async function sendListMessage(
  creds: WhatsAppCredentials,
  phoneNumber: string,
  items: MenuItem[],
): Promise<void> {
  const baseUrl = `https://graph.facebook.com/v18.0/${creds.phoneNumberId}/messages`;
  const headers = {
    Authorization: `Bearer ${creds.accessToken}`,
    'Content-Type': 'application/json',
  };

  const truncatedItems = items.slice(0, 10);

  const rows = truncatedItems.map((item) => ({
    id: item.id.toString(),
    title: item.name,
    description:
      item.description && item.description.length > 72
        ? item.description.slice(0, 72)
        : item.description || undefined,
  }));

  const payload: WhatsAppInteractiveListPayload = {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: 'Elige un producto de nuestro menu' },
      action: {
        button: 'Ver menu',
        sections: [
          {
            title: 'Menu',
            rows,
          },
        ],
      },
    },
  };

  const delays = [500, 1000, 2000];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await axios.post(baseUrl, payload, { headers });
      return;
    } catch (err) {
      if (attempt === 2) {
        const errorMsg = axios.isAxiosError(err)
          ? `${err.response?.status} ${err.response?.statusText}: ${JSON.stringify(err.response?.data)}`
          : err instanceof Error
            ? err.message
            : 'Unknown error';
        console.error(`Failed to send WhatsApp list message to ${phoneNumber}: ${errorMsg}`);
        return;
      }
      await sleep(delays[attempt]);
    }
  }
}
