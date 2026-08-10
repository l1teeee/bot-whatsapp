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
  if (items.length === 0) {
    return;
  }

  const baseUrl = `https://graph.facebook.com/v18.0/${creds.phoneNumberId}/messages`;
  const headers = {
    Authorization: `Bearer ${creds.accessToken}`,
    'Content-Type': 'application/json',
  };

  // WhatsApp admite como maximo 10 filas por lista. Antes se cortaba en
  // silencio y los productos restantes eran invisibles si no habia MENU_LINK.
  // Varias listas mantienen todas las opciones accesibles.
  const chunks: MenuItem[][] = [];
  for (let index = 0; index < items.length; index += 10) {
    chunks.push(items.slice(index, index + 10));
  }

  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const chunk = chunks[chunkIndex]!;
    const rows = chunk.map((item) => ({
      id: item.id.toString(),
      title: item.name.slice(0, 24),
      description:
        item.description && item.description.length > 72
          ? item.description.slice(0, 72)
          : item.description || undefined,
    }));

    const partLabel = chunks.length > 1 ? ` (parte ${chunkIndex + 1}/${chunks.length})` : '';
    const payload: WhatsAppInteractiveListPayload = {
      messaging_product: 'whatsapp',
      to: phoneNumber,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: `Mirá lo que tenemos disponible 🍽️${partLabel}` },
        action: {
          button: 'Ver menú',
          sections: [
            {
              title: 'Menú',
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
        break;
      } catch (err) {
        if (attempt === 2) {
          const errorMsg = axios.isAxiosError(err)
            ? `${err.response?.status} ${err.response?.statusText}: ${JSON.stringify(err.response?.data)}`
            : err instanceof Error
              ? err.message
              : 'Unknown error';
          console.error(`Failed to send WhatsApp list message to ${phoneNumber}: ${errorMsg}`);
          break;
        }
        await sleep(delays[attempt]);
      }
    }
  }
}
