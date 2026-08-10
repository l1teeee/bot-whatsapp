import type { MenuItem } from '../menu/menu.types';
import type { ParsedItem } from '../../shared/utils/order-parser';

export enum ConversationState {
  INITIAL = 0,
  MENU_SENT = 1,
  TAKING_ORDER = 2,
  CONFIRMING = 3,
  ORDER_PLACED = 4,
  RESERVATION_DATE = 5,
  RESERVATION_PARTY = 6,
  RESERVATION_NAME = 7,
  RESERVATION_CONFIRM = 8,
  RESERVATION_PLACED = 9,
}

export interface ReservationDraft {
  reserved_at?: string;
  party_size?: number;
  customer_name?: string;
  special_requests?: string;
}

export interface OrderDraftItem {
  menu_item_id: number;
  quantity: number;
}

// Sin name/unit_price a proposito: se resuelve siempre contra menuItems
// fresco de ese turno (resolveOrderDraft en order-parser.ts), nunca se cachea
// un precio en la conversacion. Asi un cambio de precio/disponibilidad a
// mitad de charla se detecta en vez de arrastrarse en silencio.
export interface OrderDraft {
  items: OrderDraftItem[];
  notes?: string;
}

export interface Conversation {
  id: number;
  tenant_id: number;
  phone_number: string;
  state: ConversationState;
  last_message: string | null;
  reservation_draft: ReservationDraft | null;
  order_draft: OrderDraft | null;
  created_at: Date;
  updated_at: Date;
}

export interface UpsertConversationInput {
  phone_number: string;
  state: ConversationState;
  last_message: string;
  reservation_draft?: ReservationDraft | null;
  order_draft?: OrderDraft | null;
}

export interface ConversationContext {
  conversation: Conversation;
  menuItems: MenuItem[];
  pendingOrder: ParsedItem[] | null;
  reservationDraft: ReservationDraft | null;
  orderDraft: OrderDraft | null;
  restaurantName: string;
  menuLink: string | null;
  tenantTimeZone: string;
  now: Date;
}

export type SideEffect =
  | { type: 'UPSERT_USER'; phoneNumber: string }
  | { type: 'SEND_TEXT'; phoneNumber: string; message: string }
  | { type: 'SEND_MENU'; phoneNumber: string; items: MenuItem[] }
  | { type: 'CREATE_ORDER'; phoneNumber: string; items: OrderDraftItem[]; notes?: string }
  | { type: 'CREATE_RESERVATION'; phoneNumber: string; draft: ReservationDraft }
  | { type: 'NOTIFY_STAFF'; customerPhone: string; message: string };

export interface StateMachineResult {
  newState: ConversationState;
  responseMessage: string;
  sideEffects: SideEffect[];
  pendingOrder: ParsedItem[] | null;
  reservationDraft: ReservationDraft | null;
  orderDraft: OrderDraft | null;
}
