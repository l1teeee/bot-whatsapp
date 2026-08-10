import { pool } from '../../config/db';
import { encryptSecret, decryptSecret } from '../../shared/utils/crypto';
import type { Tenant, CreateTenantInput, UpdateTenantInput } from './tenants.types';

const COLUMNS = `id, name, slug, menu_link, whatsapp_phone_number_id, whatsapp_access_token, timezone,
                 notification_phone_number,
                 google_refresh_token, google_calendar_id, google_connected_at,
                 created_at, updated_at`;

function mapRow(row: Record<string, unknown>): Tenant {
  const storedWhatsappToken = row.whatsapp_access_token as string | null;
  const storedGoogleToken = row.google_refresh_token as string | null;

  return {
    id: row.id as number,
    name: row.name as string,
    slug: row.slug as string,
    menu_link: row.menu_link as string | null,
    whatsapp_phone_number_id: row.whatsapp_phone_number_id as string | null,
    whatsapp_access_token: storedWhatsappToken ? decryptSecret(storedWhatsappToken) : null,
    timezone: row.timezone as string,
    notification_phone_number: row.notification_phone_number as string | null,
    google_refresh_token: storedGoogleToken ? decryptSecret(storedGoogleToken) : null,
    google_calendar_id: (row.google_calendar_id as string) || 'primary',
    google_connected_at: row.google_connected_at as Date | null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

export async function findTenantById(id: number): Promise<Tenant | null> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM tenants WHERE id = $1 AND deleted_at IS NULL`,
    [id]
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function findTenantByPhoneNumberId(phoneNumberId: string): Promise<Tenant | null> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM tenants WHERE whatsapp_phone_number_id = $1 AND deleted_at IS NULL`,
    [phoneNumberId]
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function findOldestTenant(): Promise<Tenant | null> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM tenants WHERE deleted_at IS NULL ORDER BY id LIMIT 1`
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function countTenants(): Promise<number> {
  const result = await pool.query('SELECT COUNT(*)::int AS count FROM tenants WHERE deleted_at IS NULL');
  return result.rows[0].count as number;
}

export async function insertTenant(input: CreateTenantInput): Promise<Tenant> {
  const result = await pool.query(
    `INSERT INTO tenants (name, slug, menu_link, whatsapp_phone_number_id, whatsapp_access_token)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${COLUMNS}`,
    [
      input.name,
      input.slug,
      input.menu_link ?? null,
      input.whatsapp_phone_number_id ?? null,
      input.whatsapp_access_token ? encryptSecret(input.whatsapp_access_token) : null,
    ]
  );
  return mapRow(result.rows[0]);
}

export async function updateTenantById(id: number, input: UpdateTenantInput): Promise<Tenant | null> {
  const updates: string[] = [];
  const values: unknown[] = [];
  let i = 1;

  if (input.name !== undefined) {
    updates.push(`name = $${i++}`);
    values.push(input.name);
  }
  if (input.menu_link !== undefined) {
    updates.push(`menu_link = $${i++}`);
    values.push(input.menu_link);
  }
  if (input.whatsapp_phone_number_id !== undefined) {
    updates.push(`whatsapp_phone_number_id = $${i++}`);
    values.push(input.whatsapp_phone_number_id);
  }
  if (input.whatsapp_access_token !== undefined) {
    updates.push(`whatsapp_access_token = $${i++}`);
    values.push(input.whatsapp_access_token ? encryptSecret(input.whatsapp_access_token) : null);
  }
  if (input.timezone !== undefined) {
    updates.push(`timezone = $${i++}`);
    values.push(input.timezone);
  }
  if (input.notification_phone_number !== undefined) {
    updates.push(`notification_phone_number = $${i++}`);
    values.push(input.notification_phone_number);
  }

  if (updates.length === 0) {
    return findTenantById(id);
  }

  updates.push('updated_at = NOW()');
  values.push(id);

  const result = await pool.query(
    `UPDATE tenants SET ${updates.join(', ')} WHERE id = $${i} AND deleted_at IS NULL RETURNING ${COLUMNS}`,
    values
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function saveGoogleRefreshToken(id: number, refreshToken: string): Promise<void> {
  const encrypted = refreshToken ? encryptSecret(refreshToken) : null;
  await pool.query(
    'UPDATE tenants SET google_refresh_token = $1, google_connected_at = NOW(), updated_at = NOW() WHERE id = $2 AND deleted_at IS NULL',
    [encrypted, id]
  );
}

export async function clearGoogleRefreshToken(id: number): Promise<void> {
  await pool.query(
    'UPDATE tenants SET google_refresh_token = NULL, google_connected_at = NULL, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
    [id]
  );
}
