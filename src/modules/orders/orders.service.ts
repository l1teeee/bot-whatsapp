import { AppError } from '../../shared/errors/app-error';
import type { Order, OrderItem, OrderWithLogs, CreateOrderFromDraftInput, UpdateOrderStatusInput, ListOrdersQuery } from './orders.types';
import { ORDER_STATUS_TRANSITIONS } from './orders.types';
import { getMenuItemsByIds } from '../menu/menu.service';
import {
  insertOrder,
  findOrderById,
  findLatestOrderByPhoneNumber,
  findOrderLogsByOrderId,
  findOrders,
  updateOrderStatusById,
  updateOrderContentIfPending,
  insertOrderLog,
  updateOrderPosition,
  deleteOrder,
} from './orders.repository';

export type PendingOrderUpdateResult =
  | { kind: 'updated'; order: Order }
  | { kind: 'blocked'; order: Order }
  | { kind: 'unavailable'; order: Order; itemNames: string[] }
  | { kind: 'not_found' }
  | { kind: 'failed'; order: Order };

export function reorderIds(ids: number[], movingId: number, targetIndex: number): number[] {
  const result = [...ids];
  const currentIndex = result.indexOf(movingId);

  if (currentIndex === -1) {
    return result;
  }

  result.splice(currentIndex, 1);
  const clampedIndex = Math.min(Math.max(targetIndex, 0), result.length);
  result.splice(clampedIndex, 0, movingId);

  return result;
}

// Resuelve contra menu_items en vivo antes de escribir: ni un bug en la capa
// de conversacion ni una IA manipulada pueden colar un precio o nombre falso,
// ni crear un item con un menu_item_id inventado o ya no disponible.
export async function createOrder(tenantId: number, input: CreateOrderFromDraftInput): Promise<Order> {
  if (input.items.length === 0) {
    throw AppError.validation('Order must have at least one item');
  }

  const ids = input.items.map((item) => item.menu_item_id);
  const menuItems = await getMenuItemsByIds(tenantId, ids);
  const menuItemById = new Map(menuItems.map((item) => [item.id, item]));

  const resolvedItems: OrderItem[] = [];
  for (const draftItem of input.items) {
    const menuItem = menuItemById.get(draftItem.menu_item_id);
    if (!menuItem || !menuItem.available || draftItem.quantity < 1) {
      continue;
    }
    resolvedItems.push({
      menu_item_id: menuItem.id,
      name: menuItem.name,
      quantity: draftItem.quantity,
      unit_price: menuItem.price,
    });
  }

  if (resolvedItems.length === 0) {
    throw AppError.validation('None of the requested items are available');
  }

  const total = resolvedItems.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);

  return insertOrder(tenantId, {
    phone_number: input.phone_number,
    items: resolvedItems,
    total,
    notes: input.notes,
  });
}

export async function listOrders(tenantId: number, query: ListOrdersQuery): Promise<{ orders: Order[]; total: number }> {
  return findOrders(tenantId, query);
}

export async function getLatestOrderByPhoneNumber(tenantId: number, phoneNumber: string): Promise<Order | null> {
  return findLatestOrderByPhoneNumber(tenantId, phoneNumber);
}

export async function updatePendingOrder(
  tenantId: number,
  orderId: number,
  items: OrderItem[],
  notes: string | null,
): Promise<PendingOrderUpdateResult> {
  const currentOrder = await findOrderById(tenantId, orderId);
  if (!currentOrder) return { kind: 'not_found' };
  if (currentOrder.status !== 'pending') return { kind: 'blocked', order: currentOrder };
  if (items.length === 0) return { kind: 'failed', order: currentOrder };

  if (items.some((item) => item.quantity < 1 || item.quantity > 20)) {
    return { kind: 'failed', order: currentOrder };
  }

  const existingItemIds = new Set(currentOrder.items.map((item) => item.menu_item_id));
  const newItemIds = items
    .map((item) => item.menu_item_id)
    .filter((itemId) => !existingItemIds.has(itemId));
  const freshMenuItems = await getMenuItemsByIds(tenantId, newItemIds);
  const freshById = new Map(freshMenuItems.map((item) => [item.id, item]));
  const unavailableNames: string[] = [];
  const resolvedItems: OrderItem[] = [];

  for (const item of items) {
    const previous = currentOrder.items.find((currentItem) => currentItem.menu_item_id === item.menu_item_id);
    if (previous) {
      resolvedItems.push({ ...previous, quantity: item.quantity });
      continue;
    }

    const fresh = freshById.get(item.menu_item_id);
    if (!fresh || !fresh.available) {
      unavailableNames.push(item.name);
      continue;
    }

    resolvedItems.push({
      menu_item_id: fresh.id,
      name: fresh.name,
      quantity: item.quantity,
      unit_price: fresh.price,
    });
  }

  if (unavailableNames.length > 0) {
    return { kind: 'unavailable', order: currentOrder, itemNames: unavailableNames };
  }

  const total = resolvedItems.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);
  const updatedOrder = await updateOrderContentIfPending(tenantId, orderId, resolvedItems, total, notes);
  if (!updatedOrder) {
    const latest = await findOrderById(tenantId, orderId);
    return latest && latest.status !== 'pending'
      ? { kind: 'blocked', order: latest }
      : { kind: 'failed', order: latest ?? currentOrder };
  }

  await insertOrderLog(tenantId, orderId, 'updated', 'Pedido modificado desde WhatsApp');
  return { kind: 'updated', order: updatedOrder };
}

export async function getOrderWithLogs(tenantId: number, id: number): Promise<OrderWithLogs | null> {
  const order = await findOrderById(tenantId, id);
  if (!order) return null;

  const logs = await findOrderLogsByOrderId(tenantId, id);

  return {
    ...order,
    logs,
  };
}

export async function updateOrderStatus(tenantId: number, id: number, input: UpdateOrderStatusInput): Promise<Order> {
  const order = await findOrderById(tenantId, id);
  if (!order) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  const allowedTransitions = ORDER_STATUS_TRANSITIONS[order.status];
  if (!allowedTransitions.includes(input.status)) {
    throw AppError.invalidStateTransition(
      `Cannot transition order from ${order.status} to ${input.status}`
    );
  }

  const updatedOrder = await updateOrderStatusById(tenantId, id, input.status, input.notes);
  if (!updatedOrder) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  await insertOrderLog(tenantId, id, input.status, input.notes);

  return updatedOrder;
}

export async function setOrderPosition(tenantId: number, id: number, position: number): Promise<Order> {
  const order = await findOrderById(tenantId, id);
  if (!order) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  const updatedOrder = await updateOrderPosition(tenantId, id, position);
  if (!updatedOrder) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  return updatedOrder;
}

export async function removeOrder(tenantId: number, id: number): Promise<void> {
  const order = await findOrderById(tenantId, id);
  if (!order) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  await deleteOrder(tenantId, id);
}
