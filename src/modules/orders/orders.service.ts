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
} from './orders.repository';

export async function createOrder(input: CreateOrderInput): Promise<Order> {
  return insertOrder(input);
}

export async function listOrders(query: ListOrdersQuery): Promise<{ orders: Order[]; total: number }> {
  return findOrders(query);
}

export async function getOrderWithLogs(id: number): Promise<OrderWithLogs | null> {
  const order = await findOrderById(id);
  if (!order) return null;

  const logs = await findOrderLogsByOrderId(id);

  return {
    ...order,
    logs,
  };
}

export async function updateOrderStatus(id: number, input: UpdateOrderStatusInput): Promise<Order> {
  const order = await findOrderById(id);
  if (!order) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  const allowedTransitions = ORDER_STATUS_TRANSITIONS[order.status];
  if (!allowedTransitions.includes(input.status)) {
    throw AppError.invalidStateTransition(
      `Cannot transition order from ${order.status} to ${input.status}`
    );
  }

  const updatedOrder = await updateOrderStatusById(id, input.status, input.notes);
  if (!updatedOrder) {
    throw AppError.notFound(`Order with id ${id} not found`);
  }

  await insertOrderLog(id, input.status, input.notes);

  return updatedOrder;
}
