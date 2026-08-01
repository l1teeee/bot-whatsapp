import { pool } from '../../config/db';
import type { Order, OrderLog, CreateOrderInput, ListOrdersQuery, OrderStatus } from './orders.types';

export async function insertOrder(input: CreateOrderInput): Promise<Order> {
  const result = await pool.query(
    `INSERT INTO orders (phone_number, items, total, status, notes, created_at, updated_at)
     VALUES ($1, $2::jsonb, $3, $4, $5, NOW(), NOW())
     RETURNING id, phone_number, items, total, status, notes, created_at, updated_at`,
    [input.phone_number, JSON.stringify(input.items), input.total, 'pending', input.notes || null]
  );

  const row = result.rows[0];
  return {
    id: row.id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function findOrderById(id: number): Promise<Order | null> {
  const result = await pool.query(
    'SELECT id, phone_number, items, total, status, notes, created_at, updated_at FROM orders WHERE id = $1',
    [id]
  );

  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  return {
    id: row.id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function findOrderLogsByOrderId(orderId: number): Promise<OrderLog[]> {
  const result = await pool.query(
    'SELECT id, order_id, status_change, changed_at, notes FROM order_logs WHERE order_id = $1 ORDER BY changed_at ASC',
    [orderId]
  );

  return result.rows.map((row) => ({
    id: row.id,
    order_id: row.order_id,
    status_change: row.status_change,
    changed_at: row.changed_at,
    notes: row.notes,
  }));
}

export async function findOrders(query: ListOrdersQuery): Promise<{ orders: Order[]; total: number }> {
  let whereConditions: string[] = [];
  const params: (string | number)[] = [];

  if (query.status) {
    whereConditions.push(`status = $${params.length + 1}`);
    params.push(query.status);
  }

  if (query.phone_number) {
    whereConditions.push(`phone_number = $${params.length + 1}`);
    params.push(query.phone_number);
  }

  const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

  const limit = query.limit ?? 20;
  const offset = query.offset ?? 0;

  const countResult = await pool.query(
    `SELECT COUNT(*) as count FROM orders ${whereClause}`,
    params
  );
  const total = parseInt(countResult.rows[0].count, 10);

  const ordersResult = await pool.query(
    `SELECT id, phone_number, items, total, status, notes, created_at, updated_at
     FROM orders ${whereClause}
     ORDER BY created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  const orders = ordersResult.rows.map((row) => ({
    id: row.id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  return { orders, total };
}

export async function updateOrderStatusById(
  id: number,
  status: OrderStatus,
  notes: string | undefined
): Promise<Order | null> {
  const result = await pool.query(
    `UPDATE orders SET status = $1, notes = COALESCE($2, notes), updated_at = NOW()
     WHERE id = $3
     RETURNING id, phone_number, items, total, status, notes, created_at, updated_at`,
    [status, notes || null, id]
  );

  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  return {
    id: row.id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function insertOrderLog(orderId: number, statusChange: string, notes: string | undefined): Promise<void> {
  await pool.query(
    'INSERT INTO order_logs (order_id, status_change, changed_at, notes) VALUES ($1, $2, NOW(), $3)',
    [orderId, statusChange, notes || null]
  );
}
