import { pool } from '../../config/db';
import type { Reservation, ReservationLog, CreateReservationInput, UpdateReservationInput, ListReservationsQuery, ReservationStatus } from './reservations.types';

function mapRow(row: Record<string, unknown>): Reservation {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    phone_number: row.phone_number as string | null,
    customer_name: row.customer_name as string,
    party_size: row.party_size as number,
    reserved_at: row.reserved_at as Date,
    status: row.status as ReservationStatus,
    notes: row.notes as string | null,
    source: row.source as 'whatsapp' | 'dashboard',
    google_event_id: row.google_event_id as string | null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

export async function insertReservation(tenantId: number, input: CreateReservationInput): Promise<Reservation> {
  const result = await pool.query(
    `INSERT INTO reservations (tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, NOW(), NOW())
     RETURNING id, tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, google_event_id, created_at, updated_at`,
    [tenantId, input.phone_number || null, input.customer_name, input.party_size, input.reserved_at, input.notes || null, input.source]
  );

  return mapRow(result.rows[0]);
}

export async function findReservationById(tenantId: number, id: number): Promise<Reservation | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, google_event_id, created_at, updated_at FROM reservations WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL',
    [tenantId, id]
  );

  if (result.rows.length === 0) return null;

  return mapRow(result.rows[0]);
}

export async function findReservationLogsByReservationId(tenantId: number, reservationId: number): Promise<ReservationLog[]> {
  const result = await pool.query(
    'SELECT id, tenant_id, reservation_id, status_change, notes, changed_at FROM reservation_logs WHERE tenant_id = $1 AND reservation_id = $2 ORDER BY changed_at ASC',
    [tenantId, reservationId]
  );

  return result.rows.map((row) => ({
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    reservation_id: row.reservation_id as number,
    status_change: row.status_change as string,
    notes: row.notes as string | null,
    changed_at: row.changed_at as Date,
  }));
}

export async function findReservations(tenantId: number, query: ListReservationsQuery): Promise<{ reservations: Reservation[]; total: number }> {
  const whereConditions: string[] = ['tenant_id = $1', 'deleted_at IS NULL'];
  const params: (string | number | Date)[] = [tenantId];

  if (query.status) {
    whereConditions.push(`status = $${params.length + 1}`);
    params.push(query.status);
  }

  if (query.phone_number) {
    whereConditions.push(`phone_number = $${params.length + 1}`);
    params.push(query.phone_number);
  }

  if (query.from) {
    whereConditions.push(`reserved_at >= $${params.length + 1}`);
    params.push(new Date(query.from));
  }

  if (query.to) {
    whereConditions.push(`reserved_at <= $${params.length + 1}`);
    params.push(new Date(query.to));
  }

  const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

  const limit = query.limit ?? 20;
  const offset = query.offset ?? 0;

  const countResult = await pool.query(
    `SELECT COUNT(*) as count FROM reservations ${whereClause}`,
    params
  );
  const total = parseInt(countResult.rows[0].count, 10);

  const reservationsResult = await pool.query(
    `SELECT id, tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, google_event_id, created_at, updated_at
     FROM reservations ${whereClause}
     ORDER BY reserved_at ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  return {
    reservations: reservationsResult.rows.map(mapRow),
    total,
  };
}

export async function updateReservationById(tenantId: number, id: number, input: UpdateReservationInput): Promise<Reservation | null> {
  const updates: string[] = [];
  const values: unknown[] = [];
  let i = 1;

  if (input.customer_name !== undefined) {
    updates.push(`customer_name = $${i++}`);
    values.push(input.customer_name);
  }
  if (input.party_size !== undefined) {
    updates.push(`party_size = $${i++}`);
    values.push(input.party_size);
  }
  if (input.reserved_at !== undefined) {
    updates.push(`reserved_at = $${i++}`);
    values.push(input.reserved_at);
  }
  if (input.notes !== undefined) {
    updates.push(`notes = $${i++}`);
    values.push(input.notes || null);
  }

  if (updates.length === 0) {
    return findReservationById(tenantId, id);
  }

  updates.push('updated_at = NOW()');
  values.push(tenantId);
  values.push(id);

  const result = await pool.query(
    `UPDATE reservations SET ${updates.join(', ')} WHERE tenant_id = $${i} AND id = $${i + 1} AND deleted_at IS NULL
     RETURNING id, tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, google_event_id, created_at, updated_at`,
    values
  );

  if (result.rows.length === 0) return null;

  return mapRow(result.rows[0]);
}

export async function updateReservationStatusById(tenantId: number, id: number, status: ReservationStatus, notes: string | undefined): Promise<Reservation | null> {
  const result = await pool.query(
    `UPDATE reservations SET status = $1, notes = COALESCE($2, notes), updated_at = NOW()
     WHERE tenant_id = $3 AND id = $4 AND deleted_at IS NULL
     RETURNING id, tenant_id, phone_number, customer_name, party_size, reserved_at, status, notes, source, google_event_id, created_at, updated_at`,
    [status, notes || null, tenantId, id]
  );

  if (result.rows.length === 0) return null;

  return mapRow(result.rows[0]);
}

export async function insertReservationLog(tenantId: number, reservationId: number, statusChange: string, notes: string | undefined): Promise<void> {
  await pool.query(
    'INSERT INTO reservation_logs (tenant_id, reservation_id, status_change, notes, changed_at) VALUES ($1, $2, $3, $4, NOW())',
    [tenantId, reservationId, statusChange, notes || null]
  );
}

export async function deleteReservation(tenantId: number, reservationId: number): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      'UPDATE reservations SET deleted_at = NOW() WHERE tenant_id = $1 AND id = $2',
      [tenantId, reservationId]
    );

    await client.query(
      'INSERT INTO reservation_logs (tenant_id, reservation_id, status_change, changed_at, notes) VALUES ($1, $2, $3, NOW(), $4)',
      [tenantId, reservationId, 'deleted', null]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function updateReservationGoogleEventId(
  tenantId: number,
  reservationId: number,
  googleEventId: string
): Promise<void> {
  await pool.query(
    'UPDATE reservations SET google_event_id = $1, updated_at = NOW() WHERE tenant_id = $2 AND id = $3 AND deleted_at IS NULL',
    [googleEventId, tenantId, reservationId]
  );
}
