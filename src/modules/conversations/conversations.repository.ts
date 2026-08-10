import { pool } from '../../config/db';
import { ACTIVE_FLOW_STATES, Conversation, ConversationState, OrderDraft, PendingClarification, PendingSwitch, UpsertConversationInput } from './conversations.types';

const COLUMNS = 'id, tenant_id, phone_number, state, last_message, reservation_draft, order_draft, pending_switch, pending_clarification, unrecognized_streak, nudge_sent_at, created_at, updated_at';

function validConversationState(value: unknown): value is ConversationState {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= ConversationState.INITIAL
    && value <= ConversationState.SWITCH_CONFIRM;
}

function positiveInteger(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

// JSONB puede quedar corrupto por una intervención manual o una versión vieja
// del código. No se deja que un objeto arbitrario entre a state-machine: si no
// cumple el contrato, se trata como si no hubiera aclaración pendiente.
function parsePendingClarification(raw: unknown): PendingClarification | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const fromState = validConversationState(value.fromState) ? value.fromState : null;
  const requestedMessage = typeof value.requestedMessage === 'string' ? value.requestedMessage.slice(0, 2000) : '';
  const attempts = typeof value.attempts === 'number' && Number.isInteger(value.attempts)
    ? Math.min(3, Math.max(0, value.attempts))
    : 0;
  if (fromState === null || !requestedMessage) return null;

  if (value.kind === 'intent') {
    return { kind: 'intent', fromState, requestedMessage, attempts };
  }

  if (value.kind === 'order_update') {
    return fromState === ConversationState.ORDER_PLACED
      ? { kind: 'order_update', fromState, requestedMessage, attempts }
      : null;
  }

  if (value.kind !== 'product_alternative' || (value.scope !== 'new_order' && value.scope !== 'existing_order')) {
    return null;
  }
  const quantity = positiveInteger(value.quantity, 20);
  if (quantity === null || !Array.isArray(value.alternatives) || value.alternatives.length < 1 || value.alternatives.length > 4) {
    return null;
  }
  const alternatives = value.alternatives.map((rawAlternative) => {
    if (!rawAlternative || typeof rawAlternative !== 'object') return null;
    const alternative = rawAlternative as Record<string, unknown>;
    const menuItemId = positiveInteger(alternative.menu_item_id, Number.MAX_SAFE_INTEGER);
    const name = typeof alternative.name === 'string' ? alternative.name.trim().slice(0, 160) : '';
    return menuItemId !== null && name ? { menu_item_id: menuItemId, name } : null;
  });
  if (alternatives.some((alternative) => alternative === null)) return null;

  return {
    kind: 'product_alternative',
    fromState,
    scope: value.scope,
    requestedMessage,
    quantity,
    alternatives: alternatives as { menu_item_id: number; name: string }[],
    attempts,
  };
}

