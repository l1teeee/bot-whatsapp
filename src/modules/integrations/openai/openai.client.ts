import axios, { AxiosError } from 'axios';
import { env } from '../../../config/env';
import type { OpenAiChatMessage } from './openai.types';

const OPENAI_API = 'https://api.openai.com/v1/chat/completions';
// Antes 6000ms sin reintento. En INITIAL se encadenan routeConversationIntent
// + extractOrderInfo = hasta 12s de silencio con un solo timeout largo, y
// mientras tanto Meta reintenta el webhook. Bajamos el timeout por request y
// sumamos UN reintento inmediato solo para fallas transitorias (ver
// isRetryableError) -- asi el peor caso sigue acotado en vez de duplicar el
// timeout viejo.
const REQUEST_TIMEOUT_MS = 4000;

interface ChatCompletionResponse {
  choices: { message: { content: string } }[];
}

// Solo problemas de red/timeout o el servidor de OpenAI (429/5xx) ameritan un
// reintento: son fallas transitorias que un segundo intento puede resolver.
// Un 400/401/403 es un problema de configuracion o del payload -- reintentar
// no lo arregla y solo cuesta plata y tiempo del turno.
function isRetryableError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const axiosError = error as AxiosError;
  if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET'].includes(axiosError.code ?? '')) return true;
  const status = axiosError.response?.status;
  return status === 429 || (status !== undefined && status >= 500);
}

async function requestChatCompletion(messages: OpenAiChatMessage[]): Promise<ChatCompletionResponse> {
  const response = await axios.post<ChatCompletionResponse>(
    OPENAI_API,
    {
      model: env.OPENAI_MODEL,
      messages,
      response_format: { type: 'json_object' },
      temperature: 0,
    },
    {
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      timeout: REQUEST_TIMEOUT_MS,
    }
  );
  return response.data;
}

// Presupuesto de tiempo por turno: `deadline` es un epoch ms opcional que
// calcula processMessage una sola vez al inicio del turno. Si ya se paso, se
// salta la llamada entera y se devuelve null -- mismo comportamiento que
// cuando OpenAI no esta configurado, asi el caller no necesita distinguir los
// dos casos. Los callers que no pasan deadline se comportan como siempre.
export function isPastDeadline(deadline?: number): boolean {
  return deadline !== undefined && Date.now() >= deadline;
}

// Sin SDK oficial: una sola llamada HTTP no lo justifica y evita otra
// dependencia. Mismo patron que google.calendar.ts (axios crudo).
export async function chatCompletionJson(messages: OpenAiChatMessage[], deadline?: number): Promise<string | null> {
  if (isPastDeadline(deadline)) {
    return null;
  }

  let data: ChatCompletionResponse;
  try {
    data = await requestChatCompletion(messages);
  } catch (error) {
    if (!isRetryableError(error)) throw error;
    data = await requestChatCompletion(messages);
  }

  const content = data.choices[0]?.message.content;
  if (!content) {
    throw new Error('OpenAI response had no content');
  }

  return content;
}
