import { pool } from '../../config/db';
import type { MenuItem, CreateMenuItemInput, UpdateMenuItemInput } from './menu.types';

function mapRow(row: Record<string, unknown>): MenuItem {
  return {
    id: row.id as number,
    name: row.name as string,
    description: row.description as string | null,
    price: Number(row.price as string),
    category: row.category as string | null,
    available: row.available as boolean,
    created_at: row.created_at as Date,
  };
}

export async function findAvailableMenuItems(): Promise<MenuItem[]> {
  const result = await pool.query(
    'SELECT * FROM menu_items WHERE available = true ORDER BY category, name',
  );
  return result.rows.map(mapRow);
}

export async function findMenuItemById(id: number): Promise<MenuItem | null> {
  const result = await pool.query('SELECT * FROM menu_items WHERE id = $1', [id]);
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function insertMenuItem(input: CreateMenuItemInput): Promise<MenuItem> {
  const available = input.available ?? true;
  const result = await pool.query(
    `INSERT INTO menu_items (name, description, price, category, available, created_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     RETURNING *`,
    [input.name, input.description ?? null, input.price, input.category ?? null, available],
  );
  return mapRow(result.rows[0]);
}

export async function updateMenuItemById(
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
    return findMenuItemById(id);
  }

  values.push(id);
  const query = `UPDATE menu_items SET ${updates.join(', ')} WHERE id = $${paramIndex} RETURNING *`;

  const result = await pool.query(query, values);
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}
