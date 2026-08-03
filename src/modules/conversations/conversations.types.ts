import type { MenuItem } from '../menu/menu.types';
import type { ParsedItem } from '../../shared/utils/order-parser';

export enum ConversationState {
  INITIAL = 0,
  MENU_SENT = 1,
  TAKING_ORDER = 2,
  CONFIRMING = 3,
  ORDER_PLACED = 4,
}

export interface Conversation {
  id: number;
  tenant_id: number;
  phone_number: string;
  state: ConversationState;
  last_message: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface UpsertConversationInput {
  phone_number: string;
  state: ConversationState;
  last_message: string;
}

export interface ConversationContext {
  conversation: Conversation;
  menuItems: MenuItem[];
  pendingOrder: ParsedItem[] | null;
  restaurantName: string;
  menuLink: string | null;
}

export type SideEffect =
  | { type: 'UPSERT_USER'; phoneNumber: string }
  | { type: 'SEND_TEXT'; phoneNumber: string; message: string }
  | { type: 'SEND_MENU'; phoneNumber: string; items: MenuItem[] }
  | { type: 'CREATE_ORDER'; phoneNumber: string; items: ParsedItem[] };

export interface StateMachineResult {
  newState: ConversationState;
  responseMessage: string;
  sideEffects: SideEffect[];
  pendingOrder: ParsedItem[] | null;
}
