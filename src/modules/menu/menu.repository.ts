import { pool } from '../../config/db';
import type { MenuItem, CreateMenuItemInput, UpdateMenuItemInput } from './menu.types';

function mapRow(row: Record<string, unknown>): MenuItem {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    name: row.name as string,
    description: row.description as string | null,
    price: Number(row.price as string),
    category: row.category as string | null,
    available: row.available as boolean,
    created_at: row.created_at as Date,
  };
}

export async function findAvailableMenuItems(tenantId: number): Promise<MenuItem[]> {
  const result = await pool.query(
    'SELECT id, tenant_id, name, description, price, category, available, created_at FROM menu_items WHERE tenant_id = $1 AND available = true ORDER BY category, name',
    [tenantId]
  );
  return result.rows.map(mapRow);
}

export async function findMenuItemById(tenantId: number, id: number): Promise<MenuItem | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, name, description, price, category, available, created_at FROM menu_items WHERE tenant_id = $1 AND id = $2',
    [tenantId, id]
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

// Usada por orders.service.ts::createOrder para resolver precio/disponibilidad
// en vivo contra los ids que llegan del bot -- sin filtro de available=true a
// proposito, para poder distinguir "no existe" de "existe pero ya no disponible".
export async function findMenuItemsByIds(tenantId: number, ids: number[]): Promise<MenuItem[]> {
  if (ids.length === 0) return [];
  const result = await pool.query(
    'SELECT id, tenant_id, name, description, price, category, available, created_at FROM menu_items WHERE tenant_id = $1 AND id = ANY($2)',
    [tenantId, ids]
  );
  return result.rows.map(mapRow);
}

export async function insertMenuItem(tenantId: number, input: CreateMenuItemInput): Promise<MenuItem> {
  const available = input.available ?? true;
  const result = await pool.query(
    `INSERT INTO menu_items (tenant_id, name, description, price, category, available, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     RETURNING id, tenant_id, name, description, price, category, available, created_at`,
    [tenantId, input.name, input.description ?? null, input.price, input.category ?? null, available],
  );
  return mapRow(result.rows[0]);
}

export async function updateMenuItemById(
  tenantId: number,
  id: number,
  input: UpdateMenuItemInput,
): Promise<MenuItem | null> {
  const updates: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (input.name !== undefined) {
    updates.push(`name = $${paramIndex++}`);
    values.push(input.name);
  }
  if (input.description !== undefined) {
    updates.push(`description = $${paramIndex++}`);
    values.push(input.description);
  }
  if (input.price !== undefined) {
    updates.push(`price = $${paramIndex++}`);
    values.push(input.price);
  }
  if (input.category !== undefined) {
    updates.push(`category = $${paramIndex++}`);
    values.push(input.category);
  }
  if (input.available !== undefined) {
    updates.push(`available = $${paramIndex++}`);
    values.push(input.available);
  }

  if (updates.length === 0) {
    return findMenuItemById(tenantId, id);
  }

  values.push(tenantId, id);
  const query = `UPDATE menu_items SET ${updates.join(', ')} WHERE tenant_id = $${paramIndex} AND id = $${paramIndex + 1} RETURNING id, tenant_id, name, description, price, category, available, created_at`;

  const result = await pool.query(query, values);
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}
