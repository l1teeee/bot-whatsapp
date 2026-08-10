import axios from 'axios';
import { env } from '../../../config/env';
import type { OpenAiChatMessage } from './openai.types';

const OPENAI_API = 'https://api.openai.com/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 6000;

interface ChatCompletionResponse {
  choices: { message: { content: string } }[];
}

// Sin SDK oficial: una sola llamada HTTP no lo justifica y evita otra
// dependencia. Mismo patron que google.calendar.ts (axios crudo).
export async function chatCompletionJson(messages: OpenAiChatMessage[]): Promise<string> {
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

  const content = response.data.choices[0]?.message.content;
  if (!content) {
    throw new Error('OpenAI response had no content');
  }

  return content;
}
