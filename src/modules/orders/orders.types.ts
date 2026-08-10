export type OrderStatus = 'pending' | 'processing' | 'completed' | 'cancelled';

export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['processing', 'cancelled'],
  processing: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export interface OrderItem {
  menu_item_id: number;
  name: string;
  quantity: number;
  unit_price: number;
}

export interface Order {
  id: number;
  tenant_id: number;
  phone_number: string;
  items: OrderItem[];
  total: number;
  status: OrderStatus;
  notes: string | null;
  position: number;
  business_day: string | null;
  daily_number: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface OrderLog {
  id: number;
  tenant_id: number;
  order_id: number;
  status_change: string;
  changed_at: Date;
  notes: string | null;
}

export interface CreateOrderInput {
  phone_number: string;
  items: OrderItem[];
  total: number;
  notes?: string;
}

// Lo que llega desde el bot: solo ids+cantidades, nunca nombre/precio/total
// confiados de la capa de conversacion. orders.service.ts::createOrder lo
// resuelve contra menu_items en vivo antes de armar el CreateOrderInput
// real (con snapshot de nombre/precio) para insertOrder.
export interface CreateOrderFromDraftInput {
  phone_number: string;
  items: { menu_item_id: number; quantity: number }[];
  notes?: string;
}

export interface UpdateOrderStatusInput {
  status: OrderStatus;
  notes?: string;
}

export interface ListOrdersQuery {
  status?: OrderStatus;
  phone_number?: string;
  limit?: number;
  offset?: number;
}

export interface OrderWithLogs extends Order {
  logs: OrderLog[];
}

export interface BusinessDaySummary {
  business_day: string;
  order_count: number;
  total_revenue: number;
  closed_at: Date | null;
}

export type CloseBusinessDayResult =
  | { kind: 'closed'; summary: BusinessDaySummary }
  | { kind: 'already_closed'; summary: BusinessDaySummary };
