import { pool } from '../../config/db';

// INSERT ... ON CONFLICT DO NOTHING: si no inserta, message_id ya se proceso
// antes (reintento de Meta) y se descarta sin gastar una llamada de IA ni
// crear un pedido/reserva duplicado. message_id de Meta es unico globalmente.
export async function tryClaimMessage(tenantId: number, phoneNumber: string, messageId: string): Promise<boolean> {
  const result = await pool.query(
    'INSERT INTO processed_webhook_messages (message_id, tenant_id, phone_number) VALUES ($1, $2, $3) ON CONFLICT (message_id) DO NOTHING RETURNING message_id',
    [messageId, tenantId, phoneNumber],
  );
  return result.rows.length > 0;
}

export async function countRecentMessages(tenantId: number, phoneNumber: string, sinceMs: number): Promise<number> {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count FROM processed_webhook_messages
     WHERE tenant_id = $1 AND phone_number = $2 AND received_at > NOW() - ($3 * INTERVAL '1 millisecond')`,
    [tenantId, phoneNumber, sinceMs],
  );
  return result.rows[0]?.count ?? 0;
}
