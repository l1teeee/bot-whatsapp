import { pool } from '../../config/db';
import type { User, UpsertUserInput } from './users.types';

function mapRow(row: Record<string, unknown>): User {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    phone_number: row.phone_number as string,
    restaurant_name: row.restaurant_name as string,
    created_at: new Date(row.created_at as string),
    updated_at: new Date(row.updated_at as string),
  };
}

export async function findUserByPhoneNumber(tenantId: number, phoneNumber: string): Promise<User | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, phone_number, restaurant_name, created_at, updated_at FROM users WHERE tenant_id = $1 AND phone_number = $2',
    [tenantId, phoneNumber]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return mapRow(result.rows[0] as Record<string, unknown>);
}

export async function upsertUser(tenantId: number, input: UpsertUserInput): Promise<User> {
  const updateResult = await pool.query(
    'UPDATE users SET restaurant_name = $1, updated_at = NOW() WHERE tenant_id = $2 AND phone_number = $3 RETURNING id, tenant_id, phone_number, restaurant_name, created_at, updated_at',
    [input.restaurant_name, tenantId, input.phone_number]
  );

  if (updateResult.rowCount !== 0) {
    return mapRow(updateResult.rows[0] as Record<string, unknown>);
  }

  const insertResult = await pool.query(
    'INSERT INTO users (tenant_id, phone_number, restaurant_name, created_at, updated_at) VALUES ($1, $2, $3, NOW(), NOW()) RETURNING id, tenant_id, phone_number, restaurant_name, created_at, updated_at',
    [tenantId, input.phone_number, input.restaurant_name]
  );

  return mapRow(insertResult.rows[0] as Record<string, unknown>);
}
