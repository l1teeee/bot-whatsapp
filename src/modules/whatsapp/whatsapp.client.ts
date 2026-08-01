import axios from 'axios';
import { env } from '../../config/env';
import type { WhatsAppTextMessagePayload, WhatsAppInteractiveListPayload } from './whatsapp.types';
import type { MenuItem } from '../menu/menu.types';

const BASE_URL = `https://graph.facebook.com/v18.0/${env.PHONE_NUMBER_ID}/messages`;

function getHeaders(): Record<string, string> {
  return {
    Authorization: `Bearer ${env.META_ACCESS_TOKEN}`,
    'Content-Type': 'application/json',
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendTextMessage(phoneNumber: string, message: string): Promise<void> {
  const payload: WhatsAppTextMessagePayload = {
    messaging_product: 'whatsapp',
    to: phoneNumber,
    type: 'text',
    text: { body: message },
  };

  const delays = [500, 1000, 2000];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await axios.post(BASE_URL, payload, { headers: getHeaders() });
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

export async function sendListMessage(phoneNumber: string, items: MenuItem[]): Promise<void> {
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
      await axios.post(BASE_URL, payload, { headers: getHeaders() });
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
