import { isOpenAiConfigured } from '../../../config/env';
import { chatCompletionJson } from './openai.client';
import { buildGuardrailPreamble } from './prompt-guardrails';
import type { OpenAiChatMessage, ReservationExtraction } from './openai.types';
import type { ReservationDraft } from '../../conversations/conversations.types';

function formatNowForPrompt(now: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat('es-ES', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return dtf.format(now);
}

function buildPrompt(message: string, draft: ReservationDraft, now: Date, timeZone: string, restaurantName: string): OpenAiChatMessage[] {
  const knownFields = {
    reserved_at: draft.reserved_at ?? null,
    party_size: draft.party_size ?? null,
    customer_name: draft.customer_name ?? null,
    special_requests: draft.special_requests ?? null,
  };

  const systemPrompt = `${buildGuardrailPreamble(restaurantName)}

Extraes datos de una reserva de restaurante a partir de mensajes de WhatsApp en espanol.

Ahora mismo es: ${formatNowForPrompt(now, timeZone)} (zona horaria ${timeZone}).

Datos ya conocidos de esta reserva (no los repitas ni los inventes de nuevo si el mensaje nuevo no los menciona):
${JSON.stringify(knownFields)}

Del mensaje nuevo del cliente, extrae SOLO lo que ese mensaje aporte o corrija. Responde UNICAMENTE un JSON con esta forma exacta, sin texto adicional:
{
  "reserved_at": string ISO 8601 en UTC (ej "2026-08-10T20:00:00.000Z") o null,
  "party_size": numero entero entre 1 y 20 o null,
  "customer_name": string o null,
  "special_requests": string corto o null (pedidos especiales: ubicacion de mesa, alergias, sillas de bebe, celebraciones, etc. NUNCA la fecha, cantidad de personas o el nombre)
}

Si el mensaje no aporta un campo, pon null en ese campo. Si el cliente corrige un dato ya conocido, refleja el valor nuevo.`;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: message },
  ];
}

function toPartySize(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === 'string' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  return rounded >= 1 && rounded <= 20 ? rounded : null;
}

function toIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function toText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function normalize(raw: unknown): ReservationExtraction {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    reserved_at: toIsoDate(obj.reserved_at),
    party_size: toPartySize(obj.party_size),
    customer_name: toText(obj.customer_name, 80),
    special_requests: toText(obj.special_requests, 300),
  };
}

// Nunca lanza: si OpenAI no esta configurado, tarda demasiado o devuelve algo
// invalido, el llamador cae al parser por regex de un solo campo. Un error
// aqui no debe tumbar el mensaje del cliente.
export async function extractReservationInfo(
  message: string,
  draft: ReservationDraft,
  now: Date,
  timeZone: string,
  restaurantName: string,
  deadline?: number,
): Promise<ReservationExtraction | null> {
  if (!isOpenAiConfigured()) {
    return null;
  }

  try {
    const content = await chatCompletionJson(buildPrompt(message, draft, now, timeZone, restaurantName), deadline);
    if (content === null) return null;
    const parsed = JSON.parse(content);
    return normalize(parsed);
  } catch (error) {
    console.error('OpenAI reservation extraction error:', error instanceof Error ? error.message : error);
    return null;
  }
}
