import { pool } from '../../config/db';
import type { Order, OrderItem, OrderLog, CreateOrderInput, ListOrdersQuery, OrderStatus } from './orders.types';

function mapOrderRow(row: Record<string, any>): Order {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    position: row.position,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function insertOrder(tenantId: number, input: CreateOrderInput): Promise<Order> {
  const result = await pool.query(
    `INSERT INTO orders (tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, 0, NOW(), NOW())
     RETURNING id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at`,
    [tenantId, input.phone_number, JSON.stringify(input.items), input.total, 'pending', input.notes || null]
  );

  return mapOrderRow(result.rows[0]);
}

export async function findOrderById(tenantId: number, id: number): Promise<Order | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at FROM orders WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
    [tenantId, id]
  );

  if (result.rows.length === 0) return null;

  return mapOrderRow(result.rows[0]);
}

export async function findLatestOrderByPhoneNumber(tenantId: number, phoneNumber: string): Promise<Order | null> {
  const result = await pool.query(
    `SELECT id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at
     FROM orders
     WHERE tenant_id = $1 AND phone_number = $2 AND deleted_at IS NULL
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [tenantId, phoneNumber],
  );

  return result.rows[0] ? mapOrderRow(result.rows[0]) : null;
}

export async function findOrderLogsByOrderId(tenantId: number, orderId: number): Promise<OrderLog[]> {
  const result = await pool.query(
    'SELECT id, tenant_id, order_id, status_change, changed_at, notes FROM order_logs WHERE tenant_id = $1 AND order_id = $2 ORDER BY changed_at ASC',
    [tenantId, orderId]
  );

  return result.rows.map((row) => ({
    id: row.id,
    tenant_id: row.tenant_id,
    order_id: row.order_id,
    status_change: row.status_change,
    changed_at: row.changed_at,
    notes: row.notes,
  }));
}

export async function findOrders(tenantId: number, query: ListOrdersQuery): Promise<{ orders: Order[]; total: number }> {
  let whereConditions: string[] = ['tenant_id = $1', 'deleted_at IS NULL'];
  const params: (string | number)[] = [tenantId];

  if (query.status) {
    whereConditions.push(`status = $${params.length + 1}`);
    params.push(query.status);
  }

  if (query.phone_number) {
    whereConditions.push(`phone_number = $${params.length + 1}`);
    params.push(query.phone_number);
  }

  const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

  const limit = query.limit ?? 20;
  const offset = query.offset ?? 0;

  const countResult = await pool.query(
    `SELECT COUNT(*) as count FROM orders ${whereClause}`,
    params
  );
  const total = parseInt(countResult.rows[0].count, 10);

  const ordersResult = await pool.query(
    `SELECT id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at
     FROM orders ${whereClause}
     ORDER BY position ASC, created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  const orders = ordersResult.rows.map((row) => ({
    id: row.id,
    tenant_id: row.tenant_id,
    phone_number: row.phone_number,
    items: row.items,
    total: Number(row.total),
    status: row.status as OrderStatus,
    notes: row.notes,
    position: row.position,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  return { orders, total };
}

export async function updateOrderStatusById(
  tenantId: number,
  id: number,
  status: OrderStatus,
  notes: string | undefined
): Promise<Order | null> {
  const result = await pool.query(
    `UPDATE orders SET status = $1, notes = COALESCE($2, notes), updated_at = NOW()
     WHERE tenant_id = $3 AND id = $4 AND deleted_at IS NULL
     RETURNING id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at`,
    [status, notes || null, tenantId, id]
  );

  if (result.rows.length === 0) return null;

  return mapOrderRow(result.rows[0]);
}

export async function updateOrderContentIfPending(
  tenantId: number,
  id: number,
  items: OrderItem[],
  total: number,
  notes: string | null,
): Promise<Order | null> {
  const result = await pool.query(
    `UPDATE orders
     SET items = $1::jsonb, total = $2, notes = $3, updated_at = NOW()
     WHERE tenant_id = $4 AND id = $5 AND status = 'pending' AND deleted_at IS NULL
     RETURNING id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at`,
    [JSON.stringify(items), total, notes, tenantId, id],
  );

  return result.rows[0] ? mapOrderRow(result.rows[0]) : null;
}

export async function insertOrderLog(tenantId: number, orderId: number, statusChange: string, notes: string | undefined): Promise<void> {
  await pool.query(
    'INSERT INTO order_logs (tenant_id, order_id, status_change, changed_at, notes) VALUES ($1, $2, $3, NOW(), $4)',
    [tenantId, orderId, statusChange, notes || null]
  );
}

export async function updateOrderPosition(tenantId: number, orderId: number, targetIndex: number): Promise<Order | null> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const orderResult = await client.query(
      'SELECT id, status FROM orders WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
      [tenantId, orderId]
    );

    if (orderResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const order = orderResult.rows[0];
    const orderStatus = order.status as OrderStatus;

    const sameStatusResult = await client.query(
      `SELECT id FROM orders WHERE tenant_id = $1 AND status = $2 AND deleted_at IS NULL ORDER BY position ASC, created_at DESC FOR UPDATE`,
      [tenantId, orderStatus]
    );

    const orderIds = sameStatusResult.rows.map((row) => row.id);
    const currentIndex = orderIds.indexOf(orderId);

    if (currentIndex === -1) {
      await client.query('ROLLBACK');
      return null;
    }

    orderIds.splice(currentIndex, 1);
    const clampedIndex = Math.min(Math.max(targetIndex, 0), orderIds.length);
    orderIds.splice(clampedIndex, 0, orderId);

    // Una sola sentencia en vez de un UPDATE por pedido: reordenar una columna
    // con muchos pendientes hacia un round-trip por fila. WITH ORDINALITY da la
    // posicion siguiendo el orden del array, y el tenant_id se mantiene en el
    // WHERE aunque los ids ya vengan de consultas acotadas al tenant.
    await client.query(
      `UPDATE orders o
       SET position = d.ord - 1
       FROM unnest($1::int[]) WITH ORDINALITY AS d(id, ord)
       WHERE o.id = d.id AND o.tenant_id = $2`,
      [orderIds, tenantId]
    );

    const result = await client.query(
      `SELECT id, tenant_id, phone_number, items, total, status, notes, position, created_at, updated_at
       FROM orders WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [tenantId, orderId]
    );

    await client.query('COMMIT');

    const row = result.rows[0];
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      phone_number: row.phone_number,
      items: row.items,
      total: Number(row.total),
      status: row.status as OrderStatus,
      notes: row.notes,
      position: row.position,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteOrder(tenantId: number, orderId: number): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      'UPDATE orders SET deleted_at = NOW() WHERE tenant_id = $1 AND id = $2',
      [tenantId, orderId]
    );

    await client.query(
      'INSERT INTO order_logs (tenant_id, order_id, status_change, changed_at, notes) VALUES ($1, $2, $3, NOW(), $4)',
      [tenantId, orderId, 'deleted', null]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
