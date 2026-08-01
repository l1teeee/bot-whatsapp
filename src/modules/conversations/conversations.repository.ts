import { pool } from '../../config/db';
import { Conversation, ConversationState, UpsertConversationInput } from './conversations.types';

function mapRow(row: Record<string, unknown>): Conversation {
  return {
    id: row.id as number,
    phone_number: row.phone_number as string,
    state: row.state as ConversationState,
    last_message: row.last_message as string | null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

export async function findConversationByPhoneNumber(phoneNumber: string): Promise<Conversation | null> {
  const result = await pool.query(
    'SELECT * FROM conversations WHERE phone_number = $1 ORDER BY updated_at DESC LIMIT 1',
    [phoneNumber],
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function upsertConversation(input: UpsertConversationInput): Promise<Conversation> {
  const updateResult = await pool.query(
    `UPDATE conversations SET state = $2, last_message = $3, updated_at = NOW()
     WHERE phone_number = $1
     RETURNING *`,
    [input.phone_number, input.state, input.last_message],
  );

  if (updateResult.rows[0]) {
    return mapRow(updateResult.rows[0]);
  }

  const insertResult = await pool.query(
    `INSERT INTO conversations (phone_number, state, last_message, created_at, updated_at)
     VALUES ($1, $2, $3, NOW(), NOW())
     RETURNING *`,
    [input.phone_number, input.state, input.last_message],
  );
  return mapRow(insertResult.rows[0]);
}
