import type { MenuItem } from '../menu/menu.types';
import type { ParsedItem } from '../../shared/utils/order-parser';
import type { Order, OrderItem } from '../orders/orders.types';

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
  SWITCH_CONFIRM = 10,
}

// Que estaba haciendo el cliente antes de que se detectara una intencion
// distinta a mitad de flujo (reserva o pedido en curso).
export type SwitchFlowKind = 'reservation' | 'order';

// fromState es el estado exacto al que volver si el cliente dice "no" (ej:
// RESERVATION_PARTY, no solo "estaba reservando") -- asi se retoma la misma
// pregunta pendiente en vez de reiniciar el flujo. originalMessage es lo que
// disparo la deteccion: si el cliente confirma el cambio, se reprocesa ese
// mismo mensaje desde INITIAL en vez de perderlo.
export interface PendingSwitch {
  kind: SwitchFlowKind;
  fromState: ConversationState;
  originalMessage: string;
}

// Una pregunta de aclaracion no es un cambio de flujo: el cliente sigue en el
// mismo pedido/reserva, pero el bot espera una respuesta concreta. Se guarda
// en DB para que un "si", un numero o un nombre escrito con error se resuelva
// contra la pregunta anterior aun si el proceso se reinicia entre mensajes.
export type PendingClarification =
  | {
      kind: 'product_alternative';
      fromState: ConversationState;
      scope: 'new_order' | 'existing_order';
      requestedMessage: string;
      quantity: number;
      alternatives: { menu_item_id: number; name: string }[];
      attempts: number;
    }
  | {
      kind: 'intent';
      fromState: ConversationState;
      requestedMessage: string;
      attempts: number;
    }
  | {
      // El cliente ya tiene una orden pending y pidió modificarla, pero aún
      // no dijo qué producto, cantidad o nota cambiar. Un "sí" posterior
      // debe continuar esta pregunta, no caer en INITIAL.
      kind: 'order_update';
      fromState: ConversationState;
      requestedMessage: string;
      attempts: number;
    };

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
  pending_switch: PendingSwitch | null;
  pending_clarification?: PendingClarification | null;
  // Turnos seguidos donde el bot no entendio al cliente. Ver unrecognizedFallback
  // en state-machine.ts para la escalada y migrations/014_unrecognized_streak.sql.
  unrecognized_streak?: number;
  nudge_sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

// Estados que cuentan como "flujo en curso" para el aviso de inactividad: si
// el cliente esta en cualquiera de estos y se queda callado, se le pregunta
// si sigue ahi. ORDER_PLACED tambien se incluye mientras su ultimo pedido
// siga pendiente o en preparacion; el seguimiento no termina al confirmar el
// pedido, sino cuando el equipo lo marca como completado o cancelado.
export const ACTIVE_FLOW_STATES: readonly ConversationState[] = [
  ConversationState.MENU_SENT,
  ConversationState.TAKING_ORDER,
  ConversationState.CONFIRMING,
  ConversationState.ORDER_PLACED,
  ConversationState.RESERVATION_DATE,
  ConversationState.RESERVATION_PARTY,
  ConversationState.RESERVATION_NAME,
  ConversationState.RESERVATION_CONFIRM,
  ConversationState.SWITCH_CONFIRM,
];

export interface UpsertConversationInput {
  phone_number: string;
  state: ConversationState;
  last_message: string;
  reservation_draft?: ReservationDraft | null;
  order_draft?: OrderDraft | null;
  pending_switch?: PendingSwitch | null;
  pending_clarification?: PendingClarification | null;
  unrecognized_streak?: number;
}

export interface ConversationContext {
  conversation: Conversation;
  menuItems: MenuItem[];
  pendingOrder: ParsedItem[] | null;
  reservationDraft: ReservationDraft | null;
  orderDraft: OrderDraft | null;
  pendingSwitch: PendingSwitch | null;
  pendingClarification?: PendingClarification | null;
  // Turnos seguidos sin entender al cliente hasta este mensaje (antes de
  // procesarlo). unrecognizedFallback lo usa para decidir el nivel de
  // escalada; los helpers que arman resultados lo resetean a 0 por defecto.
  unrecognizedStreak?: number;
  restaurantName: string;
  menuLink: string | null;
  tenantTimeZone: string;
  // Ultimo pedido persistido del cliente. Se carga fresco en cada mensaje
  // para que el bot nunca decida editar con un estado obsoleto.
  latestOrder?: Order | null;
  // Se usa para no prometer que se avisó al equipo cuando el tenant todavía
  // no configuró un número de notificaciones.
  staffNotificationAvailable?: boolean;
  now: Date;
}

export type SideEffect =
  | { type: 'UPSERT_USER'; phoneNumber: string }
  | { type: 'SEND_TEXT'; phoneNumber: string; message: string }
  | { type: 'SEND_MENU'; phoneNumber: string; items: MenuItem[] }
  | { type: 'CREATE_ORDER'; phoneNumber: string; items: OrderDraftItem[]; notes?: string }
  | { type: 'UPDATE_ORDER'; orderId: number; items: OrderItem[]; notes: string | null }
  | { type: 'CREATE_RESERVATION'; phoneNumber: string; draft: ReservationDraft }
  | { type: 'NOTIFY_STAFF'; customerPhone: string; message: string };

export interface StateMachineResult {
  newState: ConversationState;
  responseMessage: string;
  sideEffects: SideEffect[];
  pendingOrder: ParsedItem[] | null;
  reservationDraft: ReservationDraft | null;
  orderDraft: OrderDraft | null;
  pendingSwitch: PendingSwitch | null;
  // Opcional para no obligar a cada respuesta terminal a repetir `null`; el
  // service lo persiste como null si no se especifica. Las respuestas que
  // conservan una pregunta usan preserveConversation y la arrastran.
  pendingClarification?: PendingClarification | null;
  // Opcional: si no se especifica, el service lo persiste como 0 (se entendio
  // el turno). Solo los caminos de "no entendi" lo ponen en un valor > 0.
  unrecognizedStreak?: number;
}