function mapRow(row: Record<string, unknown>): Conversation {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    phone_number: row.phone_number as string,
    state: row.state as ConversationState,
    last_message: row.last_message as string | null,
    reservation_draft: row.reservation_draft as Record<string, unknown> | null,
    order_draft: row.order_draft as OrderDraft | null,
    pending_switch: row.pending_switch as PendingSwitch | null,
    pending_clarification: parsePendingClarification(row.pending_clarification),
    unrecognized_streak: typeof row.unrecognized_streak === 'number' ? row.unrecognized_streak : 0,
    nudge_sent_at: row.nudge_sent_at as Date | null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

export async function findConversationByPhoneNumber(tenantId: number, phoneNumber: string): Promise<Conversation | null> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM conversations WHERE tenant_id = $1 AND phone_number = $2 ORDER BY updated_at DESC LIMIT 1`,
    [tenantId, phoneNumber],
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function upsertConversation(tenantId: number, input: UpsertConversationInput): Promise<Conversation> {
  const reservationDraft = input.reservation_draft !== undefined ? JSON.stringify(input.reservation_draft) : null;
  const orderDraft = input.order_draft !== undefined ? JSON.stringify(input.order_draft) : null;
  const pendingSwitch = input.pending_switch !== undefined ? JSON.stringify(input.pending_switch) : null;
  const pendingClarification = input.pending_clarification !== undefined ? JSON.stringify(input.pending_clarification) : null;
  const unrecognizedStreak = input.unrecognized_streak ?? 0;

  // Un solo INSERT ... ON CONFLICT evita que dos mensajes consecutivos creen
  // la misma conversación durante la carrera update-then-insert anterior.
  // nudge_sent_at se resetea a NULL siempre: un mensaje nuevo demuestra que el
  // cliente sigue ahi y el aviso pendiente deja de aplicar.
  const result = await pool.query(
    `INSERT INTO conversations (tenant_id, phone_number, state, last_message, reservation_draft, order_draft, pending_switch, pending_clarification, unrecognized_streak, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
     ON CONFLICT (tenant_id, phone_number) DO UPDATE SET
       state = EXCLUDED.state,
       last_message = EXCLUDED.last_message,
       reservation_draft = EXCLUDED.reservation_draft,
       order_draft = EXCLUDED.order_draft,
       pending_switch = EXCLUDED.pending_switch,
       pending_clarification = EXCLUDED.pending_clarification,
       unrecognized_streak = EXCLUDED.unrecognized_streak,
       nudge_sent_at = NULL,
       updated_at = NOW()
     RETURNING ${COLUMNS}`,
    [tenantId, input.phone_number, input.state, input.last_message, reservationDraft, orderDraft, pendingSwitch, pendingClarification, unrecognizedStreak],
  );
  return mapRow(result.rows[0]);
}

// Tope duro por tick: si el proceso estuvo caido un rato y se acumularon
// miles de conversaciones stale, un solo tick no debe intentar traerlas ni
// procesarlas todas de una. El resto se recoge en el tick siguiente (30s
// despues), asi que no se pierde ninguna, solo se reparte en el tiempo.
const MAX_PER_TICK = 200;

// Conversaciones a mitad de un flujo, sin actividad hace `staleMinutes`, a
// las que todavia no se les mando el aviso de inactividad.
export async function findConversationsNeedingNudge(staleMinutes: number): Promise<Conversation[]> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM conversations
     WHERE state = ANY($1)
       AND (
         state <> $2
         OR COALESCE((
           SELECT o.status::text
           FROM orders o
           WHERE o.tenant_id = conversations.tenant_id
             AND o.phone_number = conversations.phone_number
             AND o.deleted_at IS NULL
           ORDER BY o.created_at DESC, o.id DESC
           LIMIT 1
         ), 'completed') IN ('pending', 'processing')
       )
       AND nudge_sent_at IS NULL
       AND updated_at < NOW() - ($3 || ' minutes')::interval
     ORDER BY updated_at ASC
     LIMIT ${MAX_PER_TICK}`,
    [ACTIVE_FLOW_STATES, ConversationState.ORDER_PLACED, staleMinutes],
  );
  return result.rows.map(mapRow);
}

export async function markNudgeSent(id: number): Promise<void> {
  await pool.query('UPDATE conversations SET nudge_sent_at = NOW() WHERE id = $1', [id]);
}

// Conversaciones ya avisadas hace `graceMinutes` y que siguen sin responder:
// se cierran solas, volviendo a INITIAL y descartando cualquier borrador.
export async function findConversationsNeedingAutoClose(graceMinutes: number): Promise<Conversation[]> {
  const result = await pool.query(
    `SELECT ${COLUMNS} FROM conversations
     WHERE state = ANY($1)
       AND state <> $2
       AND nudge_sent_at IS NOT NULL
       AND nudge_sent_at < NOW() - ($3 || ' minutes')::interval
     ORDER BY nudge_sent_at ASC
     LIMIT ${MAX_PER_TICK}`,
    [ACTIVE_FLOW_STATES, ConversationState.ORDER_PLACED, graceMinutes],
  );
  return result.rows.map(mapRow);
}

export async function resetConversationToInitial(id: number): Promise<void> {
  await pool.query(
    `UPDATE conversations
     SET state = $2, reservation_draft = NULL, order_draft = NULL, pending_switch = NULL, pending_clarification = NULL, nudge_sent_at = NULL, updated_at = NOW()
     WHERE id = $1`,
    [id, ConversationState.INITIAL],
  );
}

// El seguimiento de un pedido solo termina cuando el equipo lo lleva a un
// estado terminal. No se toca una conversacion que ya haya comenzado un
// pedido/reserva nuevo despues de la orden anterior.
export async function closeOrderTrackingConversation(tenantId: number, phoneNumber: string): Promise<void> {
  await pool.query(
    `UPDATE conversations
     SET state = $3, reservation_draft = NULL, order_draft = NULL, pending_switch = NULL, pending_clarification = NULL, nudge_sent_at = NULL, updated_at = NOW()
     WHERE tenant_id = $1 AND phone_number = $2 AND state = $4`,
    [tenantId, phoneNumber, ConversationState.INITIAL, ConversationState.ORDER_PLACED],
  );
}
