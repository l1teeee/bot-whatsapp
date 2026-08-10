export interface ReservationExtraction {
  reserved_at: string | null;
  party_size: number | null;
  customer_name: string | null;
  special_requests: string | null;
}

export interface OrderExtractionItem {
  // Sugerencia del modelo, nunca se confia a ciegas: resolveOrderDraft en
  // order-parser.ts revalida contra el menu real antes de que exista la
  // posibilidad de escribir nada. Si es null o no matchea, se usa name_hint
  // para intentar el mismo fuzzy-match que ya usa el parser por regex.
  menu_item_id: number | null;
  name_hint: string;
  quantity: number;
}

export interface OrderExtraction {
  add_or_update_items: OrderExtractionItem[];
  remove_items: { menu_item_id: number | null; name_hint: string }[];
  notes: string | null;
  clear_all: boolean;
  switch_intent: 'reservation' | null;
  off_flow_reply: string | null;
}

// Whitelist real: cualquier valor fuera de estos 6 se normaliza a 'unclear'
// antes de que state-machine.ts lo vea, asi que el codigo nunca tiene una
// rama para nada que no este en esta lista.
export type ConversationIntent = 'order' | 'reservation' | 'faq' | 'smalltalk' | 'off_topic' | 'unclear';

export interface IntentRouterResult {
  intent: ConversationIntent;
  // Solo se usa para 'faq'/'smalltalk'. Para 'off_topic' el llamador ignora
  // este texto por completo y usa siempre una respuesta fija.
  reply_text: string | null;
}

export interface OpenAiChatMessage {
  role: 'system' | 'user';
  content: string;
}
