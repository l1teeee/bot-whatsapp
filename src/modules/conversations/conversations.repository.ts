import { pool } from '../../config/db';
import { Conversation, ConversationState, OrderDraft, UpsertConversationInput } from './conversations.types';

function mapRow(row: Record<string, unknown>): Conversation {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    phone_number: row.phone_number as string,
    state: row.state as ConversationState,
    last_message: row.last_message as string | null,
    reservation_draft: row.reservation_draft as Record<string, unknown> | null,
    order_draft: row.order_draft as OrderDraft | null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

export async function findConversationByPhoneNumber(tenantId: number, phoneNumber: string): Promise<Conversation | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, phone_number, state, last_message, reservation_draft, order_draft, created_at, updated_at FROM conversations WHERE tenant_id = $1 AND phone_number = $2 ORDER BY updated_at DESC LIMIT 1',
    [tenantId, phoneNumber],
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function upsertConversation(tenantId: number, input: UpsertConversationInput): Promise<Conversation> {
  const reservationDraft = input.reservation_draft !== undefined ? JSON.stringify(input.reservation_draft) : null;
  const orderDraft = input.order_draft !== undefined ? JSON.stringify(input.order_draft) : null;

  const updateResult = await pool.query(
    `UPDATE conversations SET state = $2, last_message = $3, reservation_draft = $5, order_draft = $6, updated_at = NOW()
     WHERE tenant_id = $1 AND phone_number = $4
     RETURNING id, tenant_id, phone_number, state, last_message, reservation_draft, order_draft, created_at, updated_at`,
    [tenantId, input.state, input.last_message, input.phone_number, reservationDraft, orderDraft],
  );

  if (updateResult.rows[0]) {
    return mapRow(updateResult.rows[0]);
  }

  const insertResult = await pool.query(
    `INSERT INTO conversations (tenant_id, phone_number, state, last_message, reservation_draft, order_draft, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
     RETURNING id, tenant_id, phone_number, state, last_message, reservation_draft, order_draft, created_at, updated_at`,
    [tenantId, input.phone_number, input.state, input.last_message, reservationDraft, orderDraft],
  );
  return mapRow(insertResult.rows[0]);
}
