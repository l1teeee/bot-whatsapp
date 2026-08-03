import { AppError } from '../../shared/errors/app-error';
import type { Order, OrderWithLogs, CreateOrderInput, UpdateOrderStatusInput, ListOrdersQuery } from './orders.types';
import { ORDER_STATUS_TRANSITIONS } from './orders.types';
import {
  insertOrder,
  findOrderById,
  findOrderLogsByOrderId,
  findOrders,
  updateOrderStatusById,
  insertOrderLog,
  updateOrderPosition,
  deleteOrder,
} from './orders.repository';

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

export async function createOrder(tenantId: number, input: CreateOrderInput): Promise<Order> {
  return insertOrder(tenantId, input);
}

export async function listOrders(tenantId: number, query: ListOrdersQuery): Promise<{ orders: Order[]; total: number }> {
  return findOrders(tenantId, query);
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
